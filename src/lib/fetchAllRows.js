// PostgREST caps every response at a server-side maximum (1000 rows on this
// project) and returns the truncated page with HTTP 200 and no error. A caller
// that does `const { data } = await supabase.from(...).select(...)` therefore
// cannot tell a complete 1000-row answer from a truncated one — the list is
// quietly short, or an aggregate quietly undercounts. The same failure hid 368
// customers on the website side.
//
// fetchAllRows removes that failure mode by paging with .range() until a short
// page proves the end was reached, so the result is complete at ANY row count.
//
// WHY NOT UI PAGINATION: measured on prod (ref uejagupcwevadfhfuadv) on
// 2026-11-29, the three team queries return 7 partners, 10 agents and 1 lead;
// logistics.sales holds 12 rows. Nothing is within two orders of magnitude of
// the cap, so page-through controls would add state and a way to get lost for
// no benefit today. This keeps the screens as single scrolling lists while
// making silent truncation impossible as they grow. If you want page-through
// controls as well, that is a UI decision, not a correctness one.
export const POSTGREST_MAX_ROWS = 1000

// makeQuery(from, to) must build a FRESH query each call — a supabase-js
// builder is a thenable and cannot be re-executed or re-ranged once awaited.
export async function fetchAllRows(makeQuery, { pageSize = POSTGREST_MAX_ROWS } = {}) {
  const rows = []
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await makeQuery(from, from + pageSize - 1)
    if (error) throw error
    const batch = data || []
    rows.push(...batch)
    // A page shorter than the window is the only honest end-of-data signal:
    // an exactly-full page may or may not be the last one, so we ask again.
    if (batch.length < pageSize) return rows
  }
}
