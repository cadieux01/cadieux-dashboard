import test from 'node:test'
import assert from 'node:assert/strict'

import { timeAgo } from './timeAgo.js'
import { demoFilteredCustomers, demoRecentOrders } from './demoWebsiteData.js'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const ago = (ms) => new Date(NOW - ms).toISOString()

test('relative time reads in the unit a human would use', () => {
  assert.equal(timeAgo(ago(5_000), NOW), 'just now')
  assert.equal(timeAgo(ago(44_000), NOW), 'just now')
  assert.equal(timeAgo(ago(60_000), NOW), '1m ago')
  assert.equal(timeAgo(ago(45 * 60_000), NOW), '45m ago')
  assert.equal(timeAgo(ago(3 * 3_600_000), NOW), '3h ago')
  assert.equal(timeAgo(ago(50 * 3_600_000), NOW), '2d ago')
})

test('a clock skew in the future reads as "just now", never as negative', () => {
  assert.equal(timeAgo(new Date(NOW + 60_000).toISOString(), NOW), 'just now')
})

test('missing or unparseable timestamps render as empty, not "NaN ago"', () => {
  assert.equal(timeAgo(null, NOW), '')
  assert.equal(timeAgo(undefined, NOW), '')
  assert.equal(timeAgo('not a date', NOW), '')
})

// ---------------------------------------------------------- demo fixtures
// Demo mode has to EXERCISE the filters, not bypass them: a fixture that
// ignores its parameters makes demo verification worthless, because every
// filter appears to "work" while changing nothing.

test('the demo customer fixture actually applies its filters', () => {
  const all = demoFilteredCustomers({ p_limit: 200 })
  assert.ok(all.length > 0)
  const total = Number(all[0].total_count)

  const never = demoFilteredCustomers({ p_limit: 200, p_min_orders: 0, p_max_orders: 0 })
  assert.ok(never.length > 0, 'the fixture should contain never-ordered customers')
  assert.ok(never.every((r) => r.total_orders === 0))
  assert.ok(Number(never[0].total_count) < total, 'filtering must narrow the total')

  const loyal = demoFilteredCustomers({ p_limit: 200, p_min_orders: 5 })
  assert.ok(loyal.every((r) => r.total_orders >= 5))

  const optedIn = demoFilteredCustomers({ p_limit: 200, p_marketing_opt_in: true })
  assert.ok(optedIn.every((r) => r.marketing_opt_in === true))
})

test('the demo fixture sorts and pages like the server does', () => {
  const page1 = demoFilteredCustomers({ p_limit: 10, p_offset: 0, p_sort: 'revenue', p_desc: true })
  const page2 = demoFilteredCustomers({ p_limit: 10, p_offset: 10, p_sort: 'revenue', p_desc: true })
  assert.equal(page1.length, 10)
  // descending, and page 2 continues below page 1 rather than repeating it
  assert.ok(page1[0].total_revenue_paise >= page1[9].total_revenue_paise)
  assert.ok(page1[9].total_revenue_paise >= page2[0].total_revenue_paise)
  assert.notEqual(page1[0].customer_id, page2[0].customer_id)
  // total_count is the FILTERED total, identical on every row of the page
  assert.equal(page1[0].total_count, page2[0].total_count)
})

test('the demo orders fixture is newest-first and honours p_since', () => {
  const rows = demoRecentOrders({ p_limit: 20 })
  assert.ok(rows.length > 0)
  for (let i = 1; i < rows.length; i++) {
    assert.ok(
      Date.parse(rows[i - 1].created_at) >= Date.parse(rows[i].created_at),
      'orders must come back newest first',
    )
  }
  // p_since is how the page polls: nothing already shown may come back, or
  // every poll would re-announce the same order as new.
  const newest = rows[0].created_at
  const after = demoRecentOrders({ p_since: newest, p_limit: 20 })
  assert.ok(after.every((o) => Date.parse(o.created_at) > Date.parse(newest)))
})

test('demo orders carry the fields the card actually draws', () => {
  const [o] = demoRecentOrders({ p_limit: 1 })
  for (const key of [
    'order_number', 'created_at', 'status', 'customer_name', 'phone', 'items',
    'item_count', 'total_paise', 'payment_mode', 'fulfillment_type', 'source',
    'customer_order_no',
  ]) {
    assert.ok(o[key] !== undefined, `demo order missing ${key}`)
  }
  assert.ok(Array.isArray(o.items) && o.items.length > 0)
  assert.ok(['prepaid', 'cod', 'other'].includes(o.payment_mode))
})
