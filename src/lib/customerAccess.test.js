// ============================================================================
// Run with:  npm test     (node --test, no test framework installed)
// ----------------------------------------------------------------------------
// These tests exist for ONE regression above all others: a non-admin must be
// REFUSED from the website customer list, and must never be handed an empty
// list instead. An empty table reads as "this business has no customers" and
// would hide a permissions hole indefinitely.
//
// Deliberately imports only ./customerAccess.js, which imports nothing.
// Pulling in ./supabase.js would drag in `import.meta.env` (Vite-only) and
// these tests could not run under plain node.
//
// The server is the real gate — logistics.admin_customers() RAISES SQLSTATE
// 42501 unless logistics.is_admin(). That was verified against a local
// Postgres 17 replica of prod's policies: role 'sales' and role 'partner'
// both error, they do not receive an empty set. What is pinned here is that
// the client agrees with that gate and propagates the refusal.
// ============================================================================

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  ADMIN_ONLY_SQLSTATE,
  isSignedOut,
  REPEAT_MIN_ORDERS,
  MAX_PAGE_SIZE,
  canBrowseCustomerList,
  canLookupCustomerByPhone,
  isAdminRefusal,
  describeCustomerError,
  normalizeListParams,
  formatPaise,
} from './customerAccess.js'

// --------------------------------------------------------------- the main pin
test('only an admin may browse the website customer list', () => {
  assert.equal(canBrowseCustomerList('admin'), true)
  assert.equal(canBrowseCustomerList('sales'), false)
  assert.equal(canBrowseCustomerList('partner'), false)
  assert.equal(canBrowseCustomerList(null), false)
  assert.equal(canBrowseCustomerList(undefined), false)
  assert.equal(canBrowseCustomerList(''), false)
  // No clever truthiness: an unknown future role is denied, not allowed.
  assert.equal(canBrowseCustomerList('superadmin'), false)
  assert.equal(canBrowseCustomerList('Admin'), false)
})

test('a 42501 from the server is recognised as a refusal', () => {
  assert.equal(isAdminRefusal({ code: ADMIN_ONLY_SQLSTATE }), true)
  assert.equal(isAdminRefusal({ details: { code: ADMIN_ONLY_SQLSTATE } }), true)
  assert.equal(isAdminRefusal({ code: '22023' }), false)
  assert.equal(isAdminRefusal(null), false)
  assert.equal(isAdminRefusal(undefined), false)
})

test('a refusal is surfaced as forbidden, never as an empty result', () => {
  const described = describeCustomerError({
    code: ADMIN_ONLY_SQLSTATE,
    message: 'admin only: the website customer list is not readable by this role',
  })
  assert.equal(described.kind, 'forbidden')
  // The contract the UI depends on: `kind` says forbidden, so the screen
  // renders "admin-only" rather than an empty table. If this ever returns
  // something falsy or 'error', the list silently looks empty to a
  // non-admin — which is the bug this file is here to prevent.
  assert.notEqual(described.kind, 'error')
  assert.ok(described.message.length > 0)
})

test('an ordinary failure is NOT reported as forbidden', () => {
  // A dropped connection must not be mistaken for a permissions problem,
  // or a transient outage gets debugged as an RLS bug.
  assert.equal(describeCustomerError({ message: 'network down' }).kind, 'error')
  assert.equal(describeCustomerError({ code: '22023', message: 'bad sort' }).kind, 'bad_request')
})

// ------------------------------------------------------------- phone lookup
test('sales may resolve a known phone number but still cannot browse', () => {
  assert.equal(canLookupCustomerByPhone('sales'), true)
  assert.equal(canLookupCustomerByPhone('admin'), true)
  // The pair that encodes the actual requirement.
  assert.equal(canLookupCustomerByPhone('sales') && canBrowseCustomerList('sales'), false)
  // Partners never resolve website customers.
  assert.equal(canLookupCustomerByPhone('partner'), false)
  assert.equal(canLookupCustomerByPhone(null), false)
})

// --------------------------------------------------------------- pagination
test('list params are clamped so a truncated page cannot look complete', () => {
  const p = normalizeListParams({ page: 2, pageSize: 50 })
  assert.equal(p.p_limit, 50)
  assert.equal(p.p_offset, 100)

  // PostgREST truncates at 1000 rows with no error, so the UI must never ask
  // for an unbounded page and assume it got everything.
  assert.equal(normalizeListParams({ pageSize: 99999 }).p_limit, MAX_PAGE_SIZE)
  assert.equal(normalizeListParams({ pageSize: 0 }).p_limit > 0, true)
  assert.equal(normalizeListParams({ page: -5 }).p_offset, 0)
})

test('blank search becomes null, not an empty string', () => {
  // '' would be sent as a LIKE '%%' filter; null means "no filter".
  assert.equal(normalizeListParams({ search: '   ' }).p_search, null)
  assert.equal(normalizeListParams({}).p_search, null)
  assert.equal(normalizeListParams({ search: ' 9000 ' }).p_search, '9000')
})

test('repeat-only maps to the 2+ NON-CANCELLED order threshold', () => {
  assert.equal(normalizeListParams({ repeatOnly: true }).p_min_orders, REPEAT_MIN_ORDERS)
  assert.equal(normalizeListParams({ repeatOnly: true }).p_min_orders, 2)
  assert.equal(normalizeListParams({ repeatOnly: false }).p_min_orders, 0)
  // The threshold is applied server-side to an order count that EXCLUDES
  // cancellations, so it agrees with the revenue and item columns. On prod
  // 2026-11-29 that is 186 repeat customers of 849 who have ordered; counting
  // cancellations would claim 234 of 900. If this threshold is ever compared
  // against a count that includes cancellations, the two populations diverge
  // and the list contradicts itself.
})

test('an unknown sort key is rejected here, not sent to the server', () => {
  assert.throws(() => normalizeListParams({ sort: 'profit' }), /Unknown sort/)
  assert.throws(() => normalizeListParams({ sort: '; drop table' }), /Unknown sort/)
  for (const s of ['revenue', 'orders', 'items', 'last_order', 'name']) {
    assert.equal(normalizeListParams({ sort: s }).p_sort, s)
  }
})

// -------------------------------------------------------------------- money
test('money is formatted from paise, never from rupees', () => {
  assert.equal(formatPaise(44000), '₹440')
  assert.equal(formatPaise(0), '₹0')
  assert.equal(formatPaise(null), '—')
  assert.equal(formatPaise(undefined), '—')
  // 1234567 paise = ₹12,346 — grouped Indian-style, and never NaN.
  assert.equal(formatPaise(1234567).startsWith('₹'), true)
  assert.ok(!formatPaise(1234567).includes('NaN'))
})

// ------------------------------------------------- signed out vs no data
// The rule these pin: a 401 or a 42501 from admin_customers_filtered or
// admin_recent_orders means the SESSION ended. Rendering an empty list for
// either would read as "this business has no customers" or "no orders today",
// which is the most expensive thing these screens could say.

test('a 42501 and a 401 both mean signed out, not empty', () => {
  assert.equal(isSignedOut({ code: ADMIN_ONLY_SQLSTATE }), true)
  assert.equal(isSignedOut({ status: 401 }), true)
  assert.equal(isSignedOut({ statusCode: 401 }), true)
  assert.equal(isSignedOut({ code: '401' }), true)
  assert.equal(isSignedOut({ code: 'PGRST301' }), true)
  assert.equal(isSignedOut({ message: 'JWT expired' }), true)
  assert.equal(isSignedOut({ message: 'jwt invalid' }), true)
})

test('an ordinary failure is NOT a signed-out state', () => {
  // A dropped connection must not send someone to the login screen, and a
  // missing function is a deploy problem, not a session problem.
  assert.equal(isSignedOut({ message: 'network down' }), false)
  assert.equal(isSignedOut({ code: 'PGRST202', message: 'Could not find the function' }), false)
  assert.equal(isSignedOut({ status: 500 }), false)
  assert.equal(isSignedOut(null), false)
  assert.equal(isSignedOut(undefined), false)
})
