import test from 'node:test'
import assert from 'node:assert/strict'

import {
  demoShelfLife,
  demoBatches,
  demoBatchHolders,
  demoArchivedBatches,
  demoStockPool,
  demoLifecycleSales,
  demoCentralStock,
} from './demoCentralStock.js'
import {
  STOCK_VARIANT_KEYS,
  BREAD_VARIANT_KEYS,
  SHELF_LIFE_FALLBACK,
} from './stockVariants.js'

// A fixed instant, so expiry classification is deterministic rather than
// depending on when the suite happens to run.
const NOW = Date.parse('2026-12-02T09:00:00Z')

test('the fixtures cover all six variants', () => {
  const seen = new Set(demoBatches(NOW).map((b) => b.variant))
  for (const k of STOCK_VARIANT_KEYS) {
    assert.ok(seen.has(k), `no demo batch for ${k} — it would be unverifiable`)
  }
})

test('every batch carries a real expiry_at derived from its shelf life', () => {
  // The page reads its countdown off expiry_at, exactly as prod does. A null
  // here would exercise a branch production never takes.
  for (const b of demoBatches(NOW)) {
    assert.ok(b.expiry_at, `batch ${b.batch_number} has no expiry_at`)
    const created = Date.parse(b.created_at)
    const expiry = Date.parse(b.expiry_at)
    assert.ok(Number.isFinite(created) && Number.isFinite(expiry))
    const days = (expiry - created) / 86400000
    assert.ok(
      Math.abs(days - SHELF_LIFE_FALLBACK[b.variant]) < 1e-9,
      `batch ${b.batch_number}: expiry is ${days}d after start, shelf life is ${SHELF_LIFE_FALLBACK[b.variant]}d`,
    )
  }
})

test('multigrain expires on a 2.5-day clock, not a 3-day one', () => {
  const mg = demoBatches(NOW).find((b) => b.variant === 'multigrain')
  const hours = (Date.parse(mg.expiry_at) - Date.parse(mg.created_at)) / 3600000
  assert.equal(hours, 60)
})

test('batches are FIFO — oldest first, like the view', () => {
  const rows = demoBatches(NOW)
  for (let i = 1; i < rows.length; i++) {
    assert.ok(
      Date.parse(rows[i - 1].created_at) <= Date.parse(rows[i].created_at),
      'demo batches must come back oldest-first',
    )
  }
})

test('all four lifecycle buckets are populated, so no tab is dead on arrival', () => {
  const rows = demoBatches(NOW)
  const holders = demoBatchHolders(NOW)
  const held = (id) => (holders[id] || []).reduce((s, h) => s + h.units, 0)

  let atHand = 0, dispatched = 0, soldOut = 0, expired = 0
  for (const b of rows) {
    const isExpired = Date.parse(b.expiry_at) <= NOW
    const h = held(b.id)
    const sold = Math.max(0, b.quantity - b.quantity_remaining - h)
    if (isExpired) expired += b.quantity_remaining + h
    else {
      atHand += b.quantity_remaining
      dispatched += h
    }
    soldOut += sold
  }
  assert.ok(atHand > 0, 'At Hand is empty')
  assert.ok(dispatched > 0, 'Dispatched is empty')
  assert.ok(soldOut > 0, 'Sold Out is empty')
  assert.ok(expired > 0, 'Expired is empty')
})

test('the per-batch identity closes: qty = remaining + held + sold', () => {
  // This is the identity the dev-mode reconciliation guard asserts. Fixtures
  // that broke it would make the demo console.warn on every render and train
  // everyone to ignore a real warning.
  const holders = demoBatchHolders(NOW)
  for (const b of demoBatches(NOW)) {
    const held = (holders[b.id] || []).reduce((s, h) => s + h.units, 0)
    const sold = b.quantity - b.quantity_remaining - held
    assert.ok(
      sold >= 0,
      `batch ${b.batch_number}: held(${held}) exceeds what left central`,
    )
    assert.equal(b.quantity_remaining + held + sold, b.quantity)
  }
})

// ----------------------------------------------------------- requirement 4
test('only bread is ever dispatched or sold in the fixtures', () => {
  // Buns and pizza bases cannot reach allotments / partner_assignments /
  // agent_inventory_ledger — the CHECK constraints reject them. A fixture
  // showing a dispatched pizza base would depict an impossible state and make
  // the demo a misleading reference.
  const byId = Object.fromEntries(demoBatches(NOW).map((b) => [b.id, b]))
  for (const [batchId, rows] of Object.entries(demoBatchHolders(NOW))) {
    const variant = byId[batchId].variant
    assert.ok(
      BREAD_VARIANT_KEYS.includes(variant),
      `${variant} has holders but cannot be assigned`,
    )
    for (const h of rows) assert.ok(h.units > 0)
  }
  for (const s of demoLifecycleSales(NOW)) {
    const v = s.product_variant.toLowerCase()
    assert.ok(
      !v.includes('bun') && !v.includes('pizza'),
      `a sale of "${s.product_variant}" cannot exist`,
    )
  }
})

test('the four new items have stock at hand but nothing reserved', () => {
  const pool = demoStockPool(NOW)
  for (const k of STOCK_VARIANT_KEYS) {
    assert.ok(pool[k], `pool is missing ${k}`)
    assert.ok(pool[k].total > 0, `${k} should hold some stock to look at`)
  }
  for (const k of ['burger-bun', 'pizza-base', 'multigrain-bun', 'multigrain-pizza-base']) {
    assert.equal(pool[k].pending, 0, `${k} cannot be reserved — it cannot be assigned`)
  }
})

test('the pool exercises the reserved caveat on bread', () => {
  const pool = demoStockPool(NOW)
  assert.ok(pool.multigrain.pending > 0)
  // available = active − pending, never negative
  for (const k of STOCK_VARIANT_KEYS) {
    assert.equal(pool[k].available, Math.max(0, pool[k].active - pool[k].pending))
    assert.ok(pool[k].available >= 0)
  }
})

test('shelf-life fixtures are the six live values', () => {
  assert.deepEqual(demoShelfLife(), SHELF_LIFE_FALLBACK)
})

test('the archived surface is not empty', () => {
  const rows = demoArchivedBatches(NOW)
  assert.ok(rows.length > 0)
  assert.ok(rows[0].archived_at)
  assert.ok(rows[0].archive_reason)
})

test('demoCentralStock bundles everything one render needs', () => {
  const d = demoCentralStock(NOW)
  for (const key of ['shelf', 'batches', 'archived', 'holders', 'pool', 'sales']) {
    assert.ok(d[key] !== undefined, `missing ${key}`)
  }
  assert.ok(Array.isArray(d.batches) && d.batches.length > 0)
})

test('internal bookkeeping fields do not leak into the rendered rows', () => {
  // __held / __sold drive the fixture maths; a row handed to the page must
  // look exactly like a central_stock_batches_v row.
  for (const b of demoBatches(NOW)) {
    assert.equal(b.__held, undefined)
    assert.equal(b.__sold, undefined)
    for (const col of [
      'id', 'batch_number', 'variant', 'edition', 'quantity',
      'quantity_remaining', 'created_at', 'expiry_at', 'archived_at',
    ]) {
      assert.ok(col in b, `row is missing the ${col} column`)
    }
  }
})
