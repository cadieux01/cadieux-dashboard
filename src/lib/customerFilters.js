// ============================================================================
// CUSTOMER FILTERS — filter state <-> URL <-> RPC parameters.
// ----------------------------------------------------------------------------
// Imports NOTHING, like customerAccess.js and for the same reason: anything
// that reaches src/lib/supabase.js pulls in `import.meta.env`, which exists
// only under Vite, and then `node --test` cannot load it. The mapping from a
// filter the user picked to the parameter the database receives is the part
// most likely to be silently wrong, so it lives here where it is testable.
//
// DATES ARE IST. logistics.admin_customers_filtered takes `date` parameters
// and compares them against order timestamps converted to Asia/Kolkata. The
// browser is very often NOT in IST — a laptop on UTC asking for "today" at
// 02:00 IST would otherwise send yesterday's date and quietly show the wrong
// day's orders. Every date this module produces is computed in IST, never from
// the local clock.
// ============================================================================

export const IST = 'Asia/Kolkata'

/** The six shop products, by the names they carry on cadieux.in.
 *  Slugs are public.products.id and are what p_product matches. */
export const PRODUCTS = [
  { slug: 'high-protein', name: 'Protein Rich Bread' },
  { slug: 'multigrain', name: 'Multigrain Protein Bread' },
  { slug: 'burger-bun', name: 'Protein Burger Bun' },
  { slug: 'pizza-base', name: 'Protein Pizza Base' },
  { slug: 'multigrain-bun', name: 'Multigrain Protein Burger Bun' },
  { slug: 'multigrain-pizza-base', name: 'Multigrain Protein Pizza Base' },
]

/**
 * Customer type -> order-count window.
 *
 * Verified against prod on 2026-12-01, counting NON-CANCELLED orders exactly
 * as the function does: 1,434 customers = 574 never + 659 new + 201 repeat,
 * and 12 of the repeats have 5+. Those four numbers are the brief's, so the
 * windows below are the ones that reproduce them.
 */
export const CUSTOMER_TYPES = [
  { id: 'all', label: 'All', min: 0, max: null },
  { id: 'never', label: 'Never ordered', min: 0, max: 0 },
  { id: 'new', label: 'New (1)', min: 1, max: 1 },
  { id: 'repeat', label: 'Repeat (2+)', min: 2, max: null },
  { id: 'loyal', label: 'Loyal (5+)', min: 5, max: null },
]

export const LAST_ORDER_PRESETS = [
  { id: 'any', label: 'Any' },
  { id: 'today', label: 'Today' },
  { id: '7d', label: '7 days' },
  { id: '30d', label: '30 days' },
  { id: 'lapsed30', label: 'Lapsed 30+' },
  { id: 'lapsed60', label: 'Lapsed 60+' },
  { id: 'lapsed90', label: 'Lapsed 90+' },
  { id: 'custom', label: 'Custom range' },
]

export const FIRST_ORDER_PRESETS = [
  { id: 'any', label: 'Any' },
  { id: 'week', label: 'This week' },
  { id: 'month', label: 'This month' },
  { id: 'custom', label: 'Custom range' },
]

export const PAYMENTS = [
  { id: 'prepaid', label: 'Prepaid' },
  { id: 'cod', label: 'COD' },
]

export const SOURCES = [
  { id: 'web', label: 'Website' },
  { id: 'app', label: 'App' },
  { id: 'offline', label: 'Offline' },
]

export const FULFILLMENTS = [
  { id: 'delivery', label: 'Delivery' },
  { id: 'pickup', label: 'Pickup' },
]

/** Every sort the function accepts. Anything else is rejected here rather
 *  than sent, because the server answers a bad sort with SQLSTATE 22023 and
 *  the screen would show that as a scary error instead of a typo. */
export const SORTS = [
  { id: 'revenue', label: 'Revenue' },
  { id: 'orders', label: 'Orders' },
  { id: 'items', label: 'Items' },
  { id: 'last_order', label: 'Last order' },
  { id: 'first_order', label: 'First order' },
  { id: 'signed_up', label: 'Signed up' },
  { id: 'name', label: 'Name' },
]
export const SORT_IDS = SORTS.map((s) => s.id)

export const MAX_PAGE_SIZE = 200
export const PAGE_SIZE = 200

export const EMPTY_FILTERS = Object.freeze({
  search: '',
  type: 'all',
  lastOrder: 'any',
  lastOrderFrom: '',
  lastOrderTo: '',
  firstOrder: 'any',
  firstOrderFrom: '',
  firstOrderTo: '',
  product: '',
  payment: '',
  source: '',
  fulfillment: '',
  city: '',
  minRevenue: '',
  maxRevenue: '',
  marketingOptIn: '',
  sort: 'revenue',
  desc: true,
})

// ---------------------------------------------------------------- IST dates

/** Today in IST as YYYY-MM-DD, regardless of where the browser thinks it is. */
export function istToday(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now)
}

/** Shift a YYYY-MM-DD by whole days. Done on the calendar parts through
 *  Date.UTC so no local offset or DST can move the result by a day. */
export function addDays(isoDate, days) {
  const [y, m, d] = String(isoDate).split('-').map(Number)
  const t = Date.UTC(y, m - 1, d) + days * 86400000
  const dt = new Date(t)
  const pad = (n) => String(n).padStart(2, '0')
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`
}

/** Day of week for a YYYY-MM-DD, 0=Sunday, computed in UTC on the parts. */
export function dayOfWeek(isoDate) {
  const [y, m, d] = String(isoDate).split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d)).getUTCDay()
}

/** Monday of the IST week containing `isoDate`. The business week here starts
 *  Monday; Sunday belongs to the week that just ended, not the one starting. */
export function startOfWeek(isoDate) {
  const dow = dayOfWeek(isoDate)
  const backToMonday = dow === 0 ? 6 : dow - 1
  return addDays(isoDate, -backToMonday)
}

/** First day of the IST month containing `isoDate`. */
export function startOfMonth(isoDate) {
  const [y, m] = String(isoDate).split('-')
  return `${y}-${m}-01`
}

/**
 * A last-order preset -> [from, to] as IST dates, either side nullable.
 *
 * "7 days" is the last 7 CALENDAR days INCLUDING today, so from = today-6.
 * "Lapsed 30+" is the opposite shape: no lower bound, and an upper bound of
 * today-30, i.e. nothing newer than 30 days ago. Getting these two confused
 * is the easiest way to show an active customer as lapsed.
 */
export function lastOrderRange(preset, today = istToday(), custom = {}) {
  switch (preset) {
    case 'today':
      return { from: today, to: today }
    case '7d':
      return { from: addDays(today, -6), to: today }
    case '30d':
      return { from: addDays(today, -29), to: today }
    case 'lapsed30':
      return { from: null, to: addDays(today, -30) }
    case 'lapsed60':
      return { from: null, to: addDays(today, -60) }
    case 'lapsed90':
      return { from: null, to: addDays(today, -90) }
    case 'custom':
      return { from: custom.from || null, to: custom.to || null }
    case 'any':
    default:
      return { from: null, to: null }
  }
}

/** A first-order preset -> [from, to] as IST dates. */
export function firstOrderRange(preset, today = istToday(), custom = {}) {
  switch (preset) {
    case 'week':
      return { from: startOfWeek(today), to: today }
    case 'month':
      return { from: startOfMonth(today), to: today }
    case 'custom':
      return { from: custom.from || null, to: custom.to || null }
    case 'any':
    default:
      return { from: null, to: null }
  }
}

// ------------------------------------------------------- rupees <-> paise

/** "1,250" or "1250" rupees -> 125000 paise. Blank -> null, so an empty box
 *  means "no bound" rather than a bound of zero, which would exclude
 *  everyone who has not ordered. */
export function rupeesToPaise(value) {
  if (value === null || value === undefined) return null
  const cleaned = String(value).replace(/[,\s₹]/g, '')
  if (cleaned === '') return null
  const n = Number(cleaned)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.round(n * 100)
}

// ------------------------------------------------------------ the mapping

/**
 * Filter state -> the exact argument object the RPC receives.
 *
 * Every absent filter must be NULL, not '' and not 0. The function treats
 * NULL as "no constraint"; an empty string would match nothing and a zero
 * would be a real lower bound.
 */
export function toRpcParams(filters = {}, { page = 0, pageSize = PAGE_SIZE, today = istToday() } = {}) {
  const f = { ...EMPTY_FILTERS, ...filters }

  if (!SORT_IDS.includes(f.sort)) {
    throw new Error(`Unknown sort "${f.sort}"`)
  }

  const type = CUSTOMER_TYPES.find((t) => t.id === f.type)
  if (!type) throw new Error(`Unknown customer type "${f.type}"`)

  const last = lastOrderRange(f.lastOrder, today, { from: f.lastOrderFrom, to: f.lastOrderTo })
  const first = firstOrderRange(f.firstOrder, today, { from: f.firstOrderFrom, to: f.firstOrderTo })

  const size = Math.min(Math.max(Number(pageSize) || PAGE_SIZE, 1), MAX_PAGE_SIZE)
  const pageIndex = Math.max(Number(page) || 0, 0)
  const search = String(f.search ?? '').trim()
  const city = String(f.city ?? '').trim()

  return {
    p_search: search === '' ? null : search,
    p_limit: size,
    p_offset: pageIndex * size,
    p_sort: f.sort,
    p_desc: Boolean(f.desc),
    p_min_orders: type.min,
    p_max_orders: type.max,
    p_last_order_from: last.from,
    p_last_order_to: last.to,
    p_first_order_from: first.from,
    p_first_order_to: first.to,
    p_min_revenue_paise: rupeesToPaise(f.minRevenue),
    p_max_revenue_paise: rupeesToPaise(f.maxRevenue),
    p_product: f.product || null,
    p_payment: f.payment || null,
    p_source: f.source || null,
    p_fulfillment: f.fulfillment || null,
    // ilike pattern. The server does the wrapping in %…% itself for a bare
    // string; sending a pattern here would let a stray % widen the match, so
    // the value is passed through trimmed and nothing else.
    p_city: city === '' ? null : city,
    p_marketing_opt_in:
      f.marketingOptIn === '' || f.marketingOptIn === null || f.marketingOptIn === undefined
        ? null
        : f.marketingOptIn === true || f.marketingOptIn === 'yes',
  }
}

// --------------------------------------------------------------- URL state

const URL_KEYS = {
  search: 'q',
  type: 'type',
  lastOrder: 'last',
  lastOrderFrom: 'lastFrom',
  lastOrderTo: 'lastTo',
  firstOrder: 'first',
  firstOrderFrom: 'firstFrom',
  firstOrderTo: 'firstTo',
  product: 'product',
  payment: 'pay',
  source: 'src',
  fulfillment: 'ful',
  city: 'city',
  minRevenue: 'minRev',
  maxRevenue: 'maxRev',
  marketingOptIn: 'optin',
  sort: 'sort',
  desc: 'desc',
}

/** Filters -> URLSearchParams, omitting anything still at its default so the
 *  address bar stays readable and a shared link carries only real choices. */
export function filtersToSearchParams(filters = {}, page = 0) {
  const f = { ...EMPTY_FILTERS, ...filters }
  const out = new URLSearchParams()
  for (const [key, param] of Object.entries(URL_KEYS)) {
    const value = f[key]
    const fallback = EMPTY_FILTERS[key]
    if (value === fallback || value === '' || value === null || value === undefined) continue
    out.set(param, key === 'desc' ? (value ? '1' : '0') : String(value))
  }
  if (page > 0) out.set('page', String(page + 1))
  return out
}

/** URLSearchParams (or a query string) -> filters, with unknown values
 *  dropped rather than forwarded. A hand-edited URL must not be able to send
 *  an invalid sort or type to the database. */
export function searchParamsToFilters(input) {
  const sp = input instanceof URLSearchParams ? input : new URLSearchParams(input || '')
  const out = { ...EMPTY_FILTERS }
  for (const [key, param] of Object.entries(URL_KEYS)) {
    if (!sp.has(param)) continue
    const raw = sp.get(param)
    if (key === 'desc') out.desc = raw !== '0'
    else out[key] = raw
  }
  if (!SORT_IDS.includes(out.sort)) out.sort = EMPTY_FILTERS.sort
  if (!CUSTOMER_TYPES.some((t) => t.id === out.type)) out.type = EMPTY_FILTERS.type
  if (!LAST_ORDER_PRESETS.some((p) => p.id === out.lastOrder)) out.lastOrder = EMPTY_FILTERS.lastOrder
  if (!FIRST_ORDER_PRESETS.some((p) => p.id === out.firstOrder)) out.firstOrder = EMPTY_FILTERS.firstOrder
  if (out.product && !PRODUCTS.some((p) => p.slug === out.product)) out.product = ''
  if (out.payment && !PAYMENTS.some((p) => p.id === out.payment)) out.payment = ''
  if (out.source && !SOURCES.some((s) => s.id === out.source)) out.source = ''
  if (out.fulfillment && !FULFILLMENTS.some((x) => x.id === out.fulfillment)) out.fulfillment = ''
  if (out.marketingOptIn && !['yes', 'no'].includes(out.marketingOptIn)) out.marketingOptIn = ''
  const page = Math.max((Number(sp.get('page')) || 1) - 1, 0)
  return { filters: out, page }
}

/** The chips to draw above the table: one per filter that is actually doing
 *  something, each able to clear just itself. */
export function activeChips(filters = {}) {
  const f = { ...EMPTY_FILTERS, ...filters }
  const chips = []
  const push = (key, label, value) => chips.push({ key, label, value })

  if (f.search.trim()) push('search', 'Search', f.search.trim())
  if (f.type !== 'all') push('type', 'Type', CUSTOMER_TYPES.find((t) => t.id === f.type)?.label ?? f.type)
  if (f.lastOrder !== 'any') {
    const label = LAST_ORDER_PRESETS.find((p) => p.id === f.lastOrder)?.label ?? f.lastOrder
    push('lastOrder', 'Last order', f.lastOrder === 'custom' ? `${f.lastOrderFrom || '…'} → ${f.lastOrderTo || '…'}` : label)
  }
  if (f.firstOrder !== 'any') {
    const label = FIRST_ORDER_PRESETS.find((p) => p.id === f.firstOrder)?.label ?? f.firstOrder
    push('firstOrder', 'First order', f.firstOrder === 'custom' ? `${f.firstOrderFrom || '…'} → ${f.firstOrderTo || '…'}` : label)
  }
  if (f.product) push('product', 'Product', PRODUCTS.find((p) => p.slug === f.product)?.name ?? f.product)
  if (f.payment) push('payment', 'Payment', PAYMENTS.find((p) => p.id === f.payment)?.label ?? f.payment)
  if (f.source) push('source', 'Source', SOURCES.find((s) => s.id === f.source)?.label ?? f.source)
  if (f.fulfillment) push('fulfillment', 'Fulfilment', FULFILLMENTS.find((x) => x.id === f.fulfillment)?.label ?? f.fulfillment)
  if (f.city.trim()) push('city', 'Area', f.city.trim())
  if (String(f.minRevenue).trim()) push('minRevenue', 'Min ₹', String(f.minRevenue).trim())
  if (String(f.maxRevenue).trim()) push('maxRevenue', 'Max ₹', String(f.maxRevenue).trim())
  if (f.marketingOptIn) push('marketingOptIn', 'Marketing', f.marketingOptIn === 'yes' ? 'Opted in' : 'Not opted in')
  return chips
}

/** Clear one filter back to its default, keeping the custom-range companions
 *  in step so a cleared preset cannot leave orphan dates behind. */
export function clearFilter(filters, key) {
  const next = { ...filters, [key]: EMPTY_FILTERS[key] }
  if (key === 'lastOrder') { next.lastOrderFrom = ''; next.lastOrderTo = '' }
  if (key === 'firstOrder') { next.firstOrderFrom = ''; next.firstOrderTo = '' }
  return next
}

/** True when nothing is filtering, so the UI can hide "Clear all". Sort and
 *  direction are not filters and do not count. */
export function hasActiveFilters(filters = {}) {
  return activeChips(filters).length > 0
}
