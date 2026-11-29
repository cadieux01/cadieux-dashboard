import { supabase } from './supabase'
import {
  describeCustomerError,
  isAdminRefusal,
  normalizeListParams,
} from './customerAccess'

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
