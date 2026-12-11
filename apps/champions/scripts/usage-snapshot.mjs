export function normalizeUsageDay(value) {
  if (typeof value !== 'string') return '';
  const raw = value.trim();
  const folder = raw.match(/^(\d{2})_(\d{2})_(\d{4})$/);
  const iso = folder ? `${folder[3]}-${folder[2]}-${folder[1]}` : raw;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return '';
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(`${iso}T`) ? iso : '';
}

export function recordsWithUsage(pokemon) {
  return pokemon.flatMap((row) => [row, ...(row.forms || [])])
    .filter((row) => row.vgcDoublesMeta || row.vgcDoublesMoves?.length || row.vgcDoublesItems?.length);
}

export function latestUsageDay(records) {
  let latest = '';
  for (const row of records) {
    const day = normalizeUsageDay(row.vgcDoublesMeta?.usageSnapshot);
    if (day > latest) latest = day;
  }
  return latest;
}
