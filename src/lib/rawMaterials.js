// ============================================================================
// rawMaterials.js — data layer for /admin/materials and /admin/vendors.
//
// Ported from the website repo (cadieux-website, feat/admin-raw-materials
// 99a45f3; UNIT_CHECK_DEFINITION from feat/raw-materials-vendors-admin
// 9586a12). The vocabulary below is carried over verbatim in substance because
// each constant is a transcription of a live CHECK constraint on prod, not a
// product decision made here.
//
// WHAT CHANGED IN THE PORT: the website talked to /api/admin/* route handlers
// through adminFetch and a service-role key. This dashboard has no API layer —
// `supabase` is pinned to the `logistics` schema and runs as `authenticated`,
// so every call here is a direct .from(). The DB stays the enforcement point
// either way; these helpers only decide what the form OFFERS and surface the
// database's refusal verbatim when it says no.
//
// NO IMPORTS IN THIS FILE, DELIBERATELY. The source file carries the same
// rule for the same reason: the screens are client components and the tests
// load this module directly, so a single import of the supabase client here
// would drag the SDK (and `import.meta.env`) into a plain `node --test` run
// and the vocabulary would stop being assertable. The queries live in
// rawMaterialsApi.js.
//
// THE WORD "STOCK" IS NOT USED IN ANY LABEL. In this dashboard "stock" already
// means consignment loaves (src/pages/Stock.jsx, CentralStock.jsx). Raw
// material quantities are "on hand" throughout.
// ============================================================================

// ── units ───────────────────────────────────────────────────────────────────
// These six values are a transcription of a live CHECK on prod
// (uejagupcwevadfhfuadv), read 2026-11-02:
//
//   constraint: raw_materials_unit_check
//   definition: CHECK ((unit = ANY (ARRAY['kg'::text, 'g'::text, 'l'::text,
//               'ml'::text, 'pcs'::text, 'packet'::text])))
//
// production_batch_materials carries the identical constraint, so the two
// tables can never disagree about what a unit is.
//
// WHY A CONSTANT AND NOT A LIVE READ: reading the constraint would need
// pg_constraint, which PostgREST does not expose, so it would require a new
// SQL function deployed to prod — a schema change, out of scope for a screen.
// An insert carrying anything else is rejected by the constraint above and the
// refusal is shown verbatim. The constant only decides the dropdown.
export const RAW_MATERIAL_UNITS = ['kg', 'g', 'l', 'ml', 'pcs', 'packet']

// Kept beside the list so the pair can be asserted in lockstep by
// tests/rawMaterials.test.mjs: editing one without the other fails the test,
// which is what stops this list drifting from prod.
export const UNIT_CHECK_DEFINITION =
  "CHECK ((unit = ANY (ARRAY['kg'::text, 'g'::text, 'l'::text, 'ml'::text, 'pcs'::text, 'packet'::text])))"

export function isRawMaterialUnit(v) {
  return typeof v === 'string' && RAW_MATERIAL_UNITS.includes(v)
}

// Length ceilings, each mirroring a `length(btrim(col)) <= N` CHECK on prod,
// so the form can stop a value the database would reject.
export const FIELD_LIMITS = {
  code: 40, // raw_materials_code_check
  name: 160, // raw_materials_name_check / vendors_name_check
  category: 60, // raw_materials_category_check
  contactPerson: 120, // vendors_contact_person_check
  phone: 20, // vendors_phone_check
  whatsapp: 20, // vendors_whatsapp_check
  enteredBy: 60, // stock_movements_entered_by check
}

// ── input normalisation ─────────────────────────────────────────────────────

// Trim an optional text field and enforce the column's own ceiling. Empty
// string becomes null, so the database records "not provided" rather than
// "provided as nothing" — and `phone is null` stays a usable query.
//
// Returns { ok: true, value } or { ok: false, reason: 'too_long' }. A
// discriminated result rather than a bare string so "the operator cleared
// this" stays distinct from "this is too long for the column" — two outcomes
// that need different responses and that `string | null` would merge.
export function optionalText(v, max) {
  if (typeof v !== 'string') return { ok: true, value: null }
  const t = v.trim()
  if (t === '') return { ok: true, value: null }
  if (t.length > max) return { ok: false, reason: 'too_long' }
  return { ok: true, value: t }
}

// For the columns that carry NO length CHECK: vendors.address, vendors.notes,
// raw_materials.notes, stock_movements.note. Inventing a ceiling here would
// reject input the database accepts — a limit nobody could discover from any
// error message.
export function freeText(v) {
  if (typeof v !== 'string') return null
  const t = v.trim()
  return t === '' ? null : t
}

// reorder_level (numeric, CHECK >= 0) and lead_time_days (integer, CHECK >= 0)
// are both nullable, and BLANK MUST MEAN NULL — never 0.
//
// Writing 0 for an empty box would assert "reorder when it hits zero", a
// decision nobody made, and would move the material out of the undecided state
// the board deliberately shows separately.
export function optionalNonNegativeNumber(v, opts = {}) {
  if (v === undefined || v === null || v === '') return { ok: true, value: null }
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n) || n < 0) return { ok: false }
  if (opts.integer && !Number.isInteger(n)) return { ok: false }
  return { ok: true, value: n }
}

// The code column's CHECK is
//   length(btrim(code)) between 1 and 40 and code = btrim(code)
// The second half means the stored value may not carry outer whitespace, so we
// strip that much. Case especially is stored exactly as typed: codes are read
// off supplier paperwork and "MLK-01" is not "mlk-01" to the person holding
// the invoice.
export function normalizeMaterialCode(v) {
  return typeof v === 'string' ? v.trim() : ''
}

// ── shared copy, one owner each ─────────────────────────────────────────────

// Why the unit field locks. production_batch_materials has a COMPOSITE foreign
// key (material_id, unit) → raw_materials(id, unit) ON UPDATE RESTRICT, so
// once a batch has consumed a material Postgres refuses to change its unit.
// We do not re-implement that refusal; we make the operator meet it as a
// disabled field with a sentence instead of as an error after typing a form.
export const UNIT_LOCKED_REASON =
  'Unit cannot change once a production batch has consumed this material — the batch records would be orphaned. Create a separate material if you need a different unit.'

export const DEACTIVATE_NOTE =
  'Deactivating hides this from new entry but keeps every past record intact. Nothing here is ever deleted.'

// Shown on the movement form. The append-only rule is enforced by three
// triggers on prod (stock_movements_no_update / _no_delete / _no_truncate),
// which refuse even service_role, so this is a description of the database's
// behaviour and not a convention this screen invented.
export const MOVEMENT_APPEND_ONLY_NOTE =
  'Movements cannot be edited or deleted — the ledger is append-only. To fix a wrong entry, record a Correction with a signed quantity, so the mistake and its repair are both on the record.'

// ── reorder state ───────────────────────────────────────────────────────────

// Translate the view's `needs_reorder` into the three states the UI renders.
//
// THREE, not two. raw_material_stock.needs_reorder is genuinely three-valued:
//
//   case when m.reorder_level is null then null
//        else <summed qty> <= m.reorder_level end
//
// so NULL means "nobody has decided a reorder level for this material yet",
// which is a different fact from "there is enough". Collapsing NULL into ok
// would quietly report every un-configured material as healthy — the failure
// these screens exist to avoid.
//
// `undefined` maps to undecided too, deliberately: a payload that omits the
// key is indistinguishable here from one that sent null, and the safe
// direction is the one that cannot read as reassurance.
//
// The comparison itself is NOT repeated here. Quantity on hand is computed
// once, in the view, from stock_movements; this only reads the answer.
export function reorderState(needsReorder) {
  if (needsReorder === null || needsReorder === undefined) return 'undecided'
  return needsReorder ? 'below' : 'ok'
}

// The three badge captions, as specified for this dashboard. `below` is at or
// below the level because the view compares with `<=`, so hitting the
// threshold exactly already counts.
export const REORDER_LABEL = {
  below: 'REORDER',
  ok: 'OK',
  undecided: 'NO REORDER LEVEL',
}

// ── the unit lock, read from a column that may not exist ────────────────────
//
// FAILS CLOSED, and this matters more here than it did on the website.
// `unit_locked` is NOT in the view as applied to prod (ledger 20261031131218,
// moved to the logistics schema by 20261107103856); it was added by a later
// migration that is not applied. So the key is absent from every row today.
//
// Only an explicit `false` unlocks the field. Absent, null or undefined means
// nobody has answered "has this been consumed", and the safe reading of
// silence is LOCKED. `=== true` here would render the field editable on a
// consumed material and send a `unit` that Postgres then refuses.
//
// Creating is the one unlocked case by definition: a material that does not
// exist yet cannot have been consumed.
export function isUnitLocked(row) {
  if (!row) return false
  return row.unit_locked !== false
}

// ── display helpers ─────────────────────────────────────────────────────────

// Postgres numeric arrives from supabase-js as a string often enough that
// treating it as a number is a lie that only shows up at runtime.
export function formatQty(v) {
  if (v === null || v === undefined || v === '') return '—'
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isFinite(n)) return '—'
  // The view returns numeric(14,3); trim trailing zeros, keep integers bare.
  // 0 stays "0" and never becomes "—": a material at exactly zero on hand is
  // a real and urgent state, not a missing value.
  return String(Number(n.toFixed(3)))
}

// ── movement vocabulary ─────────────────────────────────────────────────────

// stock_movements_direction check: direction in ('in','out','adjust').
export const MOVEMENT_DIRECTIONS = [
  { value: 'in', label: 'In — received' },
  { value: 'out', label: 'Out — consumed or removed' },
  { value: 'adjust', label: 'Adjust — signed correction' },
]

// The column's CHECK allows FIVE reasons:
//   reason in ('purchase','production','wastage','correction','opening')
// This form offers four. 'production' is omitted on purpose: it is written by
// the production-batch flow, which records what a batch consumed. A hand-typed
// 'production' movement would claim a batch happened with no batch to point
// at. The database still accepts it; this screen simply does not offer it.
export const MOVEMENT_REASONS = [
  { value: 'purchase', label: 'Purchase' },
  { value: 'wastage', label: 'Wastage' },
  { value: 'correction', label: 'Correction' },
  { value: 'opening', label: 'Opening balance' },
]

export const MOVEMENT_REASON_VALUES = MOVEMENT_REASONS.map((r) => r.value)

// stock_movements_qty_sign:
//   case when direction in ('in','out') then qty > 0 else qty <> 0 end
// Positive magnitude for in/out; a SIGNED non-zero delta for adjust, because
// the view's sign convention depends on it.
export function validateMovementQty(direction, raw) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return { ok: false, error: 'Quantity is required' }
  }
  const n = Number(String(raw).trim())
  if (!Number.isFinite(n)) return { ok: false, error: 'Quantity must be a number' }
  if (direction === 'adjust') {
    if (n === 0) {
      return {
        ok: false,
        error: 'An adjustment cannot be zero. Use a signed value, e.g. -2.5 to remove 2.5.',
      }
    }
    return { ok: true, value: n }
  }
  if (n <= 0) {
    return {
      ok: false,
      error: 'Quantity must be greater than zero. Use Adjust for a signed correction.',
    }
  }
  return { ok: true, value: n }
}

// entered_by is `text not null check (length(btrim(entered_by)) between 1 and
// 60)`. Admins are not rows in auth.users, so there is nothing to foreign-key
// to and the actor is recorded by name. We never invent one: a session with no
// readable name is refused here rather than writing "Unknown" into the ledger.
export function enteredByFromProfile(profile) {
  const name = typeof profile?.full_name === 'string' ? profile.full_name.trim() : ''
  const email = typeof profile?.email === 'string' ? profile.email.trim() : ''
  const chosen = name || email
  if (!chosen) return { ok: false }
  return { ok: true, value: chosen.slice(0, FIELD_LIMITS.enteredBy) }
}
