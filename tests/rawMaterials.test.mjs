import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import {
  FIELD_LIMITS,
  MOVEMENT_REASON_VALUES,
  RAW_MATERIAL_UNITS,
  REORDER_LABEL,
  UNIT_CHECK_DEFINITION,
  enteredByFromProfile,
  formatQty,
  freeText,
  isRawMaterialUnit,
  isUnitLocked,
  optionalNonNegativeNumber,
  optionalText,
  reorderState,
  validateMovementQty,
} from '../src/lib/rawMaterials.js'

// ============================================================================
// Ported from cadieux-website tests/raw-materials.test.mjs (99a45f3). The
// assertions about API route handlers and the website's own files are dropped
// — there are no route handlers here — and replaced with the equivalents for
// this dashboard. The vocabulary assertions are carried over unchanged in
// substance, because their job is to stop the constants drifting from the live
// CHECK constraints on prod.
//
// This repo has no test runner wired into CI; `npm test` runs this directly.
// The gates for the branch remain `npm run lint` and `npm run build`.
// ============================================================================

const materials = readFileSync('src/pages/Materials.jsx', 'utf8')
const vendors = readFileSync('src/pages/Vendors.jsx', 'utf8')
const layout = readFileSync('src/components/Layout.jsx', 'utf8')
const router = readFileSync('src/router.jsx', 'utf8')
const api = readFileSync('src/lib/rawMaterialsApi.js', 'utf8')

// Comment-stripped copies, for the assertions that are about CODE. The prose
// in these files names the very things the assertions forbid — the module
// header explains why there is no updateMovement — so matching raw source
// would fail on its own documentation.
const stripComments = (src) =>
  src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
const apiCode = stripComments(api)

// ── vocabulary, asserted against the live constraints ───────────────────────

test('unit list matches raw_materials_unit_check, in order', () => {
  // Both halves are edited together or this fails, which is the whole point:
  // the list cannot drift away from the constraint it transcribes.
  const quoted = [...UNIT_CHECK_DEFINITION.matchAll(/'([^']+)'::text/g)].map((m) => m[1])
  assert.deepEqual(
    RAW_MATERIAL_UNITS,
    quoted,
    'RAW_MATERIAL_UNITS must match UNIT_CHECK_DEFINITION exactly, in order',
  )
})

test('isRawMaterialUnit refuses anything outside the CHECK', () => {
  for (const u of RAW_MATERIAL_UNITS) assert.equal(isRawMaterialUnit(u), true)
  for (const bad of ['KG', 'kgs', 'litre', '', ' kg', null, undefined, 1, {}]) {
    assert.equal(isRawMaterialUnit(bad), false, `${String(bad)} must be refused`)
  }
})

test('reorderState keeps undecided out of ok', () => {
  assert.equal(reorderState(true), 'below')
  assert.equal(reorderState(false), 'ok')
  // The two that matter. NULL means nobody set a level; reading it as `ok`
  // would report every un-configured material as healthy.
  assert.equal(reorderState(null), 'undecided')
  assert.equal(reorderState(undefined), 'undecided')
})

test('the three reorder states have three distinct labels', () => {
  const labels = Object.values(REORDER_LABEL)
  assert.equal(new Set(labels).size, 3, 'two states share a caption')
  assert.equal(REORDER_LABEL.below, 'REORDER')
  assert.equal(REORDER_LABEL.ok, 'OK')
  assert.equal(REORDER_LABEL.undecided, 'NO REORDER LEVEL')
  // "undecided" must never read as reassurance.
  assert.ok(!/ok/i.test(REORDER_LABEL.undecided), 'the undecided caption says ok')
})

test('blank reorder_level / lead_time_days normalise to null, not 0', () => {
  for (const blank of ['', null, undefined]) {
    assert.deepEqual(optionalNonNegativeNumber(blank), { ok: true, value: null })
  }
  // 0 typed on purpose is a real and different claim, and survives.
  assert.deepEqual(optionalNonNegativeNumber('0'), { ok: true, value: 0 })
  assert.deepEqual(optionalNonNegativeNumber('12.5'), { ok: true, value: 12.5 })
})

test('negative, unparseable and fractional-integer values are rejected', () => {
  assert.equal(optionalNonNegativeNumber('-1').ok, false)
  assert.equal(optionalNonNegativeNumber('abc').ok, false)
  assert.equal(optionalNonNegativeNumber('2.5', { integer: true }).ok, false)
  assert.equal(optionalNonNegativeNumber('2', { integer: true }).ok, true)
})

test('optionalText trims, blanks to null, and enforces the column ceiling', () => {
  assert.deepEqual(optionalText('  Flour  ', 60), { ok: true, value: 'Flour' })
  assert.deepEqual(optionalText('   ', 60), { ok: true, value: null })
  assert.deepEqual(optionalText('x'.repeat(61), 60), { ok: false, reason: 'too_long' })
  assert.deepEqual(optionalText('x'.repeat(60), 60), { ok: true, value: 'x'.repeat(60) })
})

test('freeText invents no ceiling for the uncapped columns', () => {
  // vendors.address / vendors.notes / raw_materials.notes carry no length
  // CHECK, so a limit here would reject input the database accepts.
  const long = 'y'.repeat(5000)
  assert.equal(freeText(long), long)
  assert.equal(freeText('  '), null)
})

test('formatQty keeps zero distinct from no value', () => {
  assert.equal(formatQty(0), '0')
  assert.equal(formatQty('0.000'), '0')
  assert.equal(formatQty(null), '—')
  assert.equal(formatQty(''), '—')
  assert.equal(formatQty(undefined), '—')
  // numeric arrives as a string often enough that this is not hypothetical
  assert.equal(formatQty('42.500'), '42.5')
})

// ── the unit lock fails closed ──────────────────────────────────────────────

test('an unanswered unit_locked is treated as locked, not as unlocked', () => {
  // The applied view does not carry the column at all, so this is the state
  // every real row is in today.
  assert.equal(isUnitLocked({}), true, 'absent must lock')
  assert.equal(isUnitLocked({ unit_locked: null }), true, 'null must lock')
  assert.equal(isUnitLocked({ unit_locked: undefined }), true, 'undefined must lock')
  assert.equal(isUnitLocked({ unit_locked: true }), true)
  // Only an explicit false unlocks it.
  assert.equal(isUnitLocked({ unit_locked: false }), false)
})

test('the locked unit is a DISABLED control, not just a sentence', () => {
  // Found by checking the rendered DOM: the reason text was showing while the
  // select stayed editable, because FormField had no `disabled` prop. The
  // point of the lock is that the operator meets it as a locked control
  // BEFORE typing a form, not as a Postgres refusal after saving.
  const unitField = materials.slice(
    materials.indexOf('label="Unit"'),
    materials.indexOf('label="Category"'),
  )
  assert.match(unitField, /disabled=\{unitLocked\}/, 'the unit select is not disabled')
  const formField = readFileSync('src/components/FormField.jsx', 'utf8')
  assert.match(formField, /disabled = false/, 'FormField has no disabled prop')
  assert.match(formField, /<select[\s\S]*?disabled=\{disabled\}/, 'select ignores disabled')
})

test('the form omits unit entirely when the material is locked', () => {
  assert.match(
    materials,
    /if \(!unitLocked\) values\.unit = form\.unit/,
    'a locked material must not send `unit` at all',
  )
})

// ── movement ledger rules, from the live constraints ────────────────────────

test('qty sign follows stock_movements_qty_sign', () => {
  // case when direction in ('in','out') then qty > 0 else qty <> 0 end
  assert.equal(validateMovementQty('in', '25').ok, true)
  assert.equal(validateMovementQty('out', '0.5').ok, true)
  assert.equal(validateMovementQty('in', '0').ok, false, 'in must be > 0')
  assert.equal(validateMovementQty('out', '-1').ok, false, 'out must be > 0')
  // adjust takes a SIGNED non-zero delta — that is what makes the view correct
  assert.deepEqual(validateMovementQty('adjust', '-2.5'), { ok: true, value: -2.5 })
  assert.equal(validateMovementQty('adjust', '0').ok, false, 'adjust cannot be zero')
  assert.equal(validateMovementQty('in', '').ok, false)
  assert.equal(validateMovementQty('in', 'abc').ok, false)
})

test('the reasons offered are a subset of the column CHECK', () => {
  const allowed = ['purchase', 'production', 'wastage', 'correction', 'opening']
  for (const r of MOVEMENT_REASON_VALUES) {
    assert.ok(allowed.includes(r), `${r} is not in stock_movements_reason_check`)
  }
  // 'production' is deliberately NOT offered by hand: it belongs to the
  // production-batch flow, and a typed one would claim a batch with no batch.
  assert.ok(
    !MOVEMENT_REASON_VALUES.includes('production'),
    'production must not be hand-enterable',
  )
})

test('the ledger is insert-only: no update or delete path exists', () => {
  // Three triggers on prod refuse UPDATE, DELETE and TRUNCATE even for
  // service_role, so offering either would offer an action that cannot work.
  assert.match(api, /from\('stock_movements'\)\s*\.insert\(/, 'no insert found')
  const movementWrites = apiCode.match(/from\('stock_movements'\)[\s\S]{0,80}/g) || []
  for (const w of movementWrites) {
    assert.ok(!/\.update\(|\.delete\(|\.upsert\(/.test(w), `mutating call: ${w}`)
  }
  assert.ok(
    !/updateMovement|deleteMovement/.test(apiCode),
    'no movement update/delete helper may exist',
  )
})

test('the actor is never invented', () => {
  // entered_by is `not null check (length(btrim(entered_by)) between 1 and 60)`
  assert.deepEqual(enteredByFromProfile({ full_name: ' Raja ' }), { ok: true, value: 'Raja' })
  assert.deepEqual(enteredByFromProfile({ email: 'a@b.c' }), { ok: true, value: 'a@b.c' })
  assert.equal(enteredByFromProfile({}).ok, false, 'a nameless session must be refused')
  assert.equal(enteredByFromProfile(null).ok, false)
  // 60 is the ceiling, so a longer name is truncated rather than rejected by PG
  const long = enteredByFromProfile({ full_name: 'z'.repeat(99) })
  assert.equal(long.value.length, FIELD_LIMITS.enteredBy)
})

// ── screen behaviour, asserted on the source ────────────────────────────────

test('nothing is ever deleted from either screen', () => {
  for (const [name, src] of [['Materials', materials], ['Vendors', vendors]]) {
    assert.ok(!/>\s*Delete\s*</.test(src), `${name} offers a Delete button`)
    assert.match(src, /Deactivate/, `${name} has no Deactivate path`)
  }
  // The FK from raw_materials and stock_movements is ON DELETE RESTRICT.
  assert.ok(!/\.delete\(/.test(apiCode), 'the data layer has a delete call')
})

test('a failed load never renders the empty-state copy', () => {
  // `rows` is [] after a failure exactly as it is on a genuinely empty table,
  // so the empty sentence would assert there are none when nobody knows.
  for (const [name, src] of [['Materials', materials], ['Vendors', vendors]]) {
    assert.match(
      src,
      /\) : error \? \(/,
      `${name} must branch on error BEFORE the empty state`,
    )
    const errorArm = src.slice(src.indexOf(') : error ? ('))
    const emptyAt = errorArm.indexOf('This list is empty')
    const nullAt = errorArm.indexOf('null')
    assert.ok(nullAt !== -1 && nullAt < emptyAt, `${name} renders empty copy on error`)
  }
})

test('an empty list names the session role, because RLS returns zero rows silently', () => {
  for (const [name, src] of [['Materials', materials], ['Vendors', vendors]]) {
    assert.match(src, /This list is empty/, `${name} does not say it is empty`)
    assert.match(src, /Signed in as/, `${name} does not show the role`)
    assert.match(src, /\{role \|\| 'unknown role'\}/, `${name} does not render the role`)
  }
})

test('quantity on hand is read from the view, never recomputed', () => {
  assert.match(api, /from\('raw_material_stock'\)\s*\.select\('\*'\)/)
  // No client-side summing of the ledger: the view owns the arithmetic.
  assert.ok(
    !/reduce\([^)]*qty/.test(materials),
    'Materials sums movements itself instead of reading the view',
  )
})

test('the word "stock" is never used as a label on these screens', () => {
  // In this dashboard "stock" already means consignment loaves
  // (src/pages/Stock.jsx, CentralStock.jsx). Raw material quantities are
  // "on hand". The DB identifiers raw_material_stock / stock_movements are
  // table names and are exempt.
  for (const [name, src] of [['Materials', materials], ['Vendors', vendors]]) {
    const stripped = src
      .replace(/raw_material_stock|stock_movements|Stock\.jsx|CentralStock\.jsx/g, '')
      .replace(/\/\/[^\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
    assert.ok(!/stock/i.test(stripped), `${name} uses the word stock in live code`)
  }
})

test('both screens are admin-only and reachable from the admin nav', () => {
  for (const path of ['materials', 'vendors']) {
    const re = new RegExp(
      `path: '${path}',\\s*\\n\\s*element: <ProtectedRoute requiredRole="admin">`,
    )
    assert.match(router, re, `/admin/${path} is not gated on requiredRole="admin"`)
  }
  const adminNav = layout.slice(
    layout.indexOf('const adminNavigation'),
    layout.indexOf('const salesNavigation'),
  )
  assert.match(adminNav, /name: 'Materials', href: '\/admin\/materials'/)
  assert.match(adminNav, /name: 'Vendors', href: '\/admin\/vendors'/)
  // Admin only: neither screen may appear for sales or partners.
  const otherNav = layout.slice(layout.indexOf('const salesNavigation'))
  assert.ok(
    !/\/admin\/materials|\/admin\/vendors/.test(otherNav),
    'Materials/Vendors leaked into a non-admin nav list',
  )
})
