import { Fragment, useEffect, useRef, useState } from 'react'
import { VARIANTS } from '../lib/demoData'
import { useAuth } from '../context/AuthContext'
import { formatDateTimeDDMMYY } from '../lib/date'
import RefreshButton from '../components/RefreshButton'
import WheelDateTime from '../components/WheelDateTime'
import CentralStockSummary from '../components/CentralStockSummary'
import BatchHoldersCell from '../components/BatchHoldersCell'
import { getBatchHolders } from '../lib/batchHolders'
import {
  getShelfLife,
  updateShelfLife,
  listBatches,
  createBatch,
  editBatch,
  fmtBatchLeft,
  VARIANT_KEYS,
} from '../lib/batches'

// ============================================================================
// Stock (admin) — central production stock with a carried shelf-life clock.
//   • Each stock entry (internally: batch) starts a clock at created_at;
//     expiry = created_at + the edition's shelf life. Live countdown ticks
//     client-side.
//   • Create / edit entries and edit the shelf-life settings (admin only).
//
// Four lifecycle TABS (identity per batch: qty = qty_remaining + held + sold):
//   Available Stock at Hand  qty_remaining of NON-EXPIRED batches
//   Dispatched               held (agent + partner) of NON-EXPIRED batches
//   Sold Out                 max(0, qty − qty_remaining − held) all-time
//   Expired                  qty_remaining + held of EXPIRED batches
// These reconcile per-batch against lifetime `quantity` — verified in SQL.
//
// NOTE: internal identifiers (batches, quantity_remaining, batch_id) unchanged
// to avoid churning DB/RPC/lib code. Display strings only.
// ============================================================================

const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'

// Upper bound for a batch's start clock: no future date/month, and at most one
// hour ahead of now — but never spilling past the end of the current day (so a
// late-night +1h can't wander into "tomorrow"). One instant serves both rules.
function batchClockMax() {
  const plusHour = Date.now() + 60 * 60 * 1000
  const endOfToday = new Date()
  endOfToday.setHours(23, 59, 59, 999)
  return new Date(Math.min(plusHour, endOfToday.getTime()))
}

// ---------------------------------------------------------------------------
// Shared batch-row renderer used by both the Active and Expired sections
// below. Kept as a module-level function so both sections render identical
// columns (Batch / Variant / Units / Assigned to / Started / Countdown /
// Edit) with the same live-countdown + inline-edit form behaviour.
// DISPLAY ONLY — no writes / RPCs / logic changes vs. the pre-split table.
// ---------------------------------------------------------------------------
function renderBatchSection({
  title,
  caption,
  dotCls,
  countCls,
  emptyText,
  batches,
  unitsTotal,
  isExpiredSection,
  now,
  batchHolders,
  editId,
  openEdit,
  setEditId,
  editForm,
  setEditForm,
  editBusy,
  editErr,
  submitEdit,
}) {
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${dotCls}`} />
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-200">{title}</p>
        <p className="text-xs text-slate-500">· {caption}</p>
        <span className={`ml-auto text-xs font-semibold tabular-nums ${countCls}`}>
          {batches.length} entr{batches.length === 1 ? 'y' : 'ies'} · {unitsTotal} unit
          {unitsTotal === 1 ? '' : 's'} remaining
        </span>
      </div>
      {batches.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 text-sm text-slate-500">
          {emptyText}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[48rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-left text-xs uppercase tracking-wide text-slate-400">
                <th className="py-2 pr-3 font-medium">Stock #</th>
                <th className="py-2 pr-3 font-medium">Edition</th>
                <th className="py-2 pr-3 font-medium">Units</th>
                <th className="py-2 pr-3 font-medium">Assigned to</th>
                <th className="py-2 pr-3 font-medium">Started</th>
                <th className="py-2 pr-3 font-medium">Countdown</th>
                <th className="py-2 font-medium text-right">Edit</th>
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => {
                const exp = b.expiry_at ? new Date(b.expiry_at).getTime() : null
                const ms = exp != null ? exp - now : null
                const expired = ms != null && ms <= 0
                // The shelf-life clock is only meaningful while units are
                // unsold. Once a batch's remaining hits 0, stop the timer.
                const soldOut = (b.quantity_remaining || 0) <= 0
                return (
                  <Fragment key={b.id}>
                    <tr
                      className={`border-b border-slate-800/70 ${
                        isExpiredSection && !soldOut ? 'bg-rose-950/20' : ''
                      }`}
                    >
                      <td className="py-2.5 pr-3 font-medium text-slate-100">#{b.batch_number}</td>
                      <td className="py-2.5 pr-3 text-slate-300">{b.variant_label}</td>
                      <td className="py-2.5 pr-3 text-slate-300">
                        {b.quantity_remaining}
                        <span className="text-slate-500">/{b.quantity}</span>
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <BatchHoldersCell holders={batchHolders[b.id]} />
                      </td>
                      <td className="py-2.5 pr-3 text-slate-400">
                        {formatDateTimeDDMMYY(b.created_at)}
                      </td>
                      <td
                        className={`py-2.5 pr-3 font-semibold ${
                          soldOut ? 'text-slate-500' : expired ? 'text-rose-400' : 'text-emerald-400'
                        }`}
                      >
                        {soldOut ? 'Sold out' : ms == null ? '—' : fmtBatchLeft(ms)}
                      </td>
                      <td className="py-2.5 text-right">
                        <button
                          type="button"
                          onClick={() => (editId === b.id ? setEditId(null) : openEdit(b))}
                          className="rounded-md bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                        >
                          {editId === b.id ? 'Close' : 'Edit'}
                        </button>
                      </td>
                    </tr>
                    {editId === b.id && (
                      <tr>
                        <td colSpan={7} className="pb-3">
                          <form
                            onSubmit={submitEdit}
                            className="space-y-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3"
                          >
                            <div>
                              <label className="mb-1 block text-xs text-slate-400">Quantity</label>
                              <input
                                type="number"
                                min="1"
                                value={editForm.quantity}
                                onChange={(e) => setEditForm({ ...editForm, quantity: e.target.value })}
                                className="dashboard-input"
                              />
                            </div>
                            <WheelDateTime
                              label="Stock start (clock)"
                              value={editForm.when}
                              max={batchClockMax()}
                              onChange={(dt) => setEditForm({ ...editForm, when: dt })}
                            />
                            {editErr && <p className="text-sm font-semibold text-rose-400">{editErr}</p>}
                            <div className="flex gap-2">
                              <button
                                type="submit"
                                disabled={editBusy}
                                className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-[#fbf3d4] hover:bg-emerald-500 disabled:opacity-50"
                              >
                                {editBusy ? '…' : 'Save'}
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditId(null)}
                                className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-300 hover:bg-slate-700"
                              >
                                Cancel
                              </button>
                            </div>
                          </form>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}

export default function CentralStock({ embedded = false }) {
  const { isDemo } = useAuth()

  const [shelf, setShelf] = useState({ multigrain: 3, plain: 6 })
  const [batches, setBatches] = useState([])
  const [batchHolders, setBatchHolders] = useState({})
  const [summaryKey, setSummaryKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [filter, setFilter] = useState('all')
  // Which of the four lifecycle tabs is active. Internal keys mirror the
  // CentralStockSummary lifecycle map so the accounting is identical.
  const [stockTab, setStockTab] = useState('at_hand') // at_hand|dispatched|sold_out|expired

  // Shelf-life edit
  const [shelfEdit, setShelfEdit] = useState(null) // variant key or null
  const [shelfValue, setShelfValue] = useState('')
  const [shelfBusy, setShelfBusy] = useState(false)
  const [shelfErr, setShelfErr] = useState(null)

  // Create batch (when = the batch-start clock; defaults to now)
  const [createForm, setCreateForm] = useState({ variant: 'multigrain', quantity: '', when: new Date() })
  const [createBusy, setCreateBusy] = useState(false)
  const [createErr, setCreateErr] = useState(null)

  // Edit batch
  const [editId, setEditId] = useState(null)
  const [editForm, setEditForm] = useState({ quantity: '', when: new Date() })
  const [editBusy, setEditBusy] = useState(false)
  const [editErr, setEditErr] = useState(null)

  const tickRef = useRef(null)
  const pollRef = useRef(null)

  // Per-batch lifecycle classification — mirrors CentralStockSummary math:
  //   held = Σ holders[batch.id].units
  //   sold = max(0, qty − qty_remaining − held)
  //   isExpired = expiry_at ≤ now
  // A single batch can appear on MULTIPLE tabs (e.g. it still has at_hand
  // units AND some sold units) — units are what's counted, not batches.
  const classifyBatch = (b, holders, nowMs) => {
    const rem = Number(b.quantity_remaining || 0)
    const qty = Number(b.quantity || 0)
    const held = (holders?.[b.id] || []).reduce((s, h) => s + Number(h.units || 0), 0)
    const sold = Math.max(0, qty - rem - held)
    const expMs = b.expiry_at ? new Date(b.expiry_at).getTime() : null
    const isExpired = expMs != null && expMs <= nowMs
    return {
      at_hand: isExpired ? 0 : rem,
      dispatched: isExpired ? 0 : held,
      sold_out: sold,
      expired: isExpired ? rem + held : 0,
      isExpired,
      held,
      sold,
      rem,
    }
  }

  const load = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true)
    else setLoading(true)
    try {
      const [s, b, holders] = await Promise.all([getShelfLife(), listBatches(), getBatchHolders()])
      setShelf(s)
      setBatches(b)
      setBatchHolders(holders)
      setSummaryKey((k) => k + 1)
    } catch (e) {
      console.warn('Central stock load failed:', e.message)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    if (isDemo) {
      setLoading(false)
      return
    }
    load()
    // Tick the countdown every second (no DB hit); refetch every 60s.
    tickRef.current = setInterval(() => setNow(Date.now()), 1000)
    pollRef.current = setInterval(() => load(true), 60000)
    return () => {
      clearInterval(tickRef.current)
      clearInterval(pollRef.current)
    }
  }, [isDemo])

  const visibleBatches = batches.filter((b) => filter === 'all' || b.variant === filter)

  // ---------------------------------------------------------------------------
  // Four-lifecycle tab totals (identity per batch: qty = qty_remaining + held + sold).
  // Each tab shows the batches whose units contribute to that stage.
  //   • at_hand    non-expired batches with qty_remaining > 0
  //   • dispatched non-expired batches with held > 0
  //   • sold_out   any batch with sold > 0
  //   • expired    expired batches with (qty_remaining + held) > 0
  // A batch can appear on more than one tab; units are what's counted.
  // ---------------------------------------------------------------------------
  const classifiedVisible = visibleBatches.map((b) => ({
    b,
    life: classifyBatch(b, batchHolders, now),
  }))
  const tabTotals = classifiedVisible.reduce(
    (acc, { life }) => {
      acc.at_hand    += life.at_hand
      acc.dispatched += life.dispatched
      acc.sold_out   += life.sold_out
      acc.expired    += life.expired
      return acc
    },
    { at_hand: 0, dispatched: 0, sold_out: 0, expired: 0 },
  )

  // FIFO ordering per tab. At-hand + dispatched preserve created_at ASC from
  // the view. Expired is oldest-expired first. Sold-out uses created_at ASC.
  const tabBatches = {
    at_hand: classifiedVisible.filter((r) => !r.life.isExpired && r.life.at_hand > 0),
    dispatched: classifiedVisible.filter((r) => !r.life.isExpired && r.life.dispatched > 0),
    sold_out: classifiedVisible.filter((r) => r.life.sold_out > 0),
    expired: classifiedVisible
      .filter((r) => r.life.isExpired && (r.life.at_hand + r.life.dispatched + r.life.expired) > 0)
      .slice()
      .sort(
        (x, y) =>
          new Date(x.b.expiry_at).getTime() - new Date(y.b.expiry_at).getTime(),
      ),
  }

  const TAB_META = {
    at_hand:    { label: 'Available Stock at Hand', dotCls: 'bg-emerald-400', countCls: 'text-emerald-300', caption: 'Central, non-expired · ready to assign', emptyText: 'No stock at hand.' },
    dispatched: { label: 'Dispatched',              dotCls: 'bg-amber-400',   countCls: 'text-amber-300',   caption: 'With agents / partners · non-expired, unsold', emptyText: 'Nothing dispatched right now.' },
    sold_out:   { label: 'Sold Out',                dotCls: 'bg-slate-400',   countCls: 'text-slate-200',   caption: 'Sold through to end customers · all-time',       emptyText: 'No units sold yet.' },
    expired:    { label: 'Expired',                 dotCls: 'bg-rose-400',    countCls: 'text-rose-300',    caption: 'Past expiry · still-unsold units (central + held)', emptyText: 'No expired units.' },
  }

  // --- handlers ---
  const openShelf = (variant) => {
    setShelfEdit(variant)
    setShelfValue(String(shelf[variant] ?? ''))
    setShelfErr(null)
  }

  const submitShelf = async (e) => {
    e.preventDefault()
    setShelfErr(null)
    const days = parseInt(shelfValue, 10)
    if (Number.isNaN(days) || days < 1) { setShelfErr('Enter at least 1 day.'); return }
    setShelfBusy(true)
    try {
      await updateShelfLife({ variant: shelfEdit, days })
      setShelfEdit(null)
      await load(true)
    } catch (e2) {
      setShelfErr(e2.message)
    } finally {
      setShelfBusy(false)
    }
  }

  const submitCreate = async (e) => {
    e.preventDefault()
    setCreateErr(null)
    const quantity = parseInt(createForm.quantity, 10)
    if (Number.isNaN(quantity) || quantity <= 0) { setCreateErr('Enter a quantity (1 or more).'); return }
    if (createForm.when instanceof Date && createForm.when.getTime() > batchClockMax().getTime()) {
      setCreateErr('Stock start can’t be in the future (max: one hour from now).'); return
    }
    setCreateBusy(true)
    try {
      await createBatch({
        variant: createForm.variant,
        quantity,
        createdAt: createForm.when instanceof Date ? createForm.when.toISOString() : null,
      })
      setCreateForm({ variant: createForm.variant, quantity: '', when: new Date() })
      await load(true)
    } catch (e2) {
      setCreateErr(e2.message)
    } finally {
      setCreateBusy(false)
    }
  }

  const openEdit = (b) => {
    setEditId(b.id)
    const when = b.created_at ? new Date(b.created_at) : new Date()
    setEditForm({ quantity: String(b.quantity), when: Number.isNaN(when.getTime()) ? new Date() : when })
    setEditErr(null)
  }

  const submitEdit = async (e) => {
    e.preventDefault()
    setEditErr(null)
    const quantity = parseInt(editForm.quantity, 10)
    if (Number.isNaN(quantity) || quantity <= 0) { setEditErr('Enter a quantity (1 or more).'); return }
    if (editForm.when instanceof Date && editForm.when.getTime() > batchClockMax().getTime()) {
      setEditErr('Stock start can’t be in the future (max: one hour from now).'); return
    }
    setEditBusy(true)
    try {
      await editBatch({
        batchId: editId,
        quantity,
        createdAt: editForm.when instanceof Date ? editForm.when.toISOString() : null,
      })
      setEditId(null)
      await load(true)
    } catch (e2) {
      setEditErr(e2.message)
    } finally {
      setEditBusy(false)
    }
  }

  return (
    <div className={embedded ? '' : 'dashboard-page'}>
      {embedded ? (
        <div className="mb-4 flex justify-end">
          <RefreshButton onRefresh={() => load(true)} loading={refreshing} />
        </div>
      ) : (
        <div className="dashboard-page-header">
          <div className="min-w-0">
            <h1 className="dashboard-title">Stock</h1>
            <p className="dashboard-subtitle hidden truncate sm:block">
              Production stock entries with a live shelf-life countdown. Oldest first (FIFO).
            </p>
          </div>
          <RefreshButton onRefresh={() => load(true)} loading={refreshing} />
        </div>
      )}

      {isDemo ? (
        <div className={CARD}>
          <p className="text-sm text-slate-400">Central stock is not available in demo mode.</p>
        </div>
      ) : loading ? (
        <div className={CARD}>
          <p className="text-sm text-slate-400">Loading…</p>
        </div>
      ) : (
        <>
          {/* Central stock — available per edition + total (same figure as Assign) */}
          <CentralStockSummary refreshKey={summaryKey} />

          {/* 1. New stock entry */}
          <div className={CARD}>
            <h2 className="mb-4 text-lg font-semibold text-slate-100">New stock entry</h2>
            <form onSubmit={submitCreate} className="space-y-3">
              <select
                value={createForm.variant}
                onChange={(e) => setCreateForm({ ...createForm, variant: e.target.value })}
                className="dashboard-select"
              >
                <option value="multigrain">{VARIANTS.multigrain.short}</option>
                <option value="plain">{VARIANTS.plain.short}</option>
              </select>
              <input
                type="number"
                min="1"
                value={createForm.quantity}
                onChange={(e) => setCreateForm({ ...createForm, quantity: e.target.value })}
                className="dashboard-input"
                placeholder="Quantity"
              />
              <WheelDateTime
                label="Stock start (clock)"
                value={createForm.when}
                max={batchClockMax()}
                onChange={(dt) => setCreateForm({ ...createForm, when: dt })}
              />
              {createErr && <p className="text-sm font-semibold text-rose-400">{createErr}</p>}
              <button type="submit" disabled={createBusy} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-[#fbf3d4] hover:bg-emerald-500 disabled:opacity-50">
                {createBusy ? '…' : 'Create stock entry'}
              </button>
            </form>
          </div>

          {/* 2. Shelf-life settings */}
          <div className={CARD}>
            <h2 className="mb-4 text-lg font-semibold text-slate-100">Shelf life</h2>
            <div className="grid grid-cols-2 gap-3">
              {VARIANT_KEYS.map((v) => (
                <div key={v} className="rounded-xl border border-slate-800 bg-slate-950/40 px-4 py-4">
                  <p className="text-xs uppercase tracking-wide text-slate-400">{VARIANTS[v]?.short || v}</p>
                  <p className="mt-1 font-display text-3xl font-bold text-slate-100">
                    {shelf[v]} <span className="text-base font-normal text-slate-500">day{shelf[v] === 1 ? '' : 's'}</span>
                  </p>
                  <button
                    type="button"
                    onClick={() => openShelf(v)}
                    className="mt-3 rounded-lg bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    Edit
                  </button>
                </div>
              ))}
            </div>

            {shelfEdit && (
              <form onSubmit={submitShelf} className="mt-4 space-y-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                <p className="text-sm font-semibold text-slate-200">
                  Shelf life — {VARIANTS[shelfEdit]?.short || shelfEdit}
                </p>
                <input
                  type="number"
                  min="1"
                  value={shelfValue}
                  onChange={(e) => setShelfValue(e.target.value)}
                  className="dashboard-input"
                  placeholder="Days"
                />
                <p className="text-xs text-slate-500">Changing this recomputes every {VARIANTS[shelfEdit]?.short || shelfEdit} stock entry&apos;s expiry.</p>
                {shelfErr && <p className="text-sm font-semibold text-rose-400">{shelfErr}</p>}
                <div className="flex gap-2">
                  <button type="submit" disabled={shelfBusy} className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-[#fbf3d4] hover:bg-emerald-500 disabled:opacity-50">
                    {shelfBusy ? '…' : 'Save'}
                  </button>
                  <button type="button" onClick={() => setShelfEdit(null)} className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-300 hover:bg-slate-700">
                    Cancel
                  </button>
                </div>
              </form>
            )}
          </div>

          {/* 3. Stock entries — four lifecycle TABS. Identity closes per batch
              (qty = qty_remaining + held + sold) so the tab totals reconcile
              to lifetime quantity, verified in SQL. "Assigned to" lists who
              currently holds unsold units from a batch. */}
          <div className={CARD}>
            <div className="mb-3 flex items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-slate-100">Stock</h2>
                <p className="mt-0.5 text-xs text-slate-500">
                  Four lifecycle tabs — units reconcile per-edition against lifetime quantity
                </p>
              </div>
              <div className="flex flex-shrink-0 gap-1">
                {['all', 'multigrain', 'plain'].map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                      filter === f ? 'bg-emerald-600 text-[#fbf3d4]' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {f === 'all' ? 'All' : VARIANTS[f]?.short || f}
                  </button>
                ))}
              </div>
            </div>

            {/* Tab bar — each button shows its lifecycle unit total.
                Underlying quantity_remaining is untouched by tab switch. */}
            <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
              {['at_hand', 'dispatched', 'sold_out', 'expired'].map((k) => {
                const meta = TAB_META[k]
                const active = stockTab === k
                return (
                  <button
                    key={k}
                    type="button"
                    onClick={() => setStockTab(k)}
                    aria-pressed={active}
                    className={`rounded-lg border px-3 py-2 text-left transition-colors ${
                      active
                        ? 'border-emerald-500/40 bg-emerald-500/10'
                        : 'border-slate-800 bg-slate-950/40 hover:bg-slate-900'
                    }`}
                  >
                    <div className="flex items-center gap-2">
                      <span className={`h-2 w-2 rounded-full ${meta.dotCls}`} />
                      <p className="truncate text-[11px] font-semibold uppercase tracking-wide text-slate-200">
                        {meta.label}
                      </p>
                    </div>
                    <p className={`mt-0.5 font-display text-2xl font-bold tabular-nums ${meta.countCls}`}>
                      {tabTotals[k]}
                      <span className="ml-1 text-xs font-normal text-slate-500">unit{tabTotals[k] === 1 ? '' : 's'}</span>
                    </p>
                  </button>
                )
              })}
            </div>

            {visibleBatches.length === 0 ? (
              <p className="text-sm text-slate-400">No stock entries yet.</p>
            ) : (
              (() => {
                const meta = TAB_META[stockTab]
                const rows = tabBatches[stockTab]
                // Rebuild per-batch shape (attach the per-tab units so the
                // row shows the count that belongs to this tab, not
                // unconditional quantity_remaining).
                const batchesForTab = rows.map((r) => ({
                  ...r.b,
                  // For 'sold_out' the row's "Units" cell should show sold count
                  // rather than remaining. Keep quantity_remaining for other tabs.
                  _tabUnits: r.life[stockTab],
                }))
                const unitsTotal = tabTotals[stockTab]
                return renderBatchSection({
                  title: meta.label,
                  caption: meta.caption,
                  dotCls: meta.dotCls,
                  countCls: meta.countCls,
                  emptyText: meta.emptyText,
                  batches: batchesForTab,
                  unitsTotal,
                  isExpiredSection: stockTab === 'expired',
                  now,
                  batchHolders,
                  editId,
                  openEdit,
                  setEditId,
                  editForm,
                  setEditForm,
                  editBusy,
                  editErr,
                  submitEdit,
                })
              })()
            )}
          </div>
        </>
      )}
    </div>
  )
}
