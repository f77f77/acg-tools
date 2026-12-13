type Lineup = readonly (string | null)[];

/** Previous slot for each new position, only for a complete, unambiguous match. */
export function previousTeamOrder(previous: Lineup, current: Lineup): number[] | null {
  if (previous.length !== 6 || current.length !== 6 || previous.includes(null) ||
      new Set(previous).size !== 6 || new Set(current).size !== 6) return null;
  const order = current.map(key => previous.indexOf(key));
  return order.includes(-1) ? null : order;
}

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

/** Carry prior matches forward only when the rescan corroborates their positions. */
export function positionsAgree(previous: Lineup, current: Lineup): boolean {
  let matched = 0;
  for (const [slot, key] of current.entries()) {
    if (key === null) continue;
    if (previous[slot] === key) matched++;
    else if (previous[slot] !== null || previous.includes(key)) return false;
  }
  const known = previous.filter(Boolean).length;
  // Independently observed matches must outnumber the unconfirmed previous positions.
  return matched * 2 > known;
}

export function retainAlignedLineup(previous: Lineup, current: (string | null)[]): (string | null)[] {
  return positionsAgree(previous, current) ? current.map((key, slot) => key ?? previous[slot]) : current;
}
