// ============================================================================
// DEMO FIXTURES — Central Stock, all six variants.
// ----------------------------------------------------------------------------
// WHY THIS FILE EXISTS AT ALL
// /admin/stock used to render a single line in demo mode — "Central stock is
// not available in demo mode." — which made the screen unverifiable without a
// real admin login against prod. These fixtures replace that dead end.
//
// WHY NOT demoData.js
// That file is ~1,500 lines, several other branches are editing it, and
// nothing already in it is needed here. A separate module means no rebase
// conflict over a file this feature only appends to.
//
// WHAT THE SHAPES ARE
// Exactly what the real sources return, so the page's own code paths run
// unchanged rather than taking a demo-only branch:
//   demoShelfLife()      → getShelfLife()         { [variant]: days }
//   demoBatches()        → listBatches()          central_stock_batches_v rows
//   demoArchivedBatches()→ listArchivedBatches()
//   demoBatchHolders()   → getBatchHolders()      { [batchId]: [{...}] }
//   demoStockPool()      → getStockPool()         { [variant]: {...} }
//
// expiry_at is a REAL TIMESTAMP on every row, computed here from created_at +
// the variant's shelf life. The page must read the countdown off expiry_at the
// same way it does in production — if the fixtures left it null, the demo
// would exercise a code path prod never takes and prove nothing about the
// countdown.
//
// Coverage is deliberate: every one of the six variants appears, and between
// them they populate all four lifecycle buckets (at hand / dispatched / sold
// out / expired). Only the two breads carry holders and sales, because only
// bread can be assigned onward — a fixture showing a dispatched pizza base
// would depict a state the database forbids.
// ============================================================================

// Explicit .js extension — REQUIRED, not stylistic. Vite resolves
// './stockVariants', plain Node ESM does not, and this module is loaded
// directly by `node --test`. Dropping the extension breaks the test run
// while leaving the dev server and the build perfectly green.
import { STOCK_VARIANTS, SHELF_LIFE_FALLBACK, stockVariantShort } from './stockVariants.js'

const HOUR = 60 * 60 * 1000
const DAY = 24 * HOUR

export function demoShelfLife() {
  return { ...SHELF_LIFE_FALLBACK }
}

// Fixed, readable scenario. `hoursAgo` is when the batch clock started, so
// expiry falls out of the shelf life and the row lands in the intended bucket.
// Held/sold are applied via demoBatchHolders() and the quantity_remaining
// below; together they satisfy qty = remaining + held + sold per batch, which
// is the identity the dev-mode reconciliation guard checks.
const SPEC = [
  // --- bread: the full lifecycle, including held and sold units ------------
  { n: 101, variant: 'multigrain',            qty: 120, rem:  70, hoursAgo: 6,   held: 30, sold: 20 },
  { n: 102, variant: 'multigrain',            qty:  80, rem:   0, hoursAgo: 40,  held:  0, sold: 80 },
  { n: 103, variant: 'plain',                 qty: 150, rem: 100, hoursAgo: 18,  held: 35, sold: 15 },
  { n: 104, variant: 'plain',                 qty:  60, rem:  25, hoursAgo: 150, held:  0, sold: 35 }, // past 5d → expired
  // --- the four new items: central only, never dispatched or sold ----------
  { n: 105, variant: 'burger-bun',            qty: 200, rem: 200, hoursAgo: 10,  held:  0, sold:  0 },
  { n: 106, variant: 'burger-bun',            qty:  90, rem:  90, hoursAgo: 160, held:  0, sold:  0 }, // past 6d → expired
  { n: 107, variant: 'multigrain-bun',        qty: 140, rem: 140, hoursAgo: 20,  held:  0, sold:  0 },
  { n: 108, variant: 'pizza-base',            qty: 110, rem: 110, hoursAgo: 30,  held:  0, sold:  0 },
  { n: 109, variant: 'multigrain-pizza-base', qty:  75, rem:  75, hoursAgo: 48,  held:  0, sold:  0 },
  // A second multigrain-pizza-base, close to its 4-day expiry, so the
  // countdown column has a row that is visibly short on time.
  { n: 110, variant: 'multigrain-pizza-base', qty:  40, rem:  40, hoursAgo: 90,  held:  0, sold:  0 },
]

function rowsFor(nowMs) {
  return SPEC.map((spec) => {
    const createdMs = nowMs - spec.hoursAgo * HOUR
    const shelfDays = SHELF_LIFE_FALLBACK[spec.variant] ?? 0
    return {
      id: `demo-batch-${spec.n}`,
      batch_number: spec.n,
      variant: spec.variant,
      edition: spec.variant,
      quantity: spec.qty,
      quantity_remaining: spec.rem,
      created_at: new Date(createdMs).toISOString(),
      // The real column: created_at + shelf life, set by a DB trigger.
      expiry_at: new Date(createdMs + shelfDays * DAY).toISOString(),
      created_by: null,
      note: null,
      archived_at: null,
      archived_by: null,
      archive_reason: null,
      is_archived: false,
      variant_label: stockVariantShort(spec.variant),
      __held: spec.held,
      __sold: spec.sold,
    }
  })
}

/**
 * One batch row, for a create performed IN DEMO MODE.
 *
 * Demo mode never touches supabase, so /admin/stock's create and edit forms
 * were unexercisable without a prod admin login — which made the one thing the
 * unlimited picker needs verified (that a future or long-past start is
 * accepted and lands in the right bucket) impossible to see.
 *
 * expiry_at is created_at + the variant's shelf life, exactly as the server
 * computes it: logistics.batch_expiry is
 *     select p_created_at + (s.shelf_life_days || ' days')::interval
 * applied by trg_set_batch_expiry. A future start therefore gets a future
 * expiry, and a very old one an expiry already past, with no special-casing.
 *
 * `shelfDays` may be a numeric string (PostgREST sends the numeric column as
 * "2.50"); null/'' falls back to the live table's value for that variant.
 */
export function demoBatchRow({ batchNumber, variant, quantity, createdAt, shelfDays = null }) {
  const createdMs = createdAt instanceof Date ? createdAt.getTime() : new Date(createdAt).getTime()
  const parsed = shelfDays === null || shelfDays === undefined || shelfDays === ''
    ? NaN
    : Number(shelfDays)
  const days = Number.isFinite(parsed) ? parsed : (SHELF_LIFE_FALLBACK[variant] ?? 0)
  return {
    id: `demo-batch-new-${batchNumber}`,
    batch_number: batchNumber,
    variant,
    edition: variant,
    quantity,
    quantity_remaining: quantity,
    created_at: new Date(createdMs).toISOString(),
    expiry_at: new Date(createdMs + days * DAY).toISOString(),
    created_by: null,
    note: null,
    archived_at: null,
    archived_by: null,
    archive_reason: null,
    is_archived: false,
    variant_label: stockVariantShort(variant),
  }
}

/** central_stock_batches_v rows, FIFO (oldest first) like the view. */
export function demoBatches(nowMs = Date.now()) {
  return rowsFor(nowMs)
    .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
    // eslint-disable-next-line no-unused-vars
    .map(({ __held, __sold, ...row }) => row)
}

/**
 * { [batchId]: [{ holder_name, role, units }] } — the shape getBatchHolders()
 * returns. Bread only: the four new variants cannot be assigned to anyone, so
 * giving them holders would depict an impossible state.
 */
export function demoBatchHolders(nowMs = Date.now()) {
  const out = {}
  for (const row of rowsFor(nowMs)) {
    if (!row.__held) continue
    out[row.id] = [
      {
        holder_id: 'demo-agent-1',
        holder_name: 'Demo Agent',
        role: 'sales',
        units: row.__held,
        variant: row.variant,
      },
    ]
  }
  return out
}

/** One archived row, so the admin "Show archived" surface is not empty. */
export function demoArchivedBatches(nowMs = Date.now()) {
  const createdMs = nowMs - 72 * HOUR
  return [
    {
      id: 'demo-batch-099',
      batch_number: 99,
      variant: 'pizza-base',
      edition: 'pizza-base',
      quantity: 25,
      quantity_remaining: 25,
      created_at: new Date(createdMs).toISOString(),
      expiry_at: new Date(createdMs + 6 * DAY).toISOString(),
      note: null,
      archived_at: new Date(nowMs - 70 * HOUR).toISOString(),
      archived_by: 'demo-admin',
      archived_by_name: 'Demo Admin',
      archive_reason: 'Duplicate entry — same tray counted twice',
      is_archived: true,
      variant_label: stockVariantShort('pizza-base'),
    },
  ]
}

/**
 * getStockPool()'s shape for all six. `active` is non-expired remaining,
 * `expired` the rest, `pending` the units reserved by pending assignments —
 * which only bread can have.
 */
export function demoStockPool(nowMs = Date.now()) {
  const rows = rowsFor(nowMs)
  const out = {}
  for (const { key } of STOCK_VARIANTS) {
    out[key] = { total: 0, active: 0, expired: 0, pending: 0, available: 0 }
  }
  for (const row of rows) {
    const bucket = out[row.variant]
    if (!bucket) continue
    const expired = new Date(row.expiry_at).getTime() <= nowMs
    bucket.total += row.quantity_remaining
    if (expired) bucket.expired += row.quantity_remaining
    else bucket.active += row.quantity_remaining
  }
  // A pending assignment on bread, so the "reserved by pending assignments"
  // caveat under At Hand is exercised rather than dead code.
  out.multigrain.pending = 10
  for (const { key } of STOCK_VARIANTS) {
    out[key].available = Math.max(0, out[key].active - out[key].pending)
  }
  return out
}

/**
 * The sales rows computeLifecycle() consumes, carrying product_variant as the
 * DISPLAY name exactly as logistics.sales does. Bread only.
 */
export function demoLifecycleSales(nowMs = Date.now()) {
  const out = []
  for (const row of rowsFor(nowMs)) {
    if (!row.__sold) continue
    out.push({
      product_variant:
        row.variant === 'multigrain'
          ? 'Multi-Grain High Protein Bread'
          : 'Plain High Protein Bread',
      units_sold: row.__sold,
      multigrain_retracted: 0,
      plain_retracted: 0,
    })
  }
  return out
}

/** Everything CentralStock needs for one demo render. */
export function demoCentralStock(nowMs = Date.now()) {
  return {
    shelf: demoShelfLife(),
    batches: demoBatches(nowMs),
    archived: demoArchivedBatches(nowMs),
    holders: demoBatchHolders(nowMs),
    pool: demoStockPool(nowMs),
    sales: demoLifecycleSales(nowMs),
  }
}
