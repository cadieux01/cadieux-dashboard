// ============================================================================
// wheelYears — the Year column's options for WheelDateTime.
// ----------------------------------------------------------------------------
// Raja wants no limits on a stock start time, so the picker gained a Year
// wheel spanning last year → next year.
//
// That span alone is not enough, and the reason is a correctness bug rather
// than a convenience: the picker is CONTROLLED, and each column scrolls to the
// index of its current value. A batch created in, say, 2024 and edited today
// would have a year that is not in the list — index -1 — and the column would
// scroll to a nonsense row, report the wrong aria-valuetext, and silently
// rewrite the batch's year the moment any other wheel settled. A wheel must
// always be able to represent the value it is showing.
//
// So the list is the three-year span UNIONED with the value's own year, sorted.
// Editing an old batch shows its real year; everything else sees exactly the
// span. Dependency-free so `node --test` can load it.
// ============================================================================

/** How far either side of the current year the wheel reaches. */
export const YEAR_SPAN = 1

/**
 * Sorted, de-duplicated year options: [thisYear − SPAN … thisYear + SPAN] plus
 * `valueYear` when it falls outside that range.
 *
 * `now` is injectable so the suite does not depend on the real clock.
 */
export function buildYears(valueYear, now = Date.now()) {
  const thisYear = new Date(now instanceof Date ? now.getTime() : now).getFullYear()
  const years = new Set()
  for (let y = thisYear - YEAR_SPAN; y <= thisYear + YEAR_SPAN; y++) years.add(y)
  if (Number.isInteger(valueYear)) years.add(valueYear)
  return [...years].sort((a, b) => a - b)
}
