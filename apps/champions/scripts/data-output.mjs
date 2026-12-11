import fs from 'node:fs';
import path from 'node:path';

const DATASETS = ['pokemon', 'moves', 'meta'];
const DIRECTORIES = ['data', 'public/data'];

function outputFiles(root, staging) {
  return DIRECTORIES.flatMap((dir) => DATASETS.map((key) => {
    const out = path.join(root, dir, `${key}.json`);
    const name = dir.replace('/', '-') + '-' + key;
    return {
      key,
      out,
      next: path.join(staging, `${name}.next`),
      backup: path.join(staging, `${name}.backup`),
    };
  }));
}

function updateDirectory(root) {
  return path.join(root, 'data', '.pokemon-data-update.lock');
}

function exists(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false }) !== undefined;
}

function removeStaging(directory) {
  try {
    fs.rmSync(directory, { recursive: true, force: true });
  } catch (error) {
    console.warn(`Could not remove staging directory ${directory}: ${error.message}`);
  }
}

function createOwnedStage(parent) {
  const directory = fs.mkdtempSync(path.join(parent, '.pokemon-data-stage-'));
  try {
    fs.writeFileSync(path.join(directory, 'owner'), `${process.pid}\n`);
    return directory;
  } catch (error) {
    removeStaging(directory);
    throw error;
  }
}

function releaseUpdate(directory) {
  const retired = fs.mkdtempSync(path.join(path.dirname(directory), '.pokemon-data-stage-'));
  try {
    fs.renameSync(directory, path.join(retired, 'retired'));
  } finally {
    removeStaging(retired);
  }
}

function rollback(root, directory) {
  const journal = path.join(directory, 'publishing');
  if (!exists(journal)) return false;
  const files = outputFiles(root, directory);
  const snapshots = JSON.parse(fs.readFileSync(journal, 'utf8'));
  if (!Array.isArray(snapshots) || snapshots.length !== files.length ||
      !snapshots.every((value) => typeof value === 'boolean')) {
    throw new Error(`Invalid publication journal in ${directory}.`);
  }
  const errors = [];
  const restore = path.join(directory, 'restore');
  for (const [index, { out, next, backup }] of [...files.entries()].reverse()) {
    // Publishing consumes each staged replacement via rename. Keep backups
    // intact until the rollback itself has completed.
    try {
      if (exists(next)) continue;
      if (snapshots[index]) {
        fs.copyFileSync(backup, restore);
        fs.renameSync(restore, out);
      } else {
        fs.rmSync(out, { force: true });
      }
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length) throw new AggregateError(errors, `Data rollback incomplete. Backups retained in ${directory}.`);
  fs.unlinkSync(journal);
  return true;
}

function ownerIsActive(owner) {
  const pid = Number(owner.trim());
  if (!Number.isSafeInteger(pid) || pid < 1) return true;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code !== 'ESRCH';
  }
}

function claimRecovery(directory, held) {
  const candidate = createOwnedStage(path.dirname(directory));
  try {
    // Leave dead owners in place. Each contender must atomically install the
    // next populated directory. The initial path also accepts older PID files.
    for (let attempt = 0; ; attempt++) {
      const claim = path.join(directory, attempt === 0 ? 'recovering' : `recovering-${attempt}`);
      try {
        fs.renameSync(candidate, claim);
        return claim;
      } catch (error) {
        const existing = fs.lstatSync(claim, { throwIfNoEntry: false });
        if (!existing) throw error;
        const owner = existing.isDirectory() ? path.join(claim, 'owner') : claim;
        if (ownerIsActive(fs.readFileSync(owner, 'utf8'))) throw held();
      }
    }
  } finally {
    removeStaging(candidate);
  }
}

function recoverInterruptedUpdate(root, directory) {
  const owner = path.join(directory, 'owner');
  const held = () => new Error(`A Pokémon data update holds ${directory}.`);
  let previous;
  try {
    previous = fs.readFileSync(owner, 'utf8');
  } catch (error) {
    if (error.code === 'ENOENT' && !fs.existsSync(directory)) return;
    throw error;
  }
  if (ownerIsActive(previous)) throw held();

  let claim;
  try {
    claim = claimRecovery(directory, held);
  } catch (error) {
    if (error.code === 'ENOENT' && !fs.existsSync(directory)) return;
    throw error;
  }
  try {
    if (fs.readFileSync(owner, 'utf8') !== previous) throw held();
    if (rollback(root, directory)) console.log('Restored files from the interrupted Pokémon data update.');
    releaseUpdate(directory);
  } catch (error) {
    releaseUpdate(claim);
    throw error;
  }
}

export async function withDataUpdate(root, build) {
  const directory = updateDirectory(root);
  const parent = path.dirname(directory);
  fs.mkdirSync(parent, { recursive: true });
  if (fs.existsSync(directory)) recoverInterruptedUpdate(root, directory);

  // Install a populated lock directory atomically. Both supported filesystems
  // refuse to rename a directory over another writer's populated lock.
  const candidate = createOwnedStage(parent);
  try {
    fs.renameSync(candidate, directory);
  } catch (error) {
    removeStaging(candidate);
    if (fs.existsSync(directory)) throw new Error(`A Pokémon data update holds ${directory}.`, { cause: error });
    throw error;
  }
  try {
    await build();
  } finally {
    // Preserve an unfinished transaction if restoring previous files failed.
    if (!exists(path.join(directory, 'publishing'))) releaseUpdate(directory);
  }
}

export function dataOutputsMatch(root, contents) {
  return outputFiles(root, updateDirectory(root)).every(({ key, out }) => {
    try {
      return fs.readFileSync(out).equals(contents[key]);
    } catch (error) {
      if (error.code === 'ENOENT') return false;
      throw error;
    }
  });
}

export function writeDataOutputs(root, payloads, dryRun, { publishedBytes } = {}) {
  const directory = updateDirectory(root);
  const files = outputFiles(root, directory);
  const contents = publishedBytes ??
    Object.fromEntries(DATASETS.map((key) => [key, JSON.stringify(payloads[key], null, 2) + '\n']));
  if (dryRun) {
    for (const { key, out } of files) {
      console.log(`dry-run would write ${path.relative(root, out)} (${Buffer.byteLength(contents[key])} bytes)`);
    }
    return;
  }

  const snapshots = files.map(({ key, out, next, backup }) => {
    fs.mkdirSync(path.dirname(out), { recursive: true });
    let hadPrevious = true;
    try {
      fs.copyFileSync(out, backup);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      hadPrevious = false;
    }
    fs.writeFileSync(next, contents[key], { encoding: 'utf8', flush: true });
    return hadPrevious;
  });

  const journal = path.join(directory, 'publishing');
  const draftJournal = path.join(directory, 'journal.next');
  fs.writeFileSync(draftJournal, JSON.stringify(snapshots), { flush: true });
  fs.renameSync(draftJournal, journal);
  try {
    for (const { out, next } of files) fs.renameSync(next, out);
    fs.unlinkSync(journal);
  } catch (failure) {
    try {
      rollback(root, directory);
    } catch (restoreError) {
      throw new AggregateError([failure, restoreError], restoreError.message);
    }
    throw failure;
  }
  for (const { out } of files) console.log(`wrote ${path.relative(root, out)}`);
}
