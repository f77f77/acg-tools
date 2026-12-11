import assert from 'node:assert/strict';
import { test } from 'node:test';
import { lineupsDiffer } from '../src/lib/battleLineup.ts';

const full = ['froslass', 'garchomp', 'basculegion', 'kingambit', 'sneasler', 'golisopod'];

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
