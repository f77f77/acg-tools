import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const mainRef = 'refs/heads/main';
const outputPaths = [
  'apps/champions/data/pokemon.json',
  'apps/champions/data/moves.json',
  'apps/champions/data/meta.json',
  'apps/champions/public/data/pokemon.json',
  'apps/champions/public/data/moves.json',
  'apps/champions/public/data/meta.json',
  'data/names.json',
];
const inputPaths = [
  'apps/champions/data',
  'apps/champions/public/data',
  'apps/champions/public/sprites',
  'apps/champions/scripts',
  'scripts/build_names_index.mjs',
  'data/names.json',
  '.github/workflows/build-pokemon-data.yml',
];

function runGit(args, acceptedStatuses = [0]) {
  const result = spawnSync('git', args, { encoding: 'utf8' });
  if (result.error) throw result.error;
  if (result.stderr) process.stderr.write(result.stderr);
  if (result.status !== null && acceptedStatuses.includes(result.status)) return result;
  throw new Error(`git ${args[0]} failed (${result.signal ?? result.status})`);
}

function revision(ref) {
  return runGit(['rev-parse', ref]).stdout.trim();
}

function isAncestor(older, newer) {
  return runGit(['merge-base', '--is-ancestor', older, newer], [0, 1]).status === 0;
}

function publish() {
  runGit(['add', '--', ...outputPaths]);
  if (runGit(['diff', '--cached', '--quiet', '--', ...outputPaths], [0, 1]).status === 0) {
    console.log('No data changes to commit.');
    return false;
  }

  const base = revision('HEAD');
  const identity = [
    '-c', 'user.name=github-actions[bot]',
    '-c', 'user.email=41898282+github-actions[bot]@users.noreply.github.com',
  ];
  runGit([...identity, 'commit', '-m', 'chore: daily CBD Doubles usage refresh (legal Champions allowlist)', '--', ...outputPaths]);
  const candidate = revision('HEAD');
  let preparedOn = base;
  let pending = candidate;

  for (let attempt = 1; attempt <= 3; attempt += 1) {
    runGit(['fetch', '--no-tags', 'origin', mainRef]);
    const latest = revision('FETCH_HEAD');
    if (isAncestor(pending, latest)) {
      console.log(`Validated data already on main (${pending}).`);
      return true;
    }
    if (latest !== preparedOn) {
      if (!isAncestor(base, latest) ||
          runGit(['diff', '--quiet', base, latest, '--', ...inputPaths], [0, 1]).status !== 0) {
        throw new Error('Champions data or its build inputs changed on main. Rerun the data workflow to regenerate from current main.');
      }
      runGit(['switch', '--detach', latest]);
      runGit([...identity, 'cherry-pick', candidate]);
      preparedOn = latest;
      pending = revision('HEAD');
    }
    // A normal fast-forward push keeps concurrent updates safe between fetch and push.
    if (runGit(['push', 'origin', `HEAD:${mainRef}`], [0, 1]).status === 0) {
      console.log(`Published validated data to main (${pending}).`);
      return true;
    }
  }
  throw new Error('Could not publish validated data to main after three attempts.');
}

try {
  const published = publish();
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `published=${published}\n`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
