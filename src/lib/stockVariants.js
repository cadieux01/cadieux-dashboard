// ============================================================================
// CENTRAL STOCK PRODUCT CATALOGUE — the six variants central stock can hold.
// ----------------------------------------------------------------------------
// WHY THIS IS NOT IN demoData.js's VARIANTS
//
// VARIANTS is the BREAD pair, and a dozen partner/agent screens index it
// directly — `VARIANTS.multigrain.short`, `VARIANTS[key].price`,
// `Object.keys(VARIANTS)`. Adding four keys there would make buns and pizza
// bases appear in the agent Units picker, the Sell-for-Partner variant box,
// the earnings calculator and the unsold ledger, all of which draw on tables
// whose CHECK constraints accept only ('multigrain','plain'). The UI would
// offer a choice the database then rejects.
//
// So: central stock gets its own catalogue. The two sets are deliberately
// separate, and BREAD_VARIANT_KEYS is the one the assignment path uses.
//
// Verified against prod (uejagupcwevadfhfuadv) rather than taken on trust:
//   logistics.central_stock_batches / shelf_life_settings / stock_pool /
//   price_settings      CHECK variant IN (all six below)
//   logistics.allotments / partner_assignments / partner_requests /
//   agent_inventory_ledger / unsold_units
//                       CHECK variant IN ('multigrain','plain')
//
// That asymmetry is the whole feature: central stock can hold six, only
// bread can be assigned onward.
//
// This module is dependency-free on purpose — it is imported by `node --test`.
// ============================================================================

// Order here IS the order of the "New stock entry" dropdown and of every
// summary list. Names are the SHOP names.
//
// `short` is the compact label for tiles, chips and table cells. Note that
// 'plain' is shown as "Protein Rich" — the KEY stays 'plain' everywhere
// (database, RPC arguments, URLs); only the label changed.
export const STOCK_VARIANTS = [
  { key: 'multigrain',            name: 'Multigrain Protein Bread',           short: 'Multigrain' },
  { key: 'plain',                 name: 'Protein Rich Bread',                 short: 'Protein Rich' },
  { key: 'burger-bun',            name: 'Protein Burger Bun',                 short: 'Burger Bun' },
  { key: 'multigrain-bun',        name: 'Multigrain Protein Burger Bun',      short: 'MG Burger Bun' },
  { key: 'pizza-base',            name: 'Protein Pizza Base',                 short: 'Pizza Base' },
  { key: 'multigrain-pizza-base', name: 'Multigrain Protein Pizza Base',      short: 'MG Pizza Base' },
]

export const STOCK_VARIANT_KEYS = STOCK_VARIANTS.map((v) => v.key)

const BY_KEY = Object.fromEntries(STOCK_VARIANTS.map((v) => [v.key, v]))

// The assignment path. These two, and only these two, may reach allotments,
// partner_assignments, partner_requests, agent_inventory_ledger and
// unsold_units — the database rejects anything else.
export const BREAD_VARIANT_KEYS = ['multigrain', 'plain']

/** Full shop name, e.g. 'Multigrain Protein Burger Bun'. */
export function stockVariantName(key) {
  return BY_KEY[key]?.name || key
}

/** Compact label for tiles / chips / table cells, e.g. 'MG Burger Bun'. */
export function stockVariantShort(key) {
  return BY_KEY[key]?.short || key
}

/** True for the two bread variants that can be assigned onward. */
export function isBreadVariant(key) {
  return BREAD_VARIANT_KEYS.includes(key)
}

// Shelf life in days, read from prod's logistics.shelf_life_settings on
// 2 Dec 2026. These are FALLBACKS only — the live values are fetched, and a
// shelf life the admin edits must win. They exist so a failed fetch shows
// something plausible rather than every product at 0 days.
//
// multigrain is 2.5 — the shortest of the six and the reason p_days is
// numeric. A fallback of 3 (the old hardcoded value) would overstate a
// bread's life by 12 hours, which is a food-safety number, not a cosmetic one.
export const SHELF_LIFE_FALLBACK = {
  multigrain: 2.5,
  plain: 5,
  'burger-bun': 6,
  'multigrain-bun': 4,
  'pizza-base': 6,
  'multigrain-pizza-base': 4,
}

/**
 * Human label for a shelf life held as a decimal number of days.
 *
 * A fractional day is shown in HOURS, because "2.5 days" is how you get a
 * batch thrown out half a day late: nobody reads it as 60 hours. Whole days
 * stay days. Anything that is neither a whole day nor a whole number of hours
 * is shown as days to one decimal rather than silently rounded.
 *
 *   2.5 → '60 hours'   5 → '5 days'   1 → '1 day'   0.25 → '6 hours'
 */
export function formatShelfLife(days) {
  // Number(null) and Number('') are both 0, which would render a missing
  // shelf life as a confident "0 days". Reject emptiness first.
  if (days === null || days === undefined || days === '') return '—'
  const d = Number(days)
  if (!Number.isFinite(d)) return '—'
  if (Number.isInteger(d)) return `${d} day${d === 1 ? '' : 's'}`
  const hours = d * 24
  if (Number.isInteger(hours)) return `${hours} hour${hours === 1 ? '' : 's'}`
  return `${Number(d.toFixed(1))} days`
}

/**
 * Coerce one shelf-life value to a number.
 *
 * PostgREST serialises `numeric` as a STRING — logistics.shelf_life_settings
 * .shelf_life_days comes back as "2.50", not 2.5. Left as-is it renders as
 * "2.50 days", breaks `=== 2.5`, and makes `days * 24` depend on JS coercion.
 * Every read of that column goes through here.
 *
 * null / '' / undefined take the fallback. Note that Number('') is 0, not
 * NaN — a blank column read as 0 days would expire every batch on creation,
 * so emptiness is rejected before the coercion, not after it.
 */
export function toShelfDays(value, fallback = null) {
  if (value === null || value === undefined || value === '') return fallback
  const n = Number(value)
  return Number.isFinite(n) ? n : fallback
}
