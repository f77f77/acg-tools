import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const publisher = fileURLToPath(new URL('./publish-usage-data.mjs', import.meta.url));
const outputPaths = ['data', 'public/data'].flatMap(folder =>
  ['pokemon', 'moves', 'meta'].map(name => `apps/champions/${folder}/${name}.json`),
).concat('data/names.json').sort();
const roster = 'apps/champions/data/legal-allowlist.json';
const hubData = 'data/events.json';

function git(cwd, ...args) {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, result.stderr || args.join(' '));
  return result.stdout.trim();
}

function put(root, file, body) {
  const target = join(root, file);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, `${body}\n`);
}

function commit(root, message) {
  git(root, 'add', '--all');
  git(root, '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', message);
}

function makeFixture(context) {
  const root = mkdtempSync(join(tmpdir(), 'champions-usage-publication-'));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  const remote = join(root, 'origin.git');
  const writer = join(root, 'writer');
  const updater = join(root, 'updater');
  git(root, 'init', '--bare', '--initial-branch=main', remote);
  git(root, 'clone', remote, writer);
  for (const path of [...outputPaths, roster, hubData]) put(writer, path, '{}');
  commit(writer, 'Initial release');
  git(writer, 'push', 'origin', 'HEAD:refs/heads/main');
  // file:// makes Git honor the workflow's default one-commit checkout.
  git(root, 'clone', '--depth=1', pathToFileURL(remote).href, updater);
  assert.equal(git(updater, 'rev-parse', '--is-shallow-repository'), 'true');

  return { remote, writer, updater };
}

function runPublisher(updater, env = {}) {
  const output = join(updater, '.git', 'github-output');
  const result = spawnSync(process.execPath, [publisher], {
    cwd: updater, encoding: 'utf8', env: { ...process.env, ...env, GITHUB_OUTPUT: output },
  });
  assert.ifError(result.error);
  if (result.status === 0) result.workflowOutput = readFileSync(output, 'utf8');
  else assert.equal(existsSync(output), false);
  return result;
}

function stageRefresh(updater) {
  for (const path of outputPaths) put(updater, path, '{"version":2}');
}

function assertPublished(remote) {
  assert.deepEqual(git(remote, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'main').split('\n').sort(), outputPaths);
  for (const path of outputPaths) assert.equal(git(remote, 'show', `main:${path}`), '{"version":2}');
}

test('unchanged Champions data leaves the remote alone even with other staged files', context => {
  const { remote, updater } = makeFixture(context);
  const before = git(remote, 'rev-parse', 'main');
  put(updater, hubData, '{"unrelated":1}');
  git(updater, 'add', hubData);
  const run = runPublisher(updater);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.workflowOutput, 'published=false\n');
  assert.match(run.stdout, /No data changes/);
  assert.equal(git(remote, 'rev-parse', 'main'), before);
  assert.equal(git(updater, 'diff', '--cached', '--name-only'), hubData);
});

test('an intervening hub update travels with the Champions refresh', context => {
  const { remote, writer, updater } = makeFixture(context);
  stageRefresh(updater);
  put(writer, hubData, '{"events":2}');
  commit(writer, 'Refresh hub events');
  git(writer, 'push', 'origin', 'HEAD:refs/heads/main');
  const intervening = git(writer, 'rev-parse', 'HEAD');

  const run = runPublisher(updater);
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.workflowOutput, 'published=true\n');
  assert.equal(git(remote, 'rev-parse', 'main^'), intervening);
  assert.equal(git(remote, 'show', `main:${hubData}`), '{"events":2}');
  assertPublished(remote);
});

test('a push racing after fetch is retried without forcing main', context => {
  const { remote, writer, updater } = makeFixture(context);
  stageRefresh(updater);
  put(writer, hubData, '{"events":3}');
  commit(writer, 'Refresh hub events during the push');
  const hook = join(updater, '.git', 'hooks', 'pre-push');
  writeFileSync(hook, '#!/bin/sh\ngit -C "$CHAMPIONS_TEST_WRITER" push origin HEAD:refs/heads/main\n', { mode: 0o755 });

  const run = runPublisher(updater, { CHAMPIONS_TEST_WRITER: writer });
  assert.equal(run.status, 0, run.stderr);
  assert.equal(run.workflowOutput, 'published=true\n');
  assert.match(run.stderr, /rejected|cannot lock ref/);
  assert.equal(git(remote, 'rev-parse', 'main^'), git(writer, 'rev-parse', 'HEAD'));
  assert.equal(git(remote, 'show', `main:${hubData}`), '{"events":3}');
  assertPublished(remote);
});

for (const changedPath of [outputPaths[0], roster]) {
  test(`main advancing ${changedPath} requires a fresh build`, context => {
    const { remote, writer, updater } = makeFixture(context);
    stageRefresh(updater);
    put(writer, changedPath, '{"newer":true}');
    commit(writer, 'Update Champions on main');
    git(writer, 'push', 'origin', 'HEAD:refs/heads/main');

    const run = runPublisher(updater);
    assert.equal(run.status, 1);
    assert.match(run.stderr, /Champions data or its build inputs changed on main/);
    assert.equal(git(remote, 'rev-parse', 'main'), git(writer, 'rev-parse', 'HEAD'));
    assert.equal(git(remote, 'show', `main:${changedPath}`), '{"newer":true}');
  });
}
