// ============================================================================
// WEBSITE-CUSTOMER ACCESS RULES — pure, dependency-free, unit-testable.
// ----------------------------------------------------------------------------
// This module imports NOTHING on purpose. src/lib/supabase.js reads
// `import.meta.env`, which only exists under Vite, so anything that imports it
// cannot be exercised by `node --test`. Keeping the rules here means the one
// thing worth pinning — that a non-admin is REFUSED rather than shown an empty
// table — is testable without a browser, a database or a test framework.
//
// The server is the real gate: logistics.admin_customers() raises SQLSTATE
// 42501 unless logistics.is_admin(). Everything here is the client agreeing
// with that gate, never a substitute for it.
// ============================================================================

/** Postgres insufficient_privilege. What our admin-only functions RAISE. */
export const ADMIN_ONLY_SQLSTATE = '42501'

/** Postgres invalid_parameter_value. Bad sort key, or a too-short phone. */
export const BAD_PARAM_SQLSTATE = '22023'

export const CUSTOMER_SORTS = ['revenue', 'orders', 'items', 'last_order', 'name']

/** A customer counts as "repeat" at 2+ NON-CANCELLED orders.
 *  Cancellations are excluded from the order count, exactly as they are from
 *  items, revenue and the first/last order dates — all five figures have to
 *  agree, or someone whose second order was cancelled reads as a repeat
 *  customer who spent nothing. On prod 2026-11-29 this is 186 repeat
 *  customers out of 849 who have ordered; counting cancellations would say
 *  234 of 900, which is the looser pair. */
export const REPEAT_MIN_ORDERS = 2

/** Server caps p_limit at 200; mirror it so the UI cannot ask for more and
 *  then quietly render a truncated page as if it were complete. */
export const MAX_PAGE_SIZE = 200
export const DEFAULT_PAGE_SIZE = 50

/**
 * Only admins may BROWSE the website customer list.
 * Sales and partner are not merely unprivileged here — showing them an empty
 * list would be a worse bug than refusing them, because it reads as
 * "there are no customers".
 */
export function canBrowseCustomerList(role) {
  return role === 'admin'
}

/**
 * Admin and sales may resolve a KNOWN phone number to a customer, so a sale
 * attaches to the right person. That is a lookup, not a list: the server
 * demands >= 10 digits and matches the last 10 exactly.
 */
export function canLookupCustomerByPhone(role) {
  return role === 'admin' || role === 'sales'
}

/**
 * True when the error means the SESSION is gone rather than the data being
 * empty: a raised 42501 from an admin-only function, or the 401/PGRST301 a
 * dead JWT produces at the transport.
 *
 * Kept here, with no imports, so it can be unit tested. The distinction is the
 * whole point of the rule: "signed out" and "no customers" look identical on
 * screen and cost very differently, and an empty table is the failure mode
 * that hides for weeks.
 */
export function isSignedOut(error) {
  if (!error) return false
  if (isAdminRefusal(error)) return true
  const status = Number(error.status ?? error.statusCode ?? NaN)
  if (status === 401) return true
  if (error.code === '401' || error.code === 'PGRST301') return true
  return /jwt (expired|invalid)|not authenticated/i.test(error.message || '')
}

/** True when this error is the server refusing a non-admin. */
export function isAdminRefusal(error) {
  if (!error) return false
  if (error.code === ADMIN_ONLY_SQLSTATE) return true
  // PostgREST surfaces the SQLSTATE in `code`, but a raised message can also
  // arrive with the code on a nested field depending on transport.
  if (error.details?.code === ADMIN_ONLY_SQLSTATE) return true
  return false
}

/**
 * Translate a PostgREST error into something a screen can show, WITHOUT ever
 * collapsing a refusal into an empty result. Callers must throw what this
 * returns; returning `[]` on a 42501 is the regression the test guards.
 */
export function describeCustomerError(error) {
  if (isAdminRefusal(error)) {
    return {
      kind: 'forbidden',
      message: 'The website customer list is admin-only.',
    }
  }
  if (error?.code === BAD_PARAM_SQLSTATE) {
    return { kind: 'bad_request', message: error.message || 'Invalid request.' }
  }
  return {
    kind: 'error',
    message: error?.message || 'Could not load customers.',
  }
}

/** Clamp and validate list params before they reach the RPC. */
export function normalizeListParams(input = {}) {
  const {
    search = '',
    page = 0,
    pageSize = DEFAULT_PAGE_SIZE,
    sort = 'revenue',
    desc = true,
    repeatOnly = false,
  } = input

  if (!CUSTOMER_SORTS.includes(sort)) {
    throw new Error(`Unknown sort "${sort}"`)
  }

  const size = Math.min(Math.max(Number(pageSize) || DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE)
  const pageIndex = Math.max(Number(page) || 0, 0)
  const trimmed = String(search ?? '').trim()

  return {
    p_search: trimmed === '' ? null : trimmed,
    p_limit: size,
    p_offset: pageIndex * size,
    p_sort: sort,
    p_desc: Boolean(desc),
    p_min_orders: repeatOnly ? REPEAT_MIN_ORDERS : 0,
  }
}

/**
 * Paise -> "₹1,234" for display. Money crosses the wire as paise only.
 *
 * A MISSING value renders as '—'; a real zero renders as '₹0'. The distinction
 * matters: a customer with no orders genuinely has ₹0 of revenue, whereas a
 * null is an absent figure and must not be drawn as if we measured it and got
 * nothing. Note Number(null) === 0 and Number('') === 0, both finite, so the
 * emptiness check has to come BEFORE the numeric one.
 */
export function formatPaise(paise) {
  if (paise === null || paise === undefined || paise === '') return '—'
  const n = Number(paise)
  if (!Number.isFinite(n)) return '—'
  return `₹${Math.round(n / 100).toLocaleString('en-IN')}`
}
