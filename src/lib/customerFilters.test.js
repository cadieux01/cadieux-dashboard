// ============================================================================
// Run with:  npm test     (node --test, no framework)
// ----------------------------------------------------------------------------
// What these are really guarding: the filter the user picked and the parameter
// the database receives are two different things, and nothing on screen tells
// you when they disagree. A wrong date bound does not throw — it just shows a
// plausible, wrong list. So the mapping is pinned here, dates included, with
// the clock fixed so a machine in any timezone gets the same answer.
// ============================================================================

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  CUSTOMER_TYPES,
  EMPTY_FILTERS,
  MAX_PAGE_SIZE,
  PRODUCTS,
  activeChips,
  addDays,
  clearFilter,
  filtersToSearchParams,
  firstOrderRange,
  hasActiveFilters,
  istToday,
  lastOrderRange,
  rupeesToPaise,
  searchParamsToFilters,
  startOfMonth,
  startOfWeek,
  toRpcParams,
} from './customerFilters.js'

// 2026-12-01T19:30:00Z is 2026-12-02 01:00 IST — the two zones are on
// DIFFERENT DAYS at this instant, which is the whole point of the fixture.
const LATE_UTC = new Date('2026-12-01T19:30:00Z')
const TODAY = '2026-12-01'

// ----------------------------------------------------------------- IST dates

test('today is IST, not the machine timezone', () => {
  assert.equal(istToday(LATE_UTC), '2026-12-02')
  // Same instant, UTC calendar, would be the 1st. If this ever equals the UTC
  // date, every "Today" filter is an hour-of-day away from being wrong.
  assert.notEqual(istToday(LATE_UTC), '2026-12-01')
})

test('addDays walks the calendar, not a local offset', () => {
  assert.equal(addDays('2026-12-01', -1), '2026-11-30')
  assert.equal(addDays('2026-01-01', -1), '2025-12-31')
  assert.equal(addDays('2026-02-28', 1), '2026-03-01')   // 2026 is not a leap year
  assert.equal(addDays('2024-02-28', 1), '2024-02-29')   // 2024 is
  assert.equal(addDays('2026-12-01', 0), '2026-12-01')
})

test('the week starts Monday and Sunday belongs to the week that ended', () => {
  assert.equal(startOfWeek('2026-12-01'), '2026-11-30') // Tue -> Mon
  assert.equal(startOfWeek('2026-11-30'), '2026-11-30') // Mon -> itself
  assert.equal(startOfWeek('2026-12-06'), '2026-11-30') // Sun -> the Monday 6 days back
  assert.equal(startOfMonth('2026-12-24'), '2026-12-01')
})

// ------------------------------------------------------------- date windows

test('recent and lapsed windows point in OPPOSITE directions', () => {
  // The bug this prevents: showing an active customer as lapsed, or vice
  // versa, because both were written as a `from` bound.
  assert.deepEqual(lastOrderRange('today', TODAY), { from: '2026-12-01', to: '2026-12-01' })
  assert.deepEqual(lastOrderRange('7d', TODAY), { from: '2026-11-25', to: '2026-12-01' })
  assert.deepEqual(lastOrderRange('30d', TODAY), { from: '2026-11-02', to: '2026-12-01' })

  assert.deepEqual(lastOrderRange('lapsed30', TODAY), { from: null, to: '2026-11-01' })
  assert.deepEqual(lastOrderRange('lapsed60', TODAY), { from: null, to: '2026-10-02' })
  assert.deepEqual(lastOrderRange('lapsed90', TODAY), { from: null, to: '2026-09-02' })

  assert.deepEqual(lastOrderRange('any', TODAY), { from: null, to: null })
})

test('"7 days" includes today, so it spans 7 calendar days not 8', () => {
  const { from, to } = lastOrderRange('7d', TODAY)
  const days = (Date.parse(to) - Date.parse(from)) / 86400000 + 1
  assert.equal(days, 7)
})

test('a custom range passes through, and a half-filled one keeps its open end', () => {
  assert.deepEqual(
    lastOrderRange('custom', TODAY, { from: '2026-01-01', to: '2026-01-31' }),
    { from: '2026-01-01', to: '2026-01-31' },
  )
  assert.deepEqual(lastOrderRange('custom', TODAY, { from: '2026-01-01' }), { from: '2026-01-01', to: null })
})

test('first-order presets anchor to the IST week and month', () => {
  assert.deepEqual(firstOrderRange('week', TODAY), { from: '2026-11-30', to: '2026-12-01' })
  assert.deepEqual(firstOrderRange('month', TODAY), { from: '2026-12-01', to: '2026-12-01' })
  assert.deepEqual(firstOrderRange('any', TODAY), { from: null, to: null })
})

// ----------------------------------------------------------------- revenue

test('a blank revenue box is NO BOUND, not a bound of zero', () => {
  // ₹0 as a minimum would still match everyone, but ₹0 as a MAXIMUM would
  // exclude every paying customer. Blank has to be null.
  assert.equal(rupeesToPaise(''), null)
  assert.equal(rupeesToPaise(null), null)
  assert.equal(rupeesToPaise(undefined), null)
  assert.equal(rupeesToPaise('0'), 0)
  assert.equal(rupeesToPaise('1250'), 125000)
  assert.equal(rupeesToPaise('1,250'), 125000)
  assert.equal(rupeesToPaise('₹1,250'), 125000)
  assert.equal(rupeesToPaise('abc'), null)
  assert.equal(rupeesToPaise('-5'), null)
})

// ------------------------------------------------------------ the mapping

test('customer types map to the windows that reproduce the live counts', () => {
  // prod 2026-12-01: 1,434 = 574 never + 659 new + 201 repeat, 12 of them 5+.
  const p = (type) => toRpcParams({ ...EMPTY_FILTERS, type }, { today: TODAY })
  assert.deepEqual([p('all').p_min_orders, p('all').p_max_orders], [0, null])
  assert.deepEqual([p('never').p_min_orders, p('never').p_max_orders], [0, 0])
  assert.deepEqual([p('new').p_min_orders, p('new').p_max_orders], [1, 1])
  assert.deepEqual([p('repeat').p_min_orders, p('repeat').p_max_orders], [2, null])
  assert.deepEqual([p('loyal').p_min_orders, p('loyal').p_max_orders], [5, null])
  assert.equal(CUSTOMER_TYPES.length, 5)
})

test('every unset filter is sent as NULL, never as "" or 0', () => {
  const p = toRpcParams(EMPTY_FILTERS, { today: TODAY })
  for (const key of [
    'p_search', 'p_max_orders', 'p_last_order_from', 'p_last_order_to',
    'p_first_order_from', 'p_first_order_to', 'p_min_revenue_paise',
    'p_max_revenue_paise', 'p_product', 'p_payment', 'p_source',
    'p_fulfillment', 'p_city', 'p_marketing_opt_in',
  ]) {
    assert.equal(p[key], null, `${key} should be null when unset, got ${JSON.stringify(p[key])}`)
  }
  // The two that legitimately have a non-null default.
  assert.equal(p.p_min_orders, 0)
  assert.equal(p.p_sort, 'revenue')
})

test('paging clamps to the server cap and computes the offset', () => {
  assert.equal(toRpcParams(EMPTY_FILTERS, { pageSize: 9999, today: TODAY }).p_limit, MAX_PAGE_SIZE)
  assert.equal(toRpcParams(EMPTY_FILTERS, { pageSize: 0, today: TODAY }).p_limit > 0, true)
  assert.equal(toRpcParams(EMPTY_FILTERS, { page: 2, pageSize: 200, today: TODAY }).p_offset, 400)
  assert.equal(toRpcParams(EMPTY_FILTERS, { page: -3, today: TODAY }).p_offset, 0)
})

test('an unknown sort or type is refused here rather than sent', () => {
  assert.throws(() => toRpcParams({ ...EMPTY_FILTERS, sort: 'profit' }, { today: TODAY }), /Unknown sort/)
  assert.throws(() => toRpcParams({ ...EMPTY_FILTERS, sort: '; drop table' }, { today: TODAY }), /Unknown sort/)
  assert.throws(() => toRpcParams({ ...EMPTY_FILTERS, type: 'vip' }, { today: TODAY }), /Unknown customer type/)
})

test('marketing opt-in is tri-state: yes, no, and unset', () => {
  const p = (v) => toRpcParams({ ...EMPTY_FILTERS, marketingOptIn: v }, { today: TODAY }).p_marketing_opt_in
  assert.equal(p('yes'), true)
  assert.equal(p('no'), false)
  assert.equal(p(''), null)
})

test('a full filter set maps end to end', () => {
  const p = toRpcParams({
    ...EMPTY_FILTERS,
    search: '  9876543210 ',
    type: 'repeat',
    lastOrder: '30d',
    firstOrder: 'month',
    product: 'multigrain',
    payment: 'cod',
    source: 'app',
    fulfillment: 'pickup',
    city: ' Vizag ',
    minRevenue: '500',
    maxRevenue: '5,000',
    marketingOptIn: 'yes',
    sort: 'last_order',
    desc: false,
  }, { page: 1, pageSize: 200, today: TODAY })

  assert.equal(p.p_search, '9876543210')
  assert.equal(p.p_min_orders, 2)
  assert.equal(p.p_max_orders, null)
  assert.equal(p.p_last_order_from, '2026-11-02')
  assert.equal(p.p_first_order_from, '2026-12-01')
  assert.equal(p.p_product, 'multigrain')
  assert.equal(p.p_payment, 'cod')
  assert.equal(p.p_source, 'app')
  assert.equal(p.p_fulfillment, 'pickup')
  assert.equal(p.p_city, 'Vizag')
  assert.equal(p.p_min_revenue_paise, 50000)
  assert.equal(p.p_max_revenue_paise, 500000)
  assert.equal(p.p_marketing_opt_in, true)
  assert.equal(p.p_sort, 'last_order')
  assert.equal(p.p_desc, false)
  assert.equal(p.p_offset, 200)
})

// --------------------------------------------------------------- URL state

test('filters survive a round trip through the URL', () => {
  const filters = {
    ...EMPTY_FILTERS,
    search: 'anita',
    type: 'loyal',
    lastOrder: 'lapsed60',
    product: 'burger-bun',
    city: 'MVP Colony',
    minRevenue: '1000',
    marketingOptIn: 'yes',
    sort: 'orders',
    desc: false,
  }
  const sp = filtersToSearchParams(filters, 2)
  const back = searchParamsToFilters(sp)
  assert.deepEqual(back.filters, filters)
  assert.equal(back.page, 2)
})

test('defaults are left out of the URL', () => {
  const sp = filtersToSearchParams(EMPTY_FILTERS, 0)
  assert.equal(sp.toString(), '')
})

test('a hand-edited URL cannot smuggle an invalid value to the database', () => {
  const { filters } = searchParamsToFilters('sort=profit&type=vip&product=gold&pay=crypto&src=carrier-pigeon&ful=teleport&optin=maybe&last=whenever&first=someday')
  assert.equal(filters.sort, 'revenue')
  assert.equal(filters.type, 'all')
  assert.equal(filters.product, '')
  assert.equal(filters.payment, '')
  assert.equal(filters.source, '')
  assert.equal(filters.fulfillment, '')
  assert.equal(filters.marketingOptIn, '')
  assert.equal(filters.lastOrder, 'any')
  assert.equal(filters.firstOrder, 'any')
  // And the sanitised result is still something the mapper will accept.
  assert.doesNotThrow(() => toRpcParams(filters, { today: TODAY }))
})

// ------------------------------------------------------------------- chips

test('chips appear only for filters that are doing something', () => {
  assert.equal(activeChips(EMPTY_FILTERS).length, 0)
  assert.equal(hasActiveFilters(EMPTY_FILTERS), false)
  // Sort is not a filter: changing it must not light up "Clear all".
  assert.equal(hasActiveFilters({ ...EMPTY_FILTERS, sort: 'name', desc: false }), false)

  const chips = activeChips({ ...EMPTY_FILTERS, type: 'repeat', product: 'multigrain', city: 'Vizag' })
  assert.equal(chips.length, 3)
  assert.equal(chips.find((c) => c.key === 'product').value, 'Multigrain Protein Bread')
})

test('clearing a preset also clears its orphan custom dates', () => {
  const f = { ...EMPTY_FILTERS, lastOrder: 'custom', lastOrderFrom: '2026-01-01', lastOrderTo: '2026-01-31' }
  const cleared = clearFilter(f, 'lastOrder')
  assert.equal(cleared.lastOrder, 'any')
  assert.equal(cleared.lastOrderFrom, '')
  assert.equal(cleared.lastOrderTo, '')
  // and the mapper then sends no date bound at all
  const p = toRpcParams(cleared, { today: TODAY })
  assert.equal(p.p_last_order_from, null)
  assert.equal(p.p_last_order_to, null)
})

test('the six shop products are the filter options', () => {
  assert.equal(PRODUCTS.length, 6)
  assert.deepEqual(
    PRODUCTS.map((p) => p.slug).sort(),
    ['burger-bun', 'high-protein', 'multigrain', 'multigrain-bun', 'multigrain-pizza-base', 'pizza-base'],
  )
})
