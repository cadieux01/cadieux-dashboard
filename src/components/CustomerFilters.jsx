import { useEffect } from 'react'
import { SlidersHorizontal, X } from 'lucide-react'
import {
  CUSTOMER_TYPES,
  FIRST_ORDER_PRESETS,
  FULFILLMENTS,
  LAST_ORDER_PRESETS,
  PAYMENTS,
  PRODUCTS,
  SORTS,
  SOURCES,
  activeChips,
  clearFilter,
  hasActiveFilters,
} from '../lib/customerFilters'

// ============================================================================
// CUSTOMER FILTERS — one set of controls, two presentations.
// ----------------------------------------------------------------------------
// Phone gets a sheet, desktop gets an inline row, but both render the SAME
// <Controls> body. Two copies of this many controls would drift within a week,
// and the one that drifts is always the phone one, because nobody opens it.
//
// Nothing here talks to the database. It owns no state either: the page holds
// the filters so they can live in the URL, and every control reports a change
// upward. That is what makes a shared link reproduce the exact list.
// ============================================================================

const FIELD =
  'h-9 w-full rounded-lg border border-[#E8E0D4] bg-white px-2 text-sm text-[#1D1D1F] outline-none focus:border-emerald-600'
const LABEL = 'mb-1 block text-sm font-semibold text-slate-300'

function Field({ label, children }) {
  return (
    <label className="block">
      <span className={LABEL}>{label}</span>
      {children}
    </label>
  )
}

function Select({ value, onChange, options, placeholder }) {
  return (
    <select className={FIELD} value={value} onChange={(e) => onChange(e.target.value)}>
      {placeholder && <option value="">{placeholder}</option>}
      {options.map((o) => (
        <option key={o.id ?? o.slug} value={o.id ?? o.slug}>
          {o.label ?? o.name}
        </option>
      ))}
    </select>
  )
}

function Controls({ filters, onChange }) {
  const set = (patch) => onChange({ ...filters, ...patch })

  return (
    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      <Field label="Customer type">
        <Select value={filters.type} onChange={(v) => set({ type: v })} options={CUSTOMER_TYPES} />
      </Field>

      <Field label="Last order">
        <Select value={filters.lastOrder} onChange={(v) => set({ lastOrder: v })} options={LAST_ORDER_PRESETS} />
      </Field>

      {filters.lastOrder === 'custom' && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="From">
            <input type="date" className={FIELD} value={filters.lastOrderFrom}
              onChange={(e) => set({ lastOrderFrom: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" className={FIELD} value={filters.lastOrderTo}
              onChange={(e) => set({ lastOrderTo: e.target.value })} />
          </Field>
        </div>
      )}

      <Field label="First order">
        <Select value={filters.firstOrder} onChange={(v) => set({ firstOrder: v })} options={FIRST_ORDER_PRESETS} />
      </Field>

      {filters.firstOrder === 'custom' && (
        <div className="grid grid-cols-2 gap-2">
          <Field label="From">
            <input type="date" className={FIELD} value={filters.firstOrderFrom}
              onChange={(e) => set({ firstOrderFrom: e.target.value })} />
          </Field>
          <Field label="To">
            <input type="date" className={FIELD} value={filters.firstOrderTo}
              onChange={(e) => set({ firstOrderTo: e.target.value })} />
          </Field>
        </div>
      )}

      <Field label="Product bought">
        <Select value={filters.product} onChange={(v) => set({ product: v })}
          options={PRODUCTS} placeholder="Any product" />
      </Field>

      <Field label="Payment">
        <Select value={filters.payment} onChange={(v) => set({ payment: v })}
          options={PAYMENTS} placeholder="Any" />
      </Field>

      <Field label="Source">
        <Select value={filters.source} onChange={(v) => set({ source: v })}
          options={SOURCES} placeholder="Any" />
      </Field>

      <Field label="Delivery / Pickup">
        <Select value={filters.fulfillment} onChange={(v) => set({ fulfillment: v })}
          options={FULFILLMENTS} placeholder="Any" />
      </Field>

      <Field label="Area contains">
        <input className={FIELD} value={filters.city} placeholder="e.g. MVP Colony"
          onChange={(e) => set({ city: e.target.value })} />
      </Field>

      <div className="grid grid-cols-2 gap-2">
        <Field label="Min ₹">
          <input className={FIELD} inputMode="numeric" value={filters.minRevenue} placeholder="0"
            onChange={(e) => set({ minRevenue: e.target.value })} />
        </Field>
        <Field label="Max ₹">
          <input className={FIELD} inputMode="numeric" value={filters.maxRevenue} placeholder="Any"
            onChange={(e) => set({ maxRevenue: e.target.value })} />
        </Field>
      </div>

      <Field label="Marketing opt-in">
        <Select value={filters.marketingOptIn} onChange={(v) => set({ marketingOptIn: v })}
          options={[{ id: 'yes', label: 'Opted in' }, { id: 'no', label: 'Not opted in' }]}
          placeholder="Any" />
      </Field>

      <Field label="Sort by">
        <Select value={filters.sort} onChange={(v) => set({ sort: v })} options={SORTS} />
      </Field>

      <Field label="Direction">
        <Select value={filters.desc ? 'desc' : 'asc'} onChange={(v) => set({ desc: v === 'desc' })}
          options={[{ id: 'desc', label: 'Highest first' }, { id: 'asc', label: 'Lowest first' }]} />
      </Field>
    </div>
  )
}

/** Phone: a sheet over the page. Desktop never renders it. */
export function FiltersSheet({ open, onClose, filters, onChange, matchCount }) {
  // Escape closes, and the body does not scroll behind the sheet.
  useEffect(() => {
    if (!open) return
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => {
      document.removeEventListener('keydown', onKey)
      document.body.style.overflow = prev
    }
  }, [open, onClose])

  if (!open) return null
  return (
    <div className="fixed inset-0 z-50 sm:hidden" role="dialog" aria-modal="true" aria-label="Filters">
      <div className="absolute inset-0 bg-[#1A2B1F]/40" onClick={onClose} />
      <div className="absolute inset-x-0 bottom-0 max-h-[88vh] overflow-y-auto rounded-t-2xl bg-white p-4 pb-8 shadow-2xl">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-base font-semibold text-[#024628]">Filters</h2>
          <button type="button" onClick={onClose} aria-label="Close filters"
            className="rounded-lg border border-[#E8E0D4] p-1.5 text-slate-300">
            <X className="h-4 w-4" />
          </button>
        </div>
        <Controls filters={filters} onChange={onChange} />
        <button type="button" onClick={onClose}
          className="mt-4 h-11 w-full rounded-xl bg-[#024628] text-sm font-semibold text-[#fbf3d4]">
          Show {matchCount.toLocaleString('en-IN')} customers
        </button>
      </div>
    </div>
  )
}

/** Desktop: the same controls inline. Hidden on phone. */
export function FiltersRow({ filters, onChange }) {
  return (
    <div className="hidden rounded-xl border border-[#E8E0D4] bg-white p-4 sm:block">
      <Controls filters={filters} onChange={onChange} />
    </div>
  )
}

/** The phone trigger. Shows how many filters are doing something. */
export function FiltersButton({ onClick, filters }) {
  const n = activeChips(filters).length
  return (
    <button type="button" onClick={onClick}
      className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#E8E0D4] bg-white px-3 text-sm font-semibold text-[#024628] sm:hidden">
      <SlidersHorizontal className="h-4 w-4" />
      Filters
      {n > 0 && (
        <span className="rounded-full bg-emerald-500/20 px-1.5 text-sm font-semibold text-emerald-700">{n}</span>
      )}
    </button>
  )
}

/** Active filters, each removable on its own, plus Clear all and the count.
 *  The count is the SERVER's total for the current filter set, not the number
 *  of rows on screen — those differ by two orders of magnitude when paging. */
export function ActiveChips({ filters, onChange, onClearAll, matchCount, loading }) {
  const chips = activeChips(filters)
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="text-sm font-semibold text-[#1D1D1F]">
        {loading ? 'Counting…' : `${matchCount.toLocaleString('en-IN')} customers match`}
      </span>
      {chips.map((chip) => (
        <span key={chip.key}
          className="inline-flex items-center gap-1 rounded-full border border-emerald-600/25 bg-emerald-500/15 px-2.5 py-0.5 text-sm font-semibold text-emerald-700">
          <span className="text-emerald-700">{chip.label}:</span>
          <span className="font-normal text-[#1D1D1F]">{chip.value}</span>
          <button type="button" onClick={() => onChange(clearFilter(filters, chip.key))}
            aria-label={`Clear ${chip.label} filter`} className="ml-0.5 text-emerald-700">
            <X className="h-3.5 w-3.5" />
          </button>
        </span>
      ))}
      {hasActiveFilters(filters) && (
        <button type="button" onClick={onClearAll}
          className="rounded-lg border border-[#E8E0D4] bg-white px-2.5 py-1 text-sm font-semibold text-slate-300 hover:text-[#024628]">
          Clear all
        </button>
      )}
    </div>
  )
}
