import { supabase } from './supabase'
import {
  describeCustomerError,
  isAdminRefusal,
  isSignedOut,
  normalizeListParams,
} from './customerAccess'
import { isDemoMode } from './demoData'
import { demoFilteredCustomers, demoRecentOrders } from './demoWebsiteData'
import { toRpcParams } from './customerFilters'

// ============================================================================
// WEBSITE CUSTOMERS — public.customers / public.orders, read through
// admin-only SECURITY DEFINER functions in the logistics schema.
// ----------------------------------------------------------------------------
// Why RPCs and not .from('customers'):
//   public.customers and public.orders each carry a RESTRICTIVE "deny all
//   anon" policy with using(false) over {anon, authenticated}. RESTRICTIVE
//   policies AND with everything, so the anon key this dashboard runs on can
//   never read either table directly, and no permissive policy would change
//   that. Those policies are what keeps the customer list away from the anon
//   key, so we read through definer functions instead of weakening them.
//
// Requires SALE_ITEMS_AND_ADMIN_CUSTOMERS.sql to be applied. Until it is,
// every call here fails with "Could not find the function" — that is the
// migration being unapplied, not a bug in this file.
//
// The shared client pins db.schema = 'logistics', so .rpc('admin_customers')
// resolves to logistics.admin_customers. No schema prefix needed, and adding
// one would break it.
// ============================================================================

/**
 * One page of website customers, newest aggregates computed server-side.
 *
 * Paginated and sorted IN POSTGRES, not here. There are >1400 customers and
 * PostgREST truncates at 1000 rows with no error of any kind, so a
 * fetch-everything-then-sort approach would silently drop the tail and sort
 * only what survived.
 *
 * Throws on a non-admin caller. It must never return [] for a refusal — an
 * empty table reads as "no customers" and hides a permissions problem.
 */
export async function listWebsiteCustomers(options = {}) {
  const params = normalizeListParams(options)

  const { data, error } = await supabase.rpc('admin_customers', params)

  if (error) {
    const described = describeCustomerError(error)
    const err = new Error(described.message)
    err.kind = described.kind
    err.forbidden = isAdminRefusal(error)
    err.cause = error
    throw err
  }

  const rows = data || []
  // count(*) over () — identical on every row of the page, absent when the
  // page is empty.
  const total = rows.length > 0 ? Number(rows[0].total_count) : 0

  return {
    total,
    rows: rows.map((r) => ({
      id: r.customer_id,
      name: r.full_name,
      phone: r.phone,
      orders: Number(r.total_orders) || 0,
      cancelledOrders: Number(r.cancelled_orders) || 0,
      items: Number(r.total_items) || 0,
      revenuePaise: Number(r.total_revenue_paise) || 0,
      firstOrderAt: r.first_order_at,
      lastOrderAt: r.last_order_at,
      daysSinceLastOrder:
        r.days_since_last_order === null ? null : Number(r.days_since_last_order),
      isRepeat: (Number(r.total_orders) || 0) >= 2,
    })),
  }
}

/** Aggregates for a single customer. Admin-only, same refusal semantics. */
export async function getWebsiteCustomerTotals(customerId) {
  if (!customerId) throw new Error('customerId is required')

  const { data, error } = await supabase.rpc('admin_customer_totals', {
    p_customer_id: customerId,
  })

  if (error) {
    const described = describeCustomerError(error)
    const err = new Error(described.message)
    err.kind = described.kind
    err.forbidden = isAdminRefusal(error)
    err.cause = error
    throw err
  }

  const r = (data || [])[0]
  if (!r) return null
  return {
    id: r.customer_id,
    name: r.full_name,
    phone: r.phone,
    orders: Number(r.total_orders) || 0,
    cancelledOrders: Number(r.cancelled_orders) || 0,
    items: Number(r.total_items) || 0,
    revenuePaise: Number(r.total_revenue_paise) || 0,
    firstOrderAt: r.first_order_at,
    lastOrderAt: r.last_order_at,
    daysSinceLastOrder:
      r.days_since_last_order === null ? null : Number(r.days_since_last_order),
  }
}

/**
 * Resolve a KNOWN phone number to a website customer, so a registered order
 * attaches to the right person. Available to admin AND sales.
 *
 * This is deliberately not a search: the server requires at least 10 digits
 * and matches the last 10 exactly, so it cannot be walked to enumerate the
 * customer base. Returns id/name/phone only — no revenue, no history.
 */
export async function lookupCustomerByPhone(phone) {
  const digits = String(phone ?? '').replace(/[^0-9]/g, '')
  // Check here too so the common typo costs no round trip; the server still
  // enforces it, and the server is the gate that matters.
  if (digits.length < 10) {
    const err = new Error('Enter at least 10 digits of the phone number.')
    err.kind = 'bad_request'
    throw err
  }

  const { data, error } = await supabase.rpc('lookup_customer_by_phone', {
    p_phone: digits,
  })

  if (error) {
    const described = describeCustomerError(error)
    const err = new Error(described.message)
    err.kind = described.kind
    err.forbidden = isAdminRefusal(error)
    err.cause = error
    throw err
  }

  return (data || []).map((r) => ({
    id: r.customer_id,
    name: r.full_name,
    phone: r.phone,
  }))
}

// ============================================================================
// FILTERED LIST + LIVE ORDERS
// ----------------------------------------------------------------------------
// Both functions are admin-only and READ-ONLY. Nothing in this file writes,
// and nothing that calls it may offer to confirm, cancel or edit an order.
//
// A 401 or a 42501 from either one means the session is gone, not that there
// is no data. Both are raised to the caller as `signedOut` so a screen can say
// so; collapsing either into an empty list would read as "no customers" or
// "no orders today", which is the most expensive possible lie here.
// ============================================================================

function raise(error) {
  const described = describeCustomerError(error)
  const err = new Error(
    isSignedOut(error)
      ? 'Your session has ended. Sign in again to see this.'
      : described.message,
  )
  err.kind = isSignedOut(error) ? 'signed_out' : described.kind
  err.signedOut = isSignedOut(error)
  err.forbidden = isAdminRefusal(error)
  err.cause = error
  return err
}

function mapCustomerRow(r) {
  return {
    id: r.customer_id,
    name: r.full_name,
    phone: r.phone,
    city: r.city || '',
    signedUpAt: r.signed_up_at,
    marketingOptIn: Boolean(r.marketing_opt_in),
    orders: Number(r.total_orders) || 0,
    cancelledOrders: Number(r.cancelled_orders) || 0,
    items: Number(r.total_items) || 0,
    revenuePaise: Number(r.total_revenue_paise) || 0,
    prepaidOrders: Number(r.prepaid_orders) || 0,
    codOrders: Number(r.cod_orders) || 0,
    pickupOrders: Number(r.pickup_orders) || 0,
    products: Array.isArray(r.products) ? r.products : [],
    firstOrderAt: r.first_order_at,
    lastOrderAt: r.last_order_at,
    daysSinceLastOrder:
      r.days_since_last_order === null || r.days_since_last_order === undefined
        ? null
        : Number(r.days_since_last_order),
    isRepeat: (Number(r.total_orders) || 0) >= 2,
  }
}

/**
 * One page of the FILTERED customer list.
 *
 * `filters` is the UI's own shape; the mapping to RPC arguments lives in
 * customerFilters.toRpcParams and is unit tested, because a filter that maps
 * to the wrong parameter produces a plausible wrong list and no error.
 *
 * Pages are up to 200 (the server's own cap). total_count rides on every row,
 * so "Showing X–Y of N" is the server's count and never a count of what
 * happened to arrive — PostgREST truncates at 1000 rows without saying so.
 */
export async function listCustomersFiltered(filters = {}, { page = 0, pageSize = 200 } = {}) {
  const params = toRpcParams(filters, { page, pageSize })

  if (isDemoMode()) {
    const rows = demoFilteredCustomers(params)
    return {
      total: rows.length > 0 ? Number(rows[0].total_count) : 0,
      rows: rows.map(mapCustomerRow),
    }
  }

  const { data, error } = await supabase.rpc('admin_customers_filtered', params)
  if (error) throw raise(error)

  const rows = data || []
  return {
    total: rows.length > 0 ? Number(rows[0].total_count) : 0,
    rows: rows.map(mapCustomerRow),
  }
}

/**
 * Every matching customer, page after page, for "Load all" and the CSV.
 *
 * Loops on the server's own total instead of fetching until a short page
 * arrives: a filtered set of exactly 200 would otherwise look finished. Hard
 * stop at 10,000 rows so a mistake cannot spin forever against prod.
 */
export async function listAllCustomersFiltered(filters = {}, { onProgress } = {}) {
  const PAGE = 200
  const HARD_CAP = 10000
  const first = await listCustomersFiltered(filters, { page: 0, pageSize: PAGE })
  const rows = [...first.rows]
  const total = Math.min(first.total, HARD_CAP)
  onProgress?.(rows.length, total)

  for (let page = 1; rows.length < total; page++) {
    const next = await listCustomersFiltered(filters, { page, pageSize: PAGE })
    if (next.rows.length === 0) break
    rows.push(...next.rows)
    onProgress?.(rows.length, total)
  }
  return { total: first.total, rows }
}

function mapOrderRow(r) {
  return {
    id: r.order_id,
    orderNumber: r.order_number,
    createdAt: r.created_at,
    status: r.status,
    customerId: r.customer_id,
    customerName: r.customer_name,
    phone: r.phone,
    city: r.city || '',
    items: Array.isArray(r.items) ? r.items : [],
    itemCount: Number(r.item_count) || 0,
    totalPaise: Number(r.total_paise) || 0,
    paymentMode: r.payment_mode || 'other',
    fulfillmentType: r.fulfillment_type || 'delivery',
    deliveryDate: r.delivery_date,
    deliverySlot: r.delivery_slot,
    deliveryAddress: r.delivery_address,
    source: r.source || 'unknown',
    isPreorder: Boolean(r.is_preorder),
    customerOrderNo: Number(r.customer_order_no) || 0,
    isCancelled: String(r.status || '').toLowerCase() === 'cancelled',
  }
}

/**
 * Recent orders, newest first. READ-ONLY.
 *
 * `since` is how the page polls: pass the newest createdAt already on screen
 * and only genuinely newer orders come back, so nothing already shown can be
 * re-announced as new.
 */
export async function listRecentOrders({ since = null, limit = 50 } = {}) {
  const params = { p_since: since, p_limit: Math.min(Math.max(Number(limit) || 50, 1), 100) }

  if (isDemoMode()) {
    return demoRecentOrders(params).map(mapOrderRow)
  }

  const { data, error } = await supabase.rpc('admin_recent_orders', params)
  if (error) throw raise(error)
  return (data || []).map(mapOrderRow)
}
