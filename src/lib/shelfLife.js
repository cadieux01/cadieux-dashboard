// ============================================================================
// SHELF LIFE — derived from the SERVER's expiry instant. No constants here.
// ----------------------------------------------------------------------------
// WHAT WAS WRONG
//
// This module used to open with:
//
//     export const SHELF_LIFE = {
//       multigrain: { days: 3, warnHours: 24 },
//       plain:      { days: 6, warnHours: 36 },
//     }
//
// Production says 2.5 and 5 (logistics.shelf_life_settings, read 2 Dec 2026).
// Every partner and agent countdown was therefore wrong in the dangerous
// direction: multigrain bread was shown with 12 hours more life than it has,
// and plain with a whole day more. Those are food-safety numbers, not
// cosmetics, and the error was invisible — the screens looked right, they just
// counted down to the wrong moment. An admin editing the shelf life in
// /admin/stock changed nothing here, because nothing here ever read the table.
//
// WHAT REPLACES IT
//
// Nothing in this file knows any shelf life. Every function derives from an
// EXPIRY INSTANT, and the caller gets that instant from one of two places, in
// this order of preference:
//
//   1. logistics.central_stock_batches.expiry_at — the real thing. Set by a DB
//      trigger as created_at + the variant's shelf life, and recomputed by the
//      server when an admin edits that shelf life. Reached via
//      getBatchFreshnessMap(batchIds) in lib/batches.js. Use this whenever the
//      row carries a batch_id.
//
//   2. assignment date + logistics.shelf_life_settings.shelf_life_days, for
//      rows with no batch_id (pre-batch history). Fetch the map with
//      getShelfLife() in lib/batches.js, which parses the NUMERIC column —
//      PostgREST sends it as a string, "2.50" not 2.5 — into a real number.
//
// If neither is available the answer is UNKNOWN and these functions return
// nulls. That is deliberate: with the old constants gone there is nothing left
// to guess with, and a guessed expiry is exactly what this change removes. The
// UI renders an em-dash.
//
// BREAD ONLY. The screens that use this module are partner- and agent-facing,
// and logistics.allotments / partner_assignments / agent_inventory_ledger /
// unsold_units all CHECK variant IN ('multigrain','plain'). Nothing here is
// variant-aware any more, so there is no list left to widen by accident.
//
// This module stays dependency-free (no supabase import) so `node --test` can
// load it. Fetching lives in lib/batches.js; the pages wire the two together.
// ============================================================================

const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

/**
 * How much of a shelf life remains before a row counts as "expiring soon".
 *
 * This replaces the old per-variant warnHours (multigrain 24, plain 36), which
 * were absolute hours set against shelf lives that were themselves wrong. As a
 * FRACTION it stays sensible whatever the admin sets, and it is self-consistent
 * across variants, which the old pair was not — 24h of a 3-day life is 33%,
 * 36h of 6 days is 25%.
 *
 * Against the real shelf lives this works out as:
 *   multigrain  60h total → warns with 20h left  (was 24h)
 *   plain      120h total → warns with 40h left  (was 36h)
 *
 * So the warning window shifts by a few hours either way, rather than silently
 * keeping numbers pinned to a shelf life that never existed.
 */
export const EXPIRING_SOON_FRACTION = 1 / 3

/** Parse a date-only 'YYYY-MM-DD' or a full timestamp to ms, or null. */
function toMs(value) {
  if (value === null || value === undefined || value === '') return null
  if (value instanceof Date) {
    const t = value.getTime()
    return Number.isFinite(t) ? t : null
  }
  // A bare date is read as LOCAL midnight, matching how assignment dates have
  // always been interpreted on these screens. Appending the time is what makes
  // that explicit — `new Date('2026-12-02')` alone is parsed as UTC.
  const s = typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? `${value}T00:00:00`
    : value
  const ms = new Date(s).getTime()
  return Number.isFinite(ms) ? ms : null
}

/** Coerce a shelf life to a positive number of days, else null. */
function toDays(value) {
  if (value === null || value === undefined || value === '') return null
  const n = Number(value)                 // numeric arrives from PostgREST as "2.50"
  return Number.isFinite(n) && n > 0 ? n : null
}

/**
 * The expiry instant for a row, in ms, or null when it cannot be known.
 *
 *   { expiryAt }                   → the server's column, used as-is
 *   { startedAt, shelfLifeDays }   → derived, for a row with no batch
 *
 * `expiryAt` always wins. It is the value the database itself acts on, and
 * computing a second answer alongside it is how the two drift apart.
 */
export function resolveExpiry({ expiryAt = null, startedAt = null, shelfLifeDays = null } = {}) {
  const fromServer = toMs(expiryAt)
  if (fromServer !== null) return { expiryMs: fromServer, source: 'batch' }

  const start = toMs(startedAt)
  const days = toDays(shelfLifeDays)
  if (start === null || days === null) return { expiryMs: null, source: 'unknown' }
  return { expiryMs: start + days * DAY_MS, source: 'shelf_life_settings' }
}

/** Hours until an expiry instant (negative once past). null if unknown. */
export function hoursUntil(expiryMs, now = Date.now()) {
  if (expiryMs === null || expiryMs === undefined) return null
  const nowMs = now instanceof Date ? now.getTime() : now
  return (expiryMs - nowMs) / HOUR_MS
}

/**
 * Everything the shelf-life UIs need for one row, from a server expiry.
 *
 * Pass the row's batch expiry when it has one, otherwise its assignment date
 * plus the shelf life read from shelf_life_settings. Returns `known: false`
 * and nulls when neither is available — render an em-dash, never a guess.
 *
 *   { known, status, source, hoursRemaining, expiryMs,
 *     total, day, daysLeft, pctUsed, lastDay }
 *
 * `total` is in days and is DERIVED from the span, so for a batch-backed row it
 * reflects the shelf life the server actually applied — including a later admin
 * edit — rather than anything this client believes.
 */
export function shelfInfo({
  expiryAt = null,
  startedAt = null,
  shelfLifeDays = null,
  now = Date.now(),
} = {}) {
  const { expiryMs, source } = resolveExpiry({ expiryAt, startedAt, shelfLifeDays })
  const nowMs = now instanceof Date ? now.getTime() : now

  if (expiryMs === null) {
    return {
      known: false, source, status: null, hoursRemaining: null, expiryMs: null,
      total: null, day: null, daysLeft: null, pctUsed: null, lastDay: false,
    }
  }

  const hoursRemaining = (expiryMs - nowMs) / HOUR_MS

  // The span this row's clock runs over. Prefer the real start (a batch's
  // created_at, or the assignment date); fall back to the shelf life itself.
  const start = toMs(startedAt)
  const days = toDays(shelfLifeDays)
  const totalMs = start !== null && expiryMs > start
    ? expiryMs - start
    : (days !== null ? days * DAY_MS : null)

  const totalDays = totalMs === null ? null : totalMs / DAY_MS
  const expired = hoursRemaining <= 0

  let pctUsed = null
  let day = null
  let lastDay = false
  if (totalMs !== null && totalMs > 0) {
    const elapsedMs = totalMs - hoursRemaining * HOUR_MS
    pctUsed = Math.min(100, Math.max(0, (elapsedMs / totalMs) * 100))
    // Day 1 is the first day of the clock, clamped into [1, ceil(total)]. A
    // 2.5-day life has a day 3, which is half a day long.
    const lastDayNumber = Math.max(1, Math.ceil(totalDays))
    day = Math.min(Math.max(Math.floor(elapsedMs / DAY_MS) + 1, 1), lastDayNumber)
    lastDay = !expired && day >= lastDayNumber
  }

  const warnHours = totalMs === null ? null : (totalMs / HOUR_MS) * EXPIRING_SOON_FRACTION
  const status = expired
    ? 'expired'
    : (warnHours !== null && hoursRemaining <= warnHours ? 'expiring_soon' : 'active')

  return {
    known: true,
    source,
    status,
    hoursRemaining,
    expiryMs,
    total: totalDays,
    day,
    daysLeft: Math.max(0, Math.ceil(hoursRemaining / 24)),
    pctUsed,
    lastDay,
  }
}

/**
 * Human-readable time left / past. Still pure — it takes hours and knows
 * nothing about variants. Now renders an em-dash for an unknown value rather
 * than "NaN left".
 */
export function timeLabel(hoursRemaining) {
  if (hoursRemaining === null || hoursRemaining === undefined || !Number.isFinite(hoursRemaining)) {
    return '—'
  }
  const abs = Math.abs(hoursRemaining)
  if (abs < 1) return hoursRemaining >= 0 ? '<1h left' : 'Just expired'
  if (abs < 24) {
    const h = Math.round(abs)
    return hoursRemaining >= 0 ? `${h}h left` : `${h}h past`
  }
  const d = Math.round(abs / 24)
  return hoursRemaining >= 0 ? `${d}d left` : `${d}d past`
}

/**
 * The day number a unit was sold on, relative to its assignment date.
 * sellDay = floor((saleDate - assignmentDate) / 24h) + 1  (1-based).
 * Never depended on a shelf life; behaviour unchanged.
 */
export function sellDay(assignedDate, saleDate) {
  const a = toMs(assignedDate)
  const s = toMs(saleDate)
  if (a === null || s === null) return 1
  return Math.max(1, Math.floor((s - a) / DAY_MS) + 1)
}
