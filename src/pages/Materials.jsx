import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus, ArrowDownUp } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import Modal from '../components/Modal'
import FormField from '../components/FormField'
import {
  getDemoRawMaterials,
  getDemoVendors,
  getDemoMovements,
  demoBlock,
} from '../lib/demoData'
import {
  DEACTIVATE_NOTE,
  FIELD_LIMITS,
  MOVEMENT_APPEND_ONLY_NOTE,
  MOVEMENT_DIRECTIONS,
  MOVEMENT_REASONS,
  RAW_MATERIAL_UNITS,
  REORDER_LABEL,
  UNIT_LOCKED_REASON,
  enteredByFromProfile,
  formatQty,
  freeText,
  isUnitLocked,
  normalizeMaterialCode,
  optionalNonNegativeNumber,
  optionalText,
  reorderState,
  validateMovementQty,
} from '../lib/rawMaterials'
import {
  createMaterial,
  fetchMaterials,
  fetchRecentMovements,
  fetchVendors,
  recordMovement,
  setMaterialActive,
  updateMaterial,
} from '../lib/rawMaterialsApi'

// ============================================================================
// Materials (admin) — what the kitchen buys and consumes.
//
// Ported from the website's /admin/raw-materials screen. Raja ruled on 7 Nov
// that these screens live in the dashboard, not in the website's /admin.
//
// THERE IS NO DELETE BUTTON ANYWHERE. stock_movements and
// production_batch_materials reference raw_materials ON DELETE RESTRICT, and
// the row is the only record of what a past batch was made from. Deactivating
// hides a material from new entry and keeps the history.
//
// The word "stock" is not used in any label on this screen: in this dashboard
// it already means consignment loaves. Quantities here are "on hand".
// ============================================================================

const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'

const TABS = [
  { key: 'active', label: 'Active' },
  { key: 'inactive', label: 'Inactive' },
  { key: 'all', label: 'All' },
]

// The three reorder states must be three VISUALLY distinct things, and
// "undecided" must not read as reassurance.
//
//   below     → rose, filled. Something to act on.
//   ok        → quiet slate. Deliberately the least eye-catching.
//   undecided → amber with a DASHED border. Dashed because every other border
//               on this screen is solid, so it reads as incomplete rather than
//               as a third severity. It is not green, not a tick, and it never
//               says "ok".
const REORDER_CLASS = {
  below: 'border border-rose-500/60 bg-rose-500/15 text-rose-300',
  ok: 'border border-slate-700 text-slate-300',
  undecided: 'border border-dashed border-amber-400/80 text-amber-300',
}

const EMPTY_FORM = {
  code: '',
  name: '',
  unit: RAW_MATERIAL_UNITS[0],
  category: '',
  reorder_level: '',
  lead_time_days: '',
  vendor_id: '',
  notes: '',
}

// `datetime-local` wants local wall-clock "YYYY-MM-DDTHH:mm", not an ISO
// instant, so the offset is subtracted before slicing.
function localInputValue(d = new Date()) {
  const t = new Date(d.getTime() - d.getTimezoneOffset() * 60000)
  return t.toISOString().slice(0, 16)
}

function ReorderBadge({ state }) {
  return (
    <span
      className={`inline-block whitespace-nowrap rounded px-2 py-0.5 text-[10px] font-semibold uppercase tracking-[0.1em] ${REORDER_CLASS[state]}`}
    >
      {REORDER_LABEL[state]}
    </span>
  )
}

function StatusPill({ active }) {
  return active ? (
    <span className="rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-xs font-semibold text-emerald-400">
      Active
    </span>
  ) : (
    <span className="rounded-full bg-slate-700/40 px-2.5 py-0.5 text-xs font-semibold text-slate-400">
      Inactive
    </span>
  )
}

export default function Materials() {
  const { isDemo, profile, role } = useAuth()

  const [materials, setMaterials] = useState([])
  const [vendors, setVendors] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [tab, setTab] = useState('active')

  const [editing, setEditing] = useState(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState(null)

  const [moving, setMoving] = useState(null)
  const [movement, setMovement] = useState(null)
  const [movements, setMovements] = useState([])
  const [movementError, setMovementError] = useState(null)
  const [recording, setRecording] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      if (isDemo) {
        setMaterials(getDemoRawMaterials())
        setVendors(getDemoVendors())
        return
      }
      const [mats, vends] = await Promise.all([fetchMaterials(), fetchVendors()])
      setMaterials(mats)
      setVendors(vends)
    } catch (e) {
      console.error('Materials load failed:', e)
      // The list is emptied on failure so no stale rows are presented as
      // current. The empty state below keys off `error` and says nothing
      // about whether any materials exist.
      setMaterials([])
      setError(e?.message || 'Could not load materials.')
    } finally {
      setLoading(false)
    }
  }, [isDemo])

  useEffect(() => {
    load()
  }, [load])

  const shown = useMemo(() => {
    if (tab === 'all') return materials
    const wantActive = tab === 'active'
    return materials.filter((m) => m.is_active === wantActive)
  }, [materials, tab])

  const vendorOptions = useMemo(
    () =>
      vendors.map((v) => ({
        value: v.id,
        label: v.is_active ? v.name : `${v.name} (inactive)`,
      })),
    [vendors],
  )

  const unitOptions = useMemo(
    () => RAW_MATERIAL_UNITS.map((u) => ({ value: u, label: u })),
    [],
  )

  function openCreate() {
    setEditing(null)
    setCreating(true)
    setForm(EMPTY_FORM)
    setFormError(null)
  }

  function openEdit(m) {
    setCreating(false)
    setEditing(m)
    setForm({
      code: m.code,
      name: m.name,
      unit: m.unit,
      category: m.category ?? '',
      // Blank, not "0", when the level is unset — the form must be able to
      // round-trip the NO REORDER LEVEL state without inventing a decision.
      reorder_level:
        m.reorder_level === null || m.reorder_level === undefined
          ? ''
          : String(m.reorder_level),
      lead_time_days:
        m.lead_time_days === null || m.lead_time_days === undefined
          ? ''
          : String(m.lead_time_days),
      vendor_id: m.vendor_id ?? '',
      notes: m.notes ?? '',
    })
    setFormError(null)
  }

  function closeForm() {
    setCreating(false)
    setEditing(null)
    setFormError(null)
  }

  // The DB rule, respected rather than re-implemented. See isUnitLocked():
  // only an explicit `false` unlocks the field, and the applied view does not
  // carry the column at all, so today every existing material reads as locked.
  // Creating is the one unlocked case by definition.
  const unitLocked = editing !== null && isUnitLocked(editing)

  async function save() {
    const code = normalizeMaterialCode(form.code)
    if (!code) {
      setFormError('Code is required.')
      return
    }
    if (code.length > FIELD_LIMITS.code) {
      setFormError(`Code must be ${FIELD_LIMITS.code} characters or fewer.`)
      return
    }
    const name = optionalText(form.name, FIELD_LIMITS.name)
    if (!name.ok) {
      setFormError(`Name must be ${FIELD_LIMITS.name} characters or fewer.`)
      return
    }
    if (!name.value) {
      setFormError('Name is required.')
      return
    }
    const category = optionalText(form.category, FIELD_LIMITS.category)
    if (!category.ok) {
      setFormError(`Category must be ${FIELD_LIMITS.category} characters or fewer.`)
      return
    }
    const level = optionalNonNegativeNumber(form.reorder_level)
    if (!level.ok) {
      setFormError('Reorder level must be a number of zero or more, or blank.')
      return
    }
    const lead = optionalNonNegativeNumber(form.lead_time_days, { integer: true })
    if (!lead.ok) {
      setFormError('Lead time must be a whole number of days of zero or more, or blank.')
      return
    }
    if (isDemo) {
      demoBlock('Materials cannot be changed in demo mode')
      return
    }

    setSaving(true)
    setFormError(null)
    try {
      const values = {
        code,
        name: name.value,
        category: category.value,
        reorder_level: level.value,
        lead_time_days: lead.value,
        vendor_id: form.vendor_id || null,
        notes: freeText(form.notes),
      }
      if (editing) {
        // `unit` is omitted entirely when locked. Sending the unchanged value
        // would be harmless today, but omitting it means a future server that
        // reads the key's presence as intent still cannot be asked to break
        // the constraint.
        if (!unitLocked) values.unit = form.unit
        await updateMaterial(editing.material_id, values)
      } else {
        values.unit = form.unit
        await createMaterial(values)
      }
      closeForm()
      await load()
    } catch (e) {
      console.error('Material save failed:', e)
      // The database's refusal is shown verbatim. These tables carry CHECK
      // constraints this form cannot fully anticipate, and a rephrased error
      // would hide which one fired.
      setFormError(e?.message || 'Could not save the material.')
    } finally {
      setSaving(false)
    }
  }

  async function toggleActive(m) {
    if (isDemo) {
      demoBlock('Materials cannot be changed in demo mode')
      return
    }
    setError(null)
    try {
      await setMaterialActive(m.material_id, !m.is_active)
      await load()
    } catch (e) {
      console.error('Material activate/deactivate failed:', e)
      setError(e?.message || 'Could not change the material.')
    }
  }

  async function openMovement(m) {
    setMoving(m)
    setMovementError(null)
    setMovements([])
    setMovement({
      direction: 'in',
      reason: 'purchase',
      qty: '',
      entered_at: localInputValue(),
      note: '',
    })
    try {
      const recent = isDemo
        ? getDemoMovements(m.material_id)
        : await fetchRecentMovements(m.material_id)
      setMovements(recent)
    } catch (e) {
      console.warn('Recent movements lookup failed:', e?.message)
      // Not fatal and NOT shown as a form error: failing to list history does
      // not stop the operator recording what just happened.
    }
  }

  function closeMovement() {
    setMoving(null)
    setMovement(null)
    setMovementError(null)
  }

  async function submitMovement() {
    const qty = validateMovementQty(movement.direction, movement.qty)
    if (!qty.ok) {
      setMovementError(qty.error)
      return
    }
    const who = enteredByFromProfile(profile)
    if (!who.ok) {
      // Never invent an actor. entered_by is `not null` with a 1..60 length
      // CHECK, and writing "Unknown" into an append-only ledger that cannot
      // be corrected by editing is worse than refusing the entry.
      setMovementError(
        'Your profile has no name to record against this entry. Set a name on your profile first.',
      )
      return
    }
    if (isDemo) {
      demoBlock('Movements cannot be recorded in demo mode')
      return
    }

    setRecording(true)
    setMovementError(null)
    try {
      const values = {
        material_id: moving.material_id,
        direction: movement.direction,
        reason: movement.reason,
        qty: qty.value,
        note: freeText(movement.note),
        entered_by: who.value,
      }
      // Blank is left out so the column's own `default now()` applies, rather
      // than this screen deciding what "now" is.
      if (movement.entered_at) {
        values.entered_at = new Date(movement.entered_at).toISOString()
      }
      await recordMovement(values)
      closeMovement()
      await load()
    } catch (e) {
      console.error('Movement insert failed:', e)
      setMovementError(e?.message || 'Could not record the movement.')
    } finally {
      setRecording(false)
    }
  }

  const formOpen = creating || editing !== null

  return (
    <div className="dashboard-page">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Materials
          </h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            What the kitchen buys and consumes. Quantity on hand is calculated from
            the movement ledger and is read-only here.
          </p>
        </div>
        <button
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          Add material
        </button>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        {TABS.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors ${
              tab === t.key
                ? 'border-amber-400 text-slate-100'
                : 'border-slate-800 text-slate-400 hover:text-slate-200'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {error && (
        <div className="mb-5 rounded-lg border border-rose-500/40 bg-rose-500/10 p-3 text-sm text-rose-300">
          {error}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-slate-400">Loading…</p>
      ) : error ? (
        /* NO EMPTY-STATE COPY WHEN THE LOAD FAILED. `materials` is [] after a
           failure exactly as it is on a genuinely empty table, so "no
           materials yet" would assert there are none when the truth is that
           nobody knows. The error box above is the whole answer. */
        null
      ) : shown.length === 0 ? (
        <div className={CARD}>
          {materials.length === 0 ? (
            <>
              <p className="text-sm text-slate-300">
                This list is empty — no materials were returned.
              </p>
              {/* The session's role is shown because under RLS a missing grant
                  returns ZERO ROWS WITH NO ERROR. An empty list and "this role
                  cannot read the table" are indistinguishable from here, so the
                  screen states which role it asked as instead of implying the
                  table is empty. */}
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                Signed in as <span className="font-semibold text-slate-200">{role || 'unknown role'}</span>.
                Under row-level security a missing grant returns zero rows without an
                error, so an empty list can mean either that no materials have been
                added yet or that this role cannot read them.
              </p>
            </>
          ) : (
            <p className="text-sm text-slate-400">No materials on this tab.</p>
          )}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-left">
                  {['Code', 'Name', 'Unit', 'On hand', 'Reorder level', 'Vendor', 'Lead time', 'Status', ''].map(
                    (h) => (
                      <th
                        key={h}
                        className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                      >
                        {h}
                      </th>
                    ),
                  )}
                </tr>
              </thead>
              <tbody>
                {shown.map((m) => {
                  const state = reorderState(m.needs_reorder)
                  return (
                    <tr key={m.material_id} className="border-b border-slate-800/70">
                      <td className="whitespace-nowrap px-3 py-2.5 font-semibold text-slate-100">
                        {m.code}
                      </td>
                      <td className="px-3 py-2.5">
                        <span className="text-slate-100">{m.name}</span>
                        {m.category && (
                          <div className="mt-0.5 text-[11px] text-slate-500">{m.category}</div>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-300">{m.unit}</td>
                      <td className="whitespace-nowrap px-3 py-2.5">
                        <span className="font-semibold text-slate-100">
                          {formatQty(m.current_qty)}
                        </span>{' '}
                        <span className="text-[11px] text-slate-500">{m.unit}</span>
                        <span className="ml-2.5">
                          <ReorderBadge state={state} />
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-slate-300">
                        {state === 'undecided' ? (
                          <span className="text-xs text-amber-300">Not set</span>
                        ) : (
                          formatQty(m.reorder_level)
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-slate-300">{m.vendor_name ?? '—'}</td>
                      <td className="px-3 py-2.5 text-slate-300">
                        {m.lead_time_days === null || m.lead_time_days === undefined
                          ? '—'
                          : `${m.lead_time_days} d`}
                      </td>
                      <td className="px-3 py-2.5">
                        <StatusPill active={m.is_active} />
                      </td>
                      <td className="whitespace-nowrap px-3 py-2.5 text-right">
                        <button
                          onClick={() => openMovement(m)}
                          className="text-xs font-semibold text-amber-300 hover:text-amber-200"
                        >
                          Record movement
                        </button>
                        <button
                          onClick={() => openEdit(m)}
                          className="ml-3 text-xs font-semibold text-slate-300 hover:text-slate-100"
                        >
                          Edit
                        </button>
                        <button
                          onClick={() => toggleActive(m)}
                          className="ml-3 text-xs font-semibold text-slate-400 hover:text-slate-200"
                        >
                          {m.is_active ? 'Deactivate' : 'Reactivate'}
                        </button>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>

          {/* Mobile cards — the table has nine columns and does not survive
              390px, so the same data is stacked instead of scrolled. */}
          <div className="space-y-3 lg:hidden">
            {shown.map((m) => {
              const state = reorderState(m.needs_reorder)
              return (
                <div
                  key={m.material_id}
                  className="rounded-xl border border-slate-800 bg-slate-900 p-3.5"
                >
                  <div className="mb-2 flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-slate-100">{m.name}</p>
                      <p className="mt-0.5 text-[11px] text-slate-500">
                        {m.code}
                        {m.category ? ` · ${m.category}` : ''}
                      </p>
                    </div>
                    <StatusPill active={m.is_active} />
                  </div>

                  <div className="mb-2.5 flex flex-wrap items-center gap-2">
                    <span className="text-base font-bold text-slate-100">
                      {formatQty(m.current_qty)}
                    </span>
                    <span className="text-xs text-slate-500">{m.unit} on hand</span>
                    <ReorderBadge state={state} />
                  </div>

                  <div className="mb-3 grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-slate-400">
                    <span>
                      Reorder level:{' '}
                      {state === 'undecided' ? (
                        <span className="text-amber-300">not set</span>
                      ) : (
                        <span className="text-slate-200">{formatQty(m.reorder_level)}</span>
                      )}
                    </span>
                    <span>
                      Lead time:{' '}
                      <span className="text-slate-200">
                        {m.lead_time_days === null || m.lead_time_days === undefined
                          ? '—'
                          : `${m.lead_time_days} d`}
                      </span>
                    </span>
                    <span className="col-span-2">
                      Vendor: <span className="text-slate-200">{m.vendor_name ?? '—'}</span>
                    </span>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => openMovement(m)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-amber-400/60 px-2.5 py-1.5 text-xs font-semibold text-amber-300"
                    >
                      <ArrowDownUp className="h-3.5 w-3.5" />
                      Record movement
                    </button>
                    <button
                      onClick={() => openEdit(m)}
                      className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-300"
                    >
                      Edit
                    </button>
                    <button
                      onClick={() => toggleActive(m)}
                      className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-400"
                    >
                      {m.is_active ? 'Deactivate' : 'Reactivate'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        </>
      )}

      {/* ── create / edit ── */}
      <Modal
        isOpen={formOpen}
        onClose={closeForm}
        title={editing ? 'Edit material' : 'Add material'}
      >
        <FormField
          label="Code"
          required
          value={form.code}
          onChange={(v) => setForm({ ...form, code: v })}
          placeholder="FLR-01"
        />
        <p className="-mt-2 mb-3 text-[11px] text-slate-500">
          Stored exactly as you type it — codes are read off supplier paperwork.
        </p>

        <FormField
          label="Name"
          required
          value={form.name}
          onChange={(v) => setForm({ ...form, name: v })}
        />

        <FormField
          label="Unit"
          type="select"
          value={form.unit}
          options={unitOptions}
          disabled={unitLocked}
          onChange={(v) => setForm({ ...form, unit: v })}
        />
        {unitLocked && (
          <p className="-mt-2 mb-3 text-[11px] leading-relaxed text-amber-300">
            {UNIT_LOCKED_REASON}
          </p>
        )}

        <FormField
          label="Category"
          value={form.category}
          onChange={(v) => setForm({ ...form, category: v })}
        />

        <FormField
          label="Reorder level"
          type="number"
          value={form.reorder_level}
          placeholder="Leave blank if undecided"
          onChange={(v) => setForm({ ...form, reorder_level: v })}
        />
        <p className="-mt-2 mb-3 text-[11px] leading-relaxed text-slate-500">
          Blank means no level set. The list shows that as its own badge, not as OK.
        </p>

        <FormField
          label="Lead time (days)"
          type="number"
          value={form.lead_time_days}
          onChange={(v) => setForm({ ...form, lead_time_days: v })}
        />

        <FormField
          label="Vendor"
          type="select"
          value={form.vendor_id}
          options={vendorOptions}
          onChange={(v) => setForm({ ...form, vendor_id: v })}
        />

        <FormField
          label="Notes"
          type="textarea"
          value={form.notes}
          onChange={(v) => setForm({ ...form, notes: v })}
        />

        {formError && (
          <div className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300">
            {formError}
          </div>
        )}

        {editing?.is_active && (
          <p className="mb-3 text-[11px] leading-relaxed text-slate-500">{DEACTIVATE_NOTE}</p>
        )}

        <div className="flex justify-end gap-2 pt-1">
          <button
            onClick={closeForm}
            disabled={saving}
            className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-semibold text-slate-300 disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={save}
            disabled={saving}
            className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </Modal>

      {/* ── record movement ── */}
      <Modal
        isOpen={moving !== null}
        onClose={closeMovement}
        title={moving ? `Record movement — ${moving.code}` : 'Record movement'}
      >
        {movement && moving && (
          <>
            <p className="mb-3 rounded-lg border border-amber-400/40 bg-amber-400/10 p-2.5 text-[11px] leading-relaxed text-amber-200">
              {MOVEMENT_APPEND_ONLY_NOTE}
            </p>

            <FormField
              label="Direction"
              type="select"
              value={movement.direction}
              options={MOVEMENT_DIRECTIONS}
              onChange={(v) => setMovement({ ...movement, direction: v })}
            />

            <FormField
              label="Reason"
              type="select"
              value={movement.reason}
              options={MOVEMENT_REASONS}
              onChange={(v) => setMovement({ ...movement, reason: v })}
            />

            <FormField
              label={`Quantity (${moving.unit})`}
              type="number"
              required
              value={movement.qty}
              placeholder={movement.direction === 'adjust' ? 'e.g. -2.5' : 'e.g. 25'}
              onChange={(v) => setMovement({ ...movement, qty: v })}
            />
            <p className="-mt-2 mb-3 text-[11px] leading-relaxed text-slate-500">
              {movement.direction === 'adjust'
                ? 'A signed, non-zero delta: negative removes, positive adds.'
                : 'A positive amount. Use Adjust for a signed correction.'}
            </p>

            <FormField
              label="When it happened"
              type="datetime-local"
              value={movement.entered_at}
              onChange={(v) => setMovement({ ...movement, entered_at: v })}
            />
            <p className="-mt-2 mb-3 text-[11px] leading-relaxed text-slate-500">
              Defaults to now and may be backdated if you are catching up on an
              earlier day. The time the entry was saved is recorded separately and is
              never backdated.
            </p>

            <FormField
              label="Note"
              type="textarea"
              value={movement.note}
              onChange={(v) => setMovement({ ...movement, note: v })}
            />

            {movementError && (
              <div className="mb-3 rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5 text-xs text-rose-300">
                {movementError}
              </div>
            )}

            {movements.length > 0 && (
              <div className="mb-3 rounded-lg border border-slate-800 bg-slate-950/40 p-2.5">
                <p className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                  Last {movements.length} movement{movements.length === 1 ? '' : 's'}
                </p>
                <ul className="space-y-1 text-[11px] text-slate-400">
                  {movements.map((mv) => (
                    <li key={mv.id}>
                      <span className="font-semibold text-slate-200">
                        {mv.direction} {formatQty(mv.qty)} {moving.unit}
                      </span>{' '}
                      · {mv.reason} ·{' '}
                      {mv.entered_at ? new Date(mv.entered_at).toLocaleString() : '—'}
                      {mv.entered_by ? ` · ${mv.entered_by}` : ''}
                      {mv.note ? ` · ${mv.note}` : ''}
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                onClick={closeMovement}
                disabled={recording}
                className="rounded-lg border border-slate-700 px-3 py-2 text-sm font-semibold text-slate-300 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                onClick={submitMovement}
                disabled={recording}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
              >
                {recording ? 'Recording…' : 'Record movement'}
              </button>
            </div>
          </>
        )}
      </Modal>
    </div>
  )
}
