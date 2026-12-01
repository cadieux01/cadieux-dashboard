// ============================================================================
// DEMO FIXTURES for logistics.admin_customers_filtered and
// logistics.admin_recent_orders.
// ----------------------------------------------------------------------------
// Deliberately NOT in demoData.js: that file is 1,500 lines and several windows
// are editing it, and nothing here is needed by anything already in it.
//
// These fixtures do not merely return rows — they APPLY the same filter
// semantics the SQL function applies, so demo mode actually exercises the
// filter UI instead of showing an unfiltered list under a filtered heading.
// Cancelled orders are excluded from counts, revenue and dates here exactly as
// the function excludes them.
//
// Shapes match the function signatures verified against prod on 2026-12-01:
//   admin_customers_filtered -> customer_id, full_name, phone, city,
//     signed_up_at, marketing_opt_in, total_orders, cancelled_orders,
//     total_items, total_revenue_paise, prepaid_orders, cod_orders,
//     pickup_orders, products text[], first_order_at, last_order_at,
//     days_since_last_order, total_count
//   admin_recent_orders -> order_id, order_number, public_ref, created_at,
//     status, customer_id, customer_name, phone, city, items jsonb,
//     item_count, total_paise, delivery_fee_paise, payment_mode,
//     payment_status, payment_method, fulfillment_type, delivery_date,
//     delivery_slot, delivery_address, source, is_preorder, customer_order_no
// ============================================================================

// Explicit .js: this module is reachable from `node --test`, and plain Node
// ESM does not do Vite's extensionless resolution.
import { PRODUCTS } from './customerFilters.js'

const FIRST = ['Rahul', 'Priya', 'Anita', 'Suresh', 'Meena', 'Vikram', 'Kavita', 'Arjun',
  'Sneha', 'Naveen', 'Divya', 'Karthik', 'Lakshmi', 'Ravi', 'Deepa', 'Sandeep',
  'Anjali', 'Manoj', 'Pooja', 'Girish']
const LAST = ['Kumar', 'Sharma', 'Das', 'Patel', 'Iyer', 'Reddy', 'Nair', 'Mehta',
  'Hegde', 'Pillai', 'Joshi', 'Rao', 'Menon', 'Verma', 'Bose']
const CITIES = ['MVP Colony', 'Gajuwaka', 'Seethammadhara', 'Dwaraka Nagar',
  'Madhurawada', 'Rushikonda', 'Beach Road', 'Akkayyapalem']
const SLOTS = ['7–9 am', '9–11 am', '5–7 pm', '7–9 pm']

/** Deterministic pseudo-random so the demo looks the same on every reload —
 *  a fixture that reshuffles makes "did my filter work?" unanswerable. */
function rng(seed) {
  let s = seed >>> 0
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0
    return s / 4294967296
  }
}

const DAY = 86400000

function buildCustomers() {
  const rand = rng(20261201)
  const now = Date.now()
  const out = []

  // 140 customers shaped to mirror the live distribution: most have never
  // ordered or ordered once, a few are repeats, a handful are loyal.
  for (let i = 0; i < 140; i++) {
    const name = `${FIRST[i % FIRST.length]} ${LAST[(i * 7) % LAST.length]}`
    const r = rand()
    let orders
    if (r < 0.40) orders = 0
    else if (r < 0.75) orders = 1
    else if (r < 0.94) orders = 2 + Math.floor(rand() * 3)
    else orders = 5 + Math.floor(rand() * 4)

    const cancelled = rand() < 0.12 ? 1 : 0
    const city = CITIES[Math.floor(rand() * CITIES.length)]
    const signedUpDaysAgo = 20 + Math.floor(rand() * 400)

    let firstAt = null
    let lastAt = null
    let daysSince = null
    let items = 0
    let revenue = 0
    let prepaid = 0
    let cod = 0
    let pickup = 0
    const products = []

    if (orders > 0) {
      const lastDaysAgo = Math.floor(rand() * 120)
      const spread = Math.floor(rand() * 180)
      lastAt = new Date(now - lastDaysAgo * DAY).toISOString()
      firstAt = new Date(now - (lastDaysAgo + spread) * DAY).toISOString()
      daysSince = lastDaysAgo
      for (let o = 0; o < orders; o++) {
        const qty = 1 + Math.floor(rand() * 3)
        const prod = PRODUCTS[Math.floor(rand() * PRODUCTS.length)]
        if (!products.includes(prod.slug)) products.push(prod.slug)
        items += qty
        revenue += qty * (69 + Math.floor(rand() * 92)) * 100
        if (rand() < 0.62) prepaid++
        else cod++
        if (rand() < 0.18) pickup++
      }
    }

    out.push({
      customer_id: `demo-cust-${i + 1}`,
      full_name: name,
      phone: `98765${String(40000 + i).padStart(5, '0')}`,
      city,
      signed_up_at: new Date(now - signedUpDaysAgo * DAY).toISOString(),
      marketing_opt_in: rand() < 0.45,
      total_orders: orders,
      cancelled_orders: cancelled,
      total_items: items,
      total_revenue_paise: revenue,
      prepaid_orders: prepaid,
      cod_orders: cod,
      pickup_orders: pickup,
      products,
      first_order_at: firstAt,
      last_order_at: lastAt,
      days_since_last_order: daysSince,
    })
  }
  return out
}

const CUSTOMERS = buildCustomers()

/** YYYY-MM-DD in IST for an ISO timestamp, matching how the SQL compares. */
function istDate(iso) {
  if (!iso) return null
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso))
}

const SORT_KEY = {
  revenue: (r) => r.total_revenue_paise,
  orders: (r) => r.total_orders,
  items: (r) => r.total_items,
  last_order: (r) => (r.last_order_at ? Date.parse(r.last_order_at) : -Infinity),
  first_order: (r) => (r.first_order_at ? Date.parse(r.first_order_at) : -Infinity),
  signed_up: (r) => Date.parse(r.signed_up_at),
  name: (r) => r.full_name.toLowerCase(),
}

/**
 * The demo stand-in for logistics.admin_customers_filtered.
 * Takes the SAME parameter object the RPC takes, so the page's mapping code is
 * exercised in demo mode rather than bypassed.
 */
export function demoFilteredCustomers(params = {}) {
  const {
    p_search, p_limit = 200, p_offset = 0, p_sort = 'revenue', p_desc = true,
    p_min_orders = 0, p_max_orders = null,
    p_last_order_from = null, p_last_order_to = null,
    p_first_order_from = null, p_first_order_to = null,
    p_min_revenue_paise = null, p_max_revenue_paise = null,
    p_product = null, p_payment = null, p_source = null,
    p_fulfillment = null, p_city = null, p_marketing_opt_in = null,
  } = params

  let rows = CUSTOMERS.filter((r) => {
    if (p_search) {
      const q = String(p_search).toLowerCase()
      if (!r.full_name.toLowerCase().includes(q) && !r.phone.includes(q)) return false
    }
    if (r.total_orders < Number(p_min_orders || 0)) return false
    if (p_max_orders !== null && p_max_orders !== undefined && r.total_orders > Number(p_max_orders)) return false

    const last = istDate(r.last_order_at)
    if (p_last_order_from && (!last || last < p_last_order_from)) return false
    if (p_last_order_to && (!last || last > p_last_order_to)) return false

    const first = istDate(r.first_order_at)
    if (p_first_order_from && (!first || first < p_first_order_from)) return false
    if (p_first_order_to && (!first || first > p_first_order_to)) return false

    if (p_min_revenue_paise !== null && r.total_revenue_paise < p_min_revenue_paise) return false
    if (p_max_revenue_paise !== null && r.total_revenue_paise > p_max_revenue_paise) return false

    if (p_product && !r.products.includes(p_product)) return false
    if (p_payment === 'prepaid' && r.prepaid_orders === 0) return false
    if (p_payment === 'cod' && r.cod_orders === 0) return false
    if (p_fulfillment === 'pickup' && r.pickup_orders === 0) return false
    if (p_fulfillment === 'delivery' && r.total_orders - r.pickup_orders === 0) return false
    // Source is not modelled per-customer in the fixture; treat every demo
    // customer as 'web' so the filter still narrows honestly instead of
    // pretending to match everything.
    if (p_source && p_source !== 'web') return false
    if (p_city && !r.city.toLowerCase().includes(String(p_city).toLowerCase())) return false
    if (p_marketing_opt_in !== null && p_marketing_opt_in !== undefined
        && r.marketing_opt_in !== p_marketing_opt_in) return false
    return true
  })

  const key = SORT_KEY[p_sort] || SORT_KEY.revenue
  rows = rows.slice().sort((a, b) => {
    const av = key(a), bv = key(b)
    const cmp = av < bv ? -1 : av > bv ? 1 : 0
    return p_desc ? -cmp : cmp
  })

  const total = rows.length
  return rows.slice(p_offset, p_offset + p_limit).map((r) => ({ ...r, total_count: total }))
}

// ------------------------------------------------------------- live orders

const STATUSES = ['confirmed', 'confirmed', 'confirmed', 'preparing', 'delivered', 'cancelled']

function makeOrder(n, createdAt) {
  const rand = rng(900000 + n)
  const cust = CUSTOMERS[n % CUSTOMERS.length]
  const lineCount = 1 + Math.floor(rand() * 3)
  const items = []
  let total = 0
  for (let i = 0; i < lineCount; i++) {
    const prod = PRODUCTS[Math.floor(rand() * PRODUCTS.length)]
    const qty = 1 + Math.floor(rand() * 3)
    const price = (69 + Math.floor(rand() * 92)) * 100
    items.push({ name: prod.name, slug: prod.slug, qty, unit_price_paise: price })
    total += qty * price
  }
  const pickup = rand() < 0.18
  const cancelled = rand() < 0.08
  const orderNo = 1 + Math.floor(rand() * 6)
  return {
    order_id: `demo-order-${n}`,
    order_number: `OLF${String(10450 + n).padStart(5, '0')}`,
    public_ref: `demo-${n}`,
    created_at: new Date(createdAt).toISOString(),
    status: cancelled ? 'cancelled' : STATUSES[Math.floor(rand() * (STATUSES.length - 1))],
    customer_id: cust.customer_id,
    customer_name: cust.full_name,
    phone: cust.phone,
    city: cust.city,
    items,
    item_count: items.reduce((s, i) => s + i.qty, 0),
    total_paise: total,
    delivery_fee_paise: pickup ? 0 : 3000,
    payment_mode: rand() < 0.62 ? 'prepaid' : 'cod',
    payment_status: 'paid',
    payment_method: 'upi',
    fulfillment_type: pickup ? 'pickup' : 'delivery',
    delivery_date: istDate(new Date(createdAt + DAY).toISOString()),
    delivery_slot: SLOTS[Math.floor(rand() * SLOTS.length)],
    delivery_address: `${cust.city}, Visakhapatnam`,
    source: ['web', 'app', 'offline'][Math.floor(rand() * 3)],
    is_preorder: rand() < 0.15,
    customer_order_no: orderNo,
  }
}

// Wall-clock anchor. Demo "new" orders arrive relative to when the module was
// first loaded, so polling visibly does something instead of returning the
// same list forever and making the feature look broken.
const BOOTED_AT = Date.now()
const NEW_ORDER_EVERY_MS = 45000

const BASE_ORDERS = Array.from({ length: 60 }, (_, i) =>
  makeOrder(1000 - i, BOOTED_AT - (i * 11 + 3) * 60000),
)

/**
 * The demo stand-in for logistics.admin_recent_orders.
 * Newest first. With p_since, returns only orders created after it — which is
 * exactly how the page polls, so the NEW badge and the (N) tab title are
 * genuinely exercised rather than mocked.
 */
export function demoRecentOrders({ p_since = null, p_limit = 50 } = {}) {
  const elapsed = Date.now() - BOOTED_AT
  const arrivals = Math.floor(elapsed / NEW_ORDER_EVERY_MS)
  const fresh = Array.from({ length: arrivals }, (_, i) =>
    makeOrder(2000 + i, BOOTED_AT + (i + 1) * NEW_ORDER_EVERY_MS),
  )

  let all = [...fresh, ...BASE_ORDERS].sort(
    (a, b) => Date.parse(b.created_at) - Date.parse(a.created_at),
  )
  if (p_since) {
    const t = Date.parse(p_since)
    all = all.filter((o) => Date.parse(o.created_at) > t)
  }
  return all.slice(0, p_limit)
}
