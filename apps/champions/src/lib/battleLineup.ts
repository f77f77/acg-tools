type Lineup = readonly (string | null)[];

/** The recognized species prove a new team once they cannot fit in the previous team's unknown slots. */
export function lineupsDiffer(previous: Lineup, current: Lineup): boolean {
  const remaining = previous.filter((key): key is string => key !== null);
  let unknownSlots = previous.length - remaining.length;
  for (const key of current) {
    if (key === null) continue;
    const match = remaining.indexOf(key);
    if (match >= 0) remaining.splice(match, 1);
    else if (unknownSlots === 0) return true;
    else unknownSlots -= 1;
  }
  return false;
}
