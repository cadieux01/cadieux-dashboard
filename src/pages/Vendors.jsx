import { useCallback, useEffect, useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import Modal from '../components/Modal'
import FormField from '../components/FormField'
import { getDemoVendors, demoBlock } from '../lib/demoData'
import {
  DEACTIVATE_NOTE,
  FIELD_LIMITS,
  freeText,
  optionalText,
} from '../lib/rawMaterials'
import {
  createVendor,
  fetchVendors,
  setVendorActive,
  updateVendor,
} from '../lib/rawMaterialsApi'

// ============================================================================
// Vendors (admin) — who supplies the kitchen.
//
// Reference data for Materials. Ported from the website's /admin/vendors
// screen (cadieux-website, feat/admin-raw-materials 99a45f3).
//
// NO DELETE. raw_materials.vendor_id is ON DELETE RESTRICT and every past
// purchase in the movement ledger still points here, so a vendor who stops
// supplying is deactivated, never removed.
// ============================================================================

const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'

const TABS = [
  { key: 'active', label: 'Active' },
  { key: 'inactive', label: 'Inactive' },
  { key: 'all', label: 'All' },
]

const EMPTY_FORM = {
  name: '',
  contact_person: '',
  phone: '',
  whatsapp: '',
  address: '',
  notes: '',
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

export default function Vendors() {
  const { isDemo, role } = useAuth()

  const [vendors, setVendors] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [tab, setTab] = useState('active')

  const [editing, setEditing] = useState(null)
  const [creating, setCreating] = useState(false)
  const [form, setForm] = useState(EMPTY_FORM)
  const [saving, setSaving] = useState(false)
  const [formError, setFormError] = useState(null)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      if (isDemo) {
        setVendors(getDemoVendors())
        return
      }
      setVendors(await fetchVendors())
    } catch (e) {
      console.error('Vendors load failed:', e)
      setVendors([])
      setError(e?.message || 'Could not load vendors.')
    } finally {
      setLoading(false)
    }
  }, [isDemo])

  useEffect(() => {
    load()
  }, [load])

  const shown = useMemo(() => {
    if (tab === 'all') return vendors
    const wantActive = tab === 'active'
    return vendors.filter((v) => v.is_active === wantActive)
  }, [vendors, tab])

  function openCreate() {
    setEditing(null)
    setCreating(true)
    setForm(EMPTY_FORM)
    setFormError(null)
  }

  function openEdit(v) {
    setCreating(false)
    setEditing(v)
    setForm({
      name: v.name,
      contact_person: v.contact_person ?? '',
      phone: v.phone ?? '',
      whatsapp: v.whatsapp ?? '',
      address: v.address ?? '',
      notes: v.notes ?? '',
    })
    setFormError(null)
  }

  function closeForm() {
    setCreating(false)
    setEditing(null)
    setFormError(null)
  }

  async function save() {
    const name = optionalText(form.name, FIELD_LIMITS.name)
    if (!name.ok) {
      setFormError(`Name must be ${FIELD_LIMITS.name} characters or fewer.`)
      return
    }
    if (!name.value) {
      setFormError('Name is required.')
      return
    }
    const contact = optionalText(form.contact_person, FIELD_LIMITS.contactPerson)
    if (!contact.ok) {
      setFormError(`Contact person must be ${FIELD_LIMITS.contactPerson} characters or fewer.`)
      return
    }
    const phone = optionalText(form.phone, FIELD_LIMITS.phone)
    if (!phone.ok) {
      setFormError(`Phone must be ${FIELD_LIMITS.phone} characters or fewer.`)
      return
    }
    const whatsapp = optionalText(form.whatsapp, FIELD_LIMITS.whatsapp)
    if (!whatsapp.ok) {
      setFormError(`WhatsApp must be ${FIELD_LIMITS.whatsapp} characters or fewer.`)
      return
    }
    if (isDemo) {
      demoBlock('Vendors cannot be changed in demo mode')
      return
    }

    setSaving(true)
    setFormError(null)
    try {
      // address and notes carry no length CHECK in the database, so they go
      // through freeText and get no ceiling invented here.
      const values = {
        name: name.value,
        contact_person: contact.value,
        phone: phone.value,
        whatsapp: whatsapp.value,
        address: freeText(form.address),
        notes: freeText(form.notes),
      }
      if (editing) await updateVendor(editing.id, values)
      else await createVendor(values)
      closeForm()
      await load()
    } catch (e) {
      console.error('Vendor save failed:', e)
      setFormError(e?.message || 'Could not save the vendor.')
    } finally {
      setSaving(false)
    }
  }

  async function toggleActive(v) {
    if (isDemo) {
      demoBlock('Vendors cannot be changed in demo mode')
      return
    }
    setError(null)
    try {
      await setVendorActive(v.id, !v.is_active)
      await load()
    } catch (e) {
      console.error('Vendor activate/deactivate failed:', e)
      setError(e?.message || 'Could not change the vendor.')
    }
  }

  const formOpen = creating || editing !== null

  return (
    <div className="dashboard-page">
      <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-xl font-semibold tracking-tight text-slate-100 sm:text-2xl">
            Vendors
          </h1>
          <p className="mt-1 text-xs text-slate-400 sm:text-sm">
            Who supplies the kitchen. Reference data for Materials.
          </p>
        </div>
        <button
          onClick={openCreate}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-white transition-colors hover:bg-emerald-500"
        >
          <Plus className="h-4 w-4" />
          Add vendor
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
        /* Same rule as Materials: a failed load shows the error and nothing
           else. `vendors` is [] after a failure exactly as it is on an empty
           table, so an empty-state sentence here would be a claim nobody can
           support. */
        null
      ) : shown.length === 0 ? (
        <div className={CARD}>
          {vendors.length === 0 ? (
            <>
              <p className="text-sm text-slate-300">
                This list is empty — no vendors were returned.
              </p>
              <p className="mt-2 text-xs leading-relaxed text-slate-400">
                Signed in as <span className="font-semibold text-slate-200">{role || 'unknown role'}</span>.
                Under row-level security a missing grant returns zero rows without an
                error, so an empty list can mean either that no vendors have been added
                yet or that this role cannot read them.
              </p>
            </>
          ) : (
            <p className="text-sm text-slate-400">No vendors on this tab.</p>
          )}
        </div>
      ) : (
        <>
          {/* Desktop table */}
          <div className="hidden overflow-x-auto lg:block">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-left">
                  {['Name', 'Contact', 'Phone', 'WhatsApp', 'Status', ''].map((h) => (
                    <th
                      key={h}
                      className="px-3 py-2 text-[11px] font-semibold uppercase tracking-wider text-slate-500"
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {shown.map((v) => (
                  <tr key={v.id} className="border-b border-slate-800/70">
                    <td className="px-3 py-2.5">
                      <span className="font-semibold text-slate-100">{v.name}</span>
                      {v.address && (
                        <div className="mt-0.5 text-[11px] text-slate-500">{v.address}</div>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-slate-300">{v.contact_person ?? '—'}</td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-300">
                      {v.phone ?? '—'}
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-slate-300">
                      {v.whatsapp ?? '—'}
                    </td>
                    <td className="px-3 py-2.5">
                      <StatusPill active={v.is_active} />
                    </td>
                    <td className="whitespace-nowrap px-3 py-2.5 text-right">
                      <button
                        onClick={() => openEdit(v)}
                        className="text-xs font-semibold text-slate-300 hover:text-slate-100"
                      >
                        Edit
                      </button>
                      <button
                        onClick={() => toggleActive(v)}
                        className="ml-3 text-xs font-semibold text-slate-400 hover:text-slate-200"
                      >
                        {v.is_active ? 'Deactivate' : 'Reactivate'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Mobile cards */}
          <div className="space-y-3 lg:hidden">
            {shown.map((v) => (
              <div key={v.id} className="rounded-xl border border-slate-800 bg-slate-900 p-3.5">
                <div className="mb-2 flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-semibold text-slate-100">{v.name}</p>
                    {v.contact_person && (
                      <p className="mt-0.5 text-[11px] text-slate-500">{v.contact_person}</p>
                    )}
                  </div>
                  <StatusPill active={v.is_active} />
                </div>

                <div className="mb-3 space-y-0.5 text-[11px] text-slate-400">
                  <p>
                    Phone: <span className="text-slate-200">{v.phone ?? '—'}</span>
                  </p>
                  <p>
                    WhatsApp: <span className="text-slate-200">{v.whatsapp ?? '—'}</span>
                  </p>
                  {v.address && <p className="text-slate-500">{v.address}</p>}
                </div>

                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => openEdit(v)}
                    className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-300"
                  >
                    Edit
                  </button>
                  <button
                    onClick={() => toggleActive(v)}
                    className="rounded-lg border border-slate-700 px-2.5 py-1.5 text-xs font-semibold text-slate-400"
                  >
                    {v.is_active ? 'Deactivate' : 'Reactivate'}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </>
      )}

      <Modal
        isOpen={formOpen}
        onClose={closeForm}
        title={editing ? 'Edit vendor' : 'Add vendor'}
      >
        <FormField
          label="Name"
          required
          value={form.name}
          onChange={(v) => setForm({ ...form, name: v })}
        />
        <FormField
          label="Contact person"
          value={form.contact_person}
          onChange={(v) => setForm({ ...form, contact_person: v })}
        />
        <FormField
          label="Phone"
          value={form.phone}
          onChange={(v) => setForm({ ...form, phone: v })}
        />
        <FormField
          label="WhatsApp"
          value={form.whatsapp}
          onChange={(v) => setForm({ ...form, whatsapp: v })}
        />
        <FormField
          label="Address"
          type="textarea"
          value={form.address}
          onChange={(v) => setForm({ ...form, address: v })}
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
    </div>
  )
}
