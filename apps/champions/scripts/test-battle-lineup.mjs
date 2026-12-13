import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineupsDiffer, previousTeamOrder, retainAlignedLineup } from '../src/lib/battleLineup.ts';

const full = ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod'];

test('only complete, uniquely matched teams can transfer assumptions across positions', () => {
  assert.deepEqual(previousTeamOrder(full, full), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(previousTeamOrder(full, [...full.slice(2), ...full.slice(0, 2)]), [2, 3, 4, 5, 0, 1]);
  for (const other of [full.slice(1), full.with(0, null), full.with(0, full[1]), full.with(0, 'heatran')]) {
    assert.equal(previousTeamOrder(other, full), null);
    assert.equal(previousTeamOrder(full, other), null);
  }
  const duplicate = full.with(0, full[1]);
  assert.equal(previousTeamOrder(duplicate, duplicate), null);
});

test('reordering a complete lineup or recognizing only a subset preserves the battle', () => {
  assert.equal(lineupsDiffer(full, [...full].reverse()), false);
  assert.equal(lineupsDiffer(full, [null, 'garchomp', 'basculegion', null, null, 'froslass']), false);
});

test('one different known member proves a change when the previous lineup is complete', () => {
  assert.equal(lineupsDiffer(full, [...full.slice(0, 5), 'heatran']), true);
});

test('unknown slots accommodate new discoveries until their capacity is exceeded', () => {
  const previous = [null, 'garchomp', 'basculegion', 'kingambit', 'sneasler', null];
  const possibleMatch = ['heatran', 'garchomp', 'basculegion', 'golisopod', 'sneasler', null];
  const differentTeam = ['heatran', 'garchomp', 'basculegion', 'golisopod', 'cobalion', null];
  assert.equal(lineupsDiffer(previous, possibleMatch), false);
  assert.equal(lineupsDiffer(previous, differentTeam), true);
  assert.equal(lineupsDiffer(differentTeam, previous), true);
});

test('duplicate identification counts toward the available slots exactly once per occurrence', () => {
  const first = ['greninja', null, 'heatran', 'basculegion', 'sneasler', 'kingambit'];
  assert.equal(lineupsDiffer(first, ['greninja', 'greninja', 'heatran', null, null, null]), false);
  assert.equal(lineupsDiffer(first, ['greninja', 'greninja', 'heatran', 'garchomp', null, null]), true);
});

test('an aligned rescan carries missing positions and can add new confirmed positions', () => {
  assert.deepEqual(retainAlignedLineup(full, [null, ...full.slice(1)]), full);
  const previous = [null, ...full.slice(1)];
  const current = [...full.slice(0, 5), null];
  assert.deepEqual(retainAlignedLineup(previous, current), full);
});

test('reordering, a different species or weak positional evidence cannot carry old positions', () => {
  const reordered = [full[1], full[0], null, ...full.slice(3)];
  const changed = ['heatran', null, ...full.slice(2)];
  const tooWeak = [...full.slice(0, 3), null, null, null];
  for (const current of [reordered, changed, tooWeak]) {
    assert.deepEqual(retainAlignedLineup(full, current), current);
  }
  const previous = [null, ...full.slice(1)];
  const moved = [full[1], null, ...full.slice(2)];
  assert.deepEqual(retainAlignedLineup(previous, moved), moved);
});
