export function majorTracking(history) {
  let last = null;
  for (const entry of Array.isArray(history) ? history : []) {
    if (entry?.type !== 'service' || !entry.majorService) continue;
    const km = Math.round(Number(entry.km));
    last = Math.max(last ?? 0, Number.isFinite(km) ? Math.min(2_000_000_000, km) : 0);
  }
  const next = last === null ? 0 : last + 10_000;
  return {
    hasMajorService: last !== null,
    lastMajorServiceKm: last ?? 0,
    lastMajorServiceMilestoneKm: last ?? 0,
    // Preserve the field for older snapshots.
    pendingMajorServiceKm: 0,
    nextMajorServiceKm: next,
    majorServiceTargetKm: next
  };
}
