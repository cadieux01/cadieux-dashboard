import { Fragment, useEffect, useRef, useState } from 'react'
import { useAuth } from '../context/AuthContext'
import { formatDateTimeDDMMYY, formatDateDDMMYY } from '../lib/date'
import RefreshButton from '../components/RefreshButton'
import WheelDateTime from '../components/WheelDateTime'
import { stockStartNote } from '../lib/stockStartNote'
import CentralStockSummary from '../components/CentralStockSummary'
import BatchHoldersCell from '../components/BatchHoldersCell'
import Modal from '../components/Modal'
import { getBatchHolders } from '../lib/batchHolders'
import { getPriceSettings, updatePriceSetting } from '../lib/priceSettings'
import {
  getShelfLife,
  updateShelfLife,
  listBatches,
  listArchivedBatches,
  listBatchesInRange,
  createBatch,
  editBatch,
  archiveBatch,
  unarchiveBatch,
  checkBatchReferences,
  fmtBatchLeft,
  VARIANT_KEYS,
} from '../lib/batches'
import {
  STOCK_VARIANTS,
  STOCK_VARIANT_KEYS,
  SHELF_LIFE_FALLBACK,
  stockVariantShort,
  formatShelfLife,
  toShelfDays,
} from '../lib/stockVariants'
import { demoCentralStock, demoBatchRow } from '../lib/demoCentralStock'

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
// SIX VARIANTS. Central stock holds the two breads plus burger buns and pizza
// bases (plain and multigrain of each) — see stockVariants.js for the catalogue
// and the verified CHECK constraints. Only BREAD can be assigned onward, so the
// Assign tab, Sell-for-Partner and every partner/agent screen stay on the two
// breads; the database rejects the rest.
//
// Shelf life is NUMERIC days, not integer days: multigrain is 2.5 (60 hours).
// Every countdown on this page is driven by the server's expiry_at column — a
// client-side created_at + N days would disagree with the database the moment
// an admin edits a shelf life, and would be wrong for the 2.5-day bread in any
// timezone where the two calculations straddle a DST boundary.
//
// NOTE: internal identifiers (batches, quantity_remaining, batch_id) unchanged
// to avoid churning DB/RPC/lib code. Display strings only.
// ============================================================================

const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'

// Escape user-supplied strings before injecting into the print HTML doc.
// The print doc is written into a fresh window via document.write, so any
// unescaped '&' / '<' / '>' / quote in a batch note could break layout or
// smuggle markup.
function htmlEscape(v) {
  if (v === null || v === undefined) return ''
  return String(v)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

// Build a standalone printable HTML document (self-contained CSS, no external
// deps) for the Stock print dialog. Deliberately not a React component — this
// string is written into a new tab via window.open() + document.write, so it
// needs to survive without the parent page's stylesheet.
function buildPrintDoc({ rangeLabel, includeArchived, rows, totalQty, totalRem }) {
  const now = new Date()
  const generated = `${now.toLocaleDateString()} ${now.toLocaleTimeString()}`
  const body = rows.length
    ? rows
        .map((r) => {
          const created = r.created_at ? new Date(r.created_at).toLocaleString() : '—'
          const expiry  = r.expiry_at  ? new Date(r.expiry_at).toLocaleString()  : '—'
          const status  = r.is_archived
            ? 'Archived'
            : (r.status || (r.is_expired ? 'Expired' : 'Active'))
          const editionLabel = r.variant_label || r.edition || r.variant || ''
          return `<tr class="${r.is_archived ? 'archived' : ''}">
            <td>#${htmlEscape(r.batch_number)}</td>
            <td>${htmlEscape(editionLabel)}</td>
            <td class="num">${htmlEscape(r.quantity)}</td>
            <td class="num">${htmlEscape(r.quantity_remaining)}</td>
            <td>${htmlEscape(created)}</td>
            <td>${htmlEscape(expiry)}</td>
            <td>${htmlEscape(status)}</td>
          </tr>`
        })
        .join('')
    : `<tr><td colspan="7" class="empty">No stock entries in this range.</td></tr>`

  return `<!doctype html>
<html><head><meta charset="utf-8">
<title>Stock — ${htmlEscape(rangeLabel)}</title>
<style>
  * { box-sizing: border-box; }
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
         color: #111; margin: 24px; }
  h1 { font-size: 20px; margin: 0 0 4px; }
  .meta { color: #555; font-size: 12px; margin-bottom: 16px; }
  table { width: 100%; border-collapse: collapse; font-size: 12px; }
  th, td { border: 1px solid #ccc; padding: 6px 8px; text-align: left; vertical-align: top; }
  th { background: #f5f5f5; font-weight: 600; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; }
  tr.archived td { background: #fef2f2; color: #666; }
  tfoot td { font-weight: 700; background: #fafafa; }
  .empty { text-align: center; color: #888; padding: 24px 8px; }
  @media print { body { margin: 12mm; } }
</style></head>
<body>
  <h1>Stock — ${htmlEscape(rangeLabel)}</h1>
  <p class="meta">
    Generated ${htmlEscape(generated)} · ${rows.length} entr${rows.length === 1 ? 'y' : 'ies'}
    · ${includeArchived ? 'Including archived' : 'Archived excluded'}
  </p>
  <table>
    <thead>
      <tr>
        <th>Stock #</th><th>Edition</th><th class="num">Quantity</th>
        <th class="num">Remaining</th><th>Created</th><th>Expiry</th><th>Status</th>
      </tr>
    </thead>
    <tbody>${body}</tbody>
    <tfoot>
      <tr>
        <td colspan="2">Totals</td>
        <td class="num">${totalQty}</td>
        <td class="num">${totalRem}</td>
        <td colspan="3"></td>
      </tr>
    </tfoot>
  </table>
</body></html>`
}

// There is NO upper (or lower) bound on a batch's start clock. This used to be
// an upper bound of "at most one hour ahead, never past the end of today",
// enforced twice: the picker greyed out later months/dates, and submitCreate /
// submitEdit refused anything past it.
//
// Raja wants no limits, and the database never had any: create_central_batch
// and edit_central_batch store p_created_at exactly as given (their only now()
// is `coalesce(p_created_at, now())`, the default for when none is passed), and
// central_stock_batches CHECKs only variant and quantity. The bound was a
// UI-only restriction on something the server is happy to store — backdating a
// batch somebody forgot to enter, or pre-entering one coming out of the oven.
//
// What remains is advisory: stockStartNote() returns one line when the chosen
// start is in the future or when its shelf life has already run out. It cannot
// block a submit, and the Create / Save buttons stay enabled either way.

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
  isAdmin,
  onArchiveClick,
  // Per-variant shelf life, for the picker's "already expired" note. Only
  // ever read — this section does not change shelf lives.
  shelf,
}) {
  // Archive is only offered on batches that are (a) untouched
  // (quantity_remaining === quantity) and (b) not in the Expired section
  // (expired batches are lifecycle-natural, not "created by mistake").
  const canOfferArchive = (b) =>
    isAdmin && !isExpiredSection && (b.quantity_remaining ?? 0) === (b.quantity ?? 0)
  return (
    <div>
      <div className="mb-2 flex items-center gap-2">
        <span className={`h-2 w-2 rounded-full ${dotCls}`} />
        <p className="text-sm font-semibold uppercase tracking-wide text-slate-200">{title}</p>
        <p className="text-sm text-slate-400">· {caption}</p>
        <span className={`ml-auto text-sm font-semibold tabular-nums ${countCls}`}>
          {batches.length} entr{batches.length === 1 ? 'y' : 'ies'} · {unitsTotal} unit
          {unitsTotal === 1 ? '' : 's'} remaining
        </span>
      </div>
      {batches.length === 0 ? (
        <p className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 text-sm text-slate-400">
          {emptyText}
        </p>
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[48rem] border-collapse text-sm">
            <thead>
              <tr className="border-b border-slate-800 text-left text-sm uppercase tracking-wide text-slate-400">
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
                        <span className="text-slate-400">/{b.quantity}</span>
                      </td>
                      <td className="py-2.5 pr-3 align-top">
                        <BatchHoldersCell holders={batchHolders[b.id]} />
                      </td>
                      <td className="py-2.5 pr-3 text-slate-400">
                        {formatDateTimeDDMMYY(b.created_at)}
                      </td>
                      <td
                        className={`py-2.5 pr-3 font-semibold ${
                          soldOut ? 'text-slate-400' : expired ? 'text-rose-400' : 'text-emerald-300'
                        }`}
                      >
                        {soldOut ? 'Sold out' : ms == null ? '—' : fmtBatchLeft(ms)}
                      </td>
                      <td className="py-2.5 text-right">
                        <div className="inline-flex items-center gap-1.5">
                          {canOfferArchive(b) && (
                            <button
                              type="button"
                              onClick={() => onArchiveClick(b)}
                              className="rounded-md border border-rose-500/40 bg-rose-500/10 px-2.5 py-1 text-sm font-semibold text-rose-200 hover:bg-rose-500/20"
                              title="Archive (only for stock created by mistake)"
                            >
                              Archive
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => (editId === b.id ? setEditId(null) : openEdit(b))}
                            className="rounded-md bg-slate-800 px-2.5 py-1 text-sm font-semibold text-slate-200 hover:bg-slate-700"
                          >
                            {editId === b.id ? 'Close' : 'Edit'}
                          </button>
                        </div>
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
                              <label className="mb-1 block text-sm text-slate-400">Quantity</label>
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
                              note={stockStartNote({
                                when: editForm.when,
                                shelfLifeDays: shelf?.[b.variant],
                              })?.text}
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
  const { isDemo, isAdmin } = useAuth()

  const [shelf, setShelf] = useState(SHELF_LIFE_FALLBACK)
  const [batches, setBatches] = useState([])
  const [archivedBatches, setArchivedBatches] = useState([])
  const [batchHolders, setBatchHolders] = useState({})
  const [summaryKey, setSummaryKey] = useState(0)
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [filter, setFilter] = useState('all')
  // Which of the four lifecycle tabs is active. Internal keys mirror the
  // CentralStockSummary lifecycle map so the accounting is identical.
  const [stockTab, setStockTab] = useState('at_hand') // at_hand|dispatched|sold_out|expired
  // Toggle: when true, hide the four lifecycle tabs and render the archived
  // stock list instead. Admin-only surface.
  const [showArchived, setShowArchived] = useState(false)

  // Archive confirm modal + state.
  const [archiveTarget, setArchiveTarget] = useState(null)   // batch row or null
  const [archiveReason, setArchiveReason] = useState('')
  const [archiveBusy, setArchiveBusy] = useState(false)
  const [archiveErr, setArchiveErr] = useState(null)
  const [archiveBlocked, setArchiveBlocked] = useState(null) // { tables, totalCount } | null
  const [archiveChecking, setArchiveChecking] = useState(false)
  const [archiveToast, setArchiveToast] = useState(null)

  // Unarchive confirm modal.
  const [unarchiveTarget, setUnarchiveTarget] = useState(null)
  const [unarchiveBusy, setUnarchiveBusy] = useState(false)
  const [unarchiveErr, setUnarchiveErr] = useState(null)

  // Print modal state.
  const [printOpen, setPrintOpen] = useState(false)
  const [printPreset, setPrintPreset] = useState('today') // today|month|custom
  const [printFrom, setPrintFrom] = useState('')
  const [printTo, setPrintTo] = useState('')
  const [printIncludeArchived, setPrintIncludeArchived] = useState(false)
  const [printBusy, setPrintBusy] = useState(false)
  const [printErr, setPrintErr] = useState(null)

  // Shelf-life edit
  const [shelfEdit, setShelfEdit] = useState(null) // variant key or null
  const [shelfValue, setShelfValue] = useState('')
  const [shelfBusy, setShelfBusy] = useState(false)
  const [shelfErr, setShelfErr] = useState(null)

  // Price settings (admin-only card). Mirrors the shelf-life edit flow with an
  // added confirmation step because a wrong unit price directly changes what
  // sellers charge on their next mount.
  const [priceSettings, setPriceSettings] = useState(null)
  const [priceEdit, setPriceEdit] = useState(null)      // variant key or null
  const [priceValue, setPriceValue] = useState('')
  const [priceConfirm, setPriceConfirm] = useState(false)
  const [priceBusy, setPriceBusy] = useState(false)
  const [priceErr, setPriceErr] = useState(null)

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

  // Demo fixtures, built ONCE per mount (useRef, not useState+effect) so the
  // expiry timestamps stay put while `now` ticks. Rebuilding them on each
  // render would move every expiry forward a second at a time and no batch
  // would ever reach its countdown.
  const demoRef = useRef(null)
  if (isDemo && demoRef.current === null) demoRef.current = demoCentralStock()
  const demoData = demoRef.current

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
    // Demo mode: serve the fixtures through the same setters the live path
    // uses, so every derivation below (classifyBatch, the four tab totals,
    // the FIFO ordering, the countdowns off expiry_at) runs unchanged. The
    // page used to render a single "not available in demo mode" line, which
    // left the whole screen unverifiable without a prod admin login.
    if (isDemo) {
      setShelf(demoData.shelf)
      setBatches(demoData.batches)
      setArchivedBatches(isAdmin ? demoData.archived : [])
      setBatchHolders(demoData.holders)
      setPriceSettings(null)
      setSummaryKey((k) => k + 1)
      setLoading(false)
      setRefreshing(false)
      return
    }
    try {
      const [s, b, arch, holders, ps] = await Promise.all([
        getShelfLife(),
        listBatches(),
        // Archived listing is admin-surface only; skip the fetch when the
        // user can't see it (non-admins would just get a permission denial).
        isAdmin ? listArchivedBatches() : Promise.resolve([]),
        getBatchHolders(),
        // Same gate for price settings — non-admins see current prices via
        // the RPCs' server-side fallback, they don't need the metadata card.
        isAdmin ? getPriceSettings() : Promise.resolve(null),
      ])
      setShelf(s)
      setBatches(b)
      setArchivedBatches(arch || [])
      setBatchHolders(holders)
      setPriceSettings(ps)
      setSummaryKey((k) => k + 1)
    } catch (e) {
      console.warn('Central stock load failed:', e.message)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    load()
    // Tick the countdown every second (no DB hit). Demo mode ticks too — the
    // countdown is the thing most worth watching, and the fixtures carry real
    // expiry_at timestamps — but it never polls, because there is nothing to
    // refetch.
    tickRef.current = setInterval(() => setNow(Date.now()), 1000)
    if (!isDemo) pollRef.current = setInterval(() => load(true), 60000)
    return () => {
      clearInterval(tickRef.current)
      clearInterval(pollRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isDemo, isAdmin])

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
    dispatched: { label: 'Dispatched',              dotCls: 'bg-amber-400',   countCls: 'text-amber-200',   caption: 'With agents / partners · non-expired, unsold', emptyText: 'Nothing dispatched right now.' },
    sold_out:   { label: 'Sold Out',                dotCls: 'bg-slate-400',   countCls: 'text-slate-200',   caption: 'Sold through to end customers · all-time',       emptyText: 'No units sold yet.' },
    expired:    { label: 'Expired',                 dotCls: 'bg-rose-400',    countCls: 'text-rose-200',    caption: 'Past expiry · still-unsold units (central + held)', emptyText: 'No expired units.' },
  }

  // --- handlers ---
  const openShelf = (variant) => {
    setShelfEdit(variant)
    // shelf[] holds real numbers (getShelfLife coerces the numeric string
    // PostgREST sends), so 2.5 prefills as "2.5" rather than "2.50".
    const current = toShelfDays(shelf[variant])
    setShelfValue(current === null ? '' : String(current))
    setShelfErr(null)
  }

  const submitShelf = async (e) => {
    e.preventDefault()
    setShelfErr(null)
    // This WAS parseInt(shelfValue, 10). parseInt('2.5') is 2 — typing the
    // multigrain shelf life would have silently saved 2 days instead of 2.5,
    // with no error and no visible difference until a batch expired 12 hours
    // early. p_days is numeric; read the whole number.
    const days = toShelfDays(shelfValue)
    if (days === null || days <= 0) {
      setShelfErr('Enter a positive number of days — decimals allowed (e.g. 2.5).')
      return
    }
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

  // Price-edit flow: first Save asks for confirmation (unit-price changes
  // immediately affect what sellers charge on their next mount); second
  // confirms and writes. Cancel resets both edit + confirm state.
  const openPrice = (variant) => {
    setPriceEdit(variant)
    setPriceValue(String(priceSettings?.[variant]?.unit_price ?? ''))
    setPriceConfirm(false)
    setPriceErr(null)
  }

  const closePrice = () => {
    setPriceEdit(null)
    setPriceConfirm(false)
    setPriceErr(null)
  }

  const submitPrice = async (e) => {
    e.preventDefault()
    setPriceErr(null)
    const next = Number(priceValue)
    if (!Number.isFinite(next) || next <= 0) { setPriceErr('Enter a price greater than 0.'); return }
    // Two-step: first submit surfaces the confirmation banner, second submit
    // (with priceConfirm already true) actually writes.
    if (!priceConfirm) { setPriceConfirm(true); return }
    setPriceBusy(true)
    try {
      const previousPrice = priceSettings?.[priceEdit]?.unit_price ?? null
      await updatePriceSetting({ variant: priceEdit, unitPrice: next, previousPrice })
      closePrice()
      await load(true)
    } catch (e2) {
      setPriceErr(e2.message)
    } finally {
      setPriceBusy(false)
    }
  }

  const submitCreate = async (e) => {
    e.preventDefault()
    setCreateErr(null)
    const quantity = parseInt(createForm.quantity, 10)
    if (Number.isNaN(quantity) || quantity <= 0) { setCreateErr('Enter a quantity (1 or more).'); return }
    // Demo mode writes to the in-memory fixtures instead of calling the RPC,
    // so the unlimited picker is exercisable end to end without a prod admin
    // login. Same row shape, same server-equivalent expiry arithmetic — the
    // new row then flows through classifyBatch and the tab totals unchanged.
    if (isDemo) {
      const rows = demoRef.current.batches
      const nextNumber = rows.reduce((mx, b) => Math.max(mx, Number(b.batch_number) || 0), 0) + 1
      demoRef.current.batches = [
        ...rows,
        demoBatchRow({
          batchNumber: nextNumber,
          variant: createForm.variant,
          quantity,
          createdAt: createForm.when instanceof Date ? createForm.when : new Date(),
          shelfDays: shelf[createForm.variant],
        }),
      ].sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      setCreateForm({ variant: createForm.variant, quantity: '', when: new Date() })
      await load(true)
      return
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
    if (isDemo) {
      const target = demoRef.current.batches.find((b) => b.id === editId)
      if (target) {
        // Re-derive expiry_at from the new start, which is what the server's
        // trg_set_batch_expiry does on update, and keep the units already
        // consumed so the lifecycle identity still closes.
        const consumed = Number(target.quantity || 0) - Number(target.quantity_remaining || 0)
        const rebuilt = demoBatchRow({
          batchNumber: target.batch_number,
          variant: target.variant,
          quantity,
          createdAt: editForm.when instanceof Date ? editForm.when : new Date(target.created_at),
          shelfDays: shelf[target.variant],
        })
        demoRef.current.batches = demoRef.current.batches
          .map((b) => (b.id === editId
            ? { ...b, ...rebuilt, id: b.id, quantity_remaining: Math.max(0, quantity - consumed) }
            : b))
          .sort((a, b) => new Date(a.created_at) - new Date(b.created_at))
      }
      setEditId(null)
      await load(true)
      return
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

  // --- Archive handlers ------------------------------------------------------
  // Two-step UX: clicking Archive opens the modal AND kicks off a
  // reference-count query. If any of the 5 batch_id-bearing tables has a
  // row, we surface "blocked" instead of the confirm form. On confirm we
  // call archiveBatch, which re-runs the same guard server-side (defence in
  // depth) and only then flips archived_at.
  const openArchive = async (b) => {
    if (!isAdmin) return
    setArchiveTarget(b)
    setArchiveReason('')
    setArchiveErr(null)
    setArchiveBlocked(null)
    setArchiveChecking(true)
    try {
      const refs = await checkBatchReferences(b.id)
      if (refs.blocked) setArchiveBlocked(refs)
    } catch (e2) {
      setArchiveErr(e2.message)
    } finally {
      setArchiveChecking(false)
    }
  }

  const closeArchive = () => {
    if (archiveBusy) return
    setArchiveTarget(null)
    setArchiveReason('')
    setArchiveErr(null)
    setArchiveBlocked(null)
  }

  const submitArchive = async () => {
    if (!archiveTarget || archiveBlocked) return
    setArchiveBusy(true)
    setArchiveErr(null)
    try {
      await archiveBatch({ batchId: archiveTarget.id, reason: archiveReason })
      setArchiveToast(`Archived stock #${archiveTarget.batch_number}.`)
      setTimeout(() => setArchiveToast(null), 3000)
      closeArchive()
      await load(true)
    } catch (e2) {
      setArchiveErr(e2.message || 'Archive failed.')
    } finally {
      setArchiveBusy(false)
    }
  }

  const openUnarchive = (b) => {
    if (!isAdmin) return
    setUnarchiveTarget(b)
    setUnarchiveErr(null)
  }

  const closeUnarchive = () => {
    if (unarchiveBusy) return
    setUnarchiveTarget(null)
    setUnarchiveErr(null)
  }

  const submitUnarchive = async () => {
    if (!unarchiveTarget) return
    setUnarchiveBusy(true)
    setUnarchiveErr(null)
    try {
      await unarchiveBatch({ batchId: unarchiveTarget.id })
      setArchiveToast(`Unarchived stock #${unarchiveTarget.batch_number}.`)
      setTimeout(() => setArchiveToast(null), 3000)
      closeUnarchive()
      await load(true)
    } catch (e2) {
      setUnarchiveErr(e2.message || 'Unarchive failed.')
    } finally {
      setUnarchiveBusy(false)
    }
  }

  // --- Print handlers --------------------------------------------------------
  // Resolves the selected preset to an [fromISO, toISO] window that covers the
  // whole calendar day at each end (00:00 start, 23:59:59.999 end).
  const printRange = () => {
    const now = new Date()
    if (printPreset === 'today') {
      const start = new Date(now); start.setHours(0, 0, 0, 0)
      const end   = new Date(now); end.setHours(23, 59, 59, 999)
      return { fromISO: start.toISOString(), toISO: end.toISOString(),
               label: formatDateDDMMYY(start) }
    }
    if (printPreset === 'month') {
      const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
      const end   = new Date(now.getFullYear(), now.getMonth() + 1, 0, 23, 59, 59, 999)
      return { fromISO: start.toISOString(), toISO: end.toISOString(),
               label: `${formatDateDDMMYY(start)} – ${formatDateDDMMYY(end)}` }
    }
    // custom
    if (!printFrom || !printTo) return null
    const start = new Date(`${printFrom}T00:00:00`)
    const end   = new Date(`${printTo}T23:59:59.999`)
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null
    if (start > end) return null
    return { fromISO: start.toISOString(), toISO: end.toISOString(),
             label: `${formatDateDDMMYY(start)} – ${formatDateDDMMYY(end)}` }
  }

  // Build a self-contained printable HTML doc, open in a new tab, call
  // window.print(). No print library needed; the source page keeps rendering
  // untouched. Matches the "totals row + selected range header" spec.
  const submitPrint = async () => {
    setPrintErr(null)
    const range = printRange()
    if (!range) { setPrintErr('Pick a valid date range.'); return }
    setPrintBusy(true)
    try {
      const rows = await listBatchesInRange({
        fromISO: range.fromISO,
        toISO: range.toISO,
        includeArchived: printIncludeArchived,
      })
      const totalQty = rows.reduce((s, r) => s + (r.quantity || 0), 0)
      const totalRem = rows.reduce((s, r) => s + (r.quantity_remaining || 0), 0)
      const html = buildPrintDoc({
        rangeLabel: range.label,
        includeArchived: printIncludeArchived,
        rows,
        totalQty,
        totalRem,
      })
      const w = window.open('', '_blank', 'width=900,height=700')
      if (!w) { setPrintErr('Pop-up blocked — allow pop-ups and try again.'); return }
      w.document.open()
      w.document.write(html)
      w.document.close()
      // Give the browser a tick to lay out before triggering print.
      w.onload = () => { w.focus(); w.print() }
      setPrintOpen(false)
    } catch (e2) {
      setPrintErr(e2.message || 'Print failed.')
    } finally {
      setPrintBusy(false)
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

      {loading ? (
        <div className={CARD}>
          <p className="text-sm text-slate-400">Loading…</p>
        </div>
      ) : (
        <>
          {/* Central stock — per variant + total, all six. The copy embedded
              in the Assign tab keeps its bread-only default, because only
              bread can be assigned. */}
          <CentralStockSummary
            refreshKey={summaryKey}
            variants={STOCK_VARIANT_KEYS}
            pool={isDemo ? demoData.pool : undefined}
            lifecycleData={
              isDemo
                ? {
                    batches: demoData.batches,
                    sales: demoData.sales,
                    holdersByBatch: demoData.holders,
                  }
                : undefined
            }
          />

          {/* 1. New stock entry */}
          <div className={CARD}>
            <h2 className="mb-4 text-lg font-semibold text-slate-100">New stock entry</h2>
            <form onSubmit={submitCreate} className="space-y-3">
              <select
                value={createForm.variant}
                onChange={(e) => setCreateForm({ ...createForm, variant: e.target.value })}
                className="dashboard-select"
              >
                {/* All six central-stock variants, by shop name. The option
                    VALUE is the database key — 'plain' is shown as "Protein
                    Rich Bread" but is still sent as 'plain'. */}
                {STOCK_VARIANTS.map((v) => (
                  <option key={v.key} value={v.key}>{v.name}</option>
                ))}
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
                note={stockStartNote({
                  when: createForm.when,
                  shelfLifeDays: shelf[createForm.variant],
                })?.text}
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
            {/* One tile per variant. Stacked at 390px, two up from `sm`,
                three from `lg` — six tiles in a fixed 2-column grid pushed
                the page past a phone's width. */}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {STOCK_VARIANTS.map(({ key: v, name }) => (
                <div key={v} className="rounded-xl border border-slate-800 bg-slate-950/40 px-4 py-4">
                  <p className="text-sm uppercase tracking-wide text-slate-400">{name}</p>
                  {/* formatShelfLife renders a fractional day in HOURS:
                      multigrain's 2.5 reads "60 hours", never "2.5 days". */}
                  <p className="mt-1 font-display text-3xl font-bold text-slate-100">
                    {formatShelfLife(shelf[v])}
                  </p>
                  <button
                    type="button"
                    onClick={() => openShelf(v)}
                    className="mt-3 rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-700"
                  >
                    Edit
                  </button>
                </div>
              ))}
            </div>

            {shelfEdit && (
              <form onSubmit={submitShelf} className="mt-4 space-y-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                <p className="text-sm font-semibold text-slate-200">
                  Shelf life — {stockVariantShort(shelfEdit)}
                </p>
                {/* step=0.5 and a fractional min: update_shelf_life takes
                    p_days NUMERIC, and 2.5 days (60 hours) is a real setting.
                    A number input with the default step=1 rejects 2.5 in the
                    browser before the handler ever sees it. */}
                <input
                  type="number"
                  min="0.5"
                  step="0.5"
                  inputMode="decimal"
                  value={shelfValue}
                  onChange={(e) => setShelfValue(e.target.value)}
                  className="dashboard-input"
                  placeholder="Days (e.g. 2.5)"
                />
                <p className="text-sm text-slate-400">
                  Days — decimals allowed. 2.5 = 60 hours.
                  {toShelfDays(shelfValue) !== null && toShelfDays(shelfValue) > 0 && (
                    <> Saving {formatShelfLife(toShelfDays(shelfValue))}.</>
                  )}
                </p>
                <p className="text-sm text-slate-400">Changing this recomputes every {stockVariantShort(shelfEdit)} stock entry&apos;s expiry.</p>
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

          {/* 2b. Unit price settings (admin-only). Mirrors the shelf-life card:
              per-variant tile showing current price + who last edited + when,
              with an inline confirm-then-save edit form. RLS restricts UPDATE
              to admin; UI mirrors that gate by only rendering for isAdmin.
              Audit trail is written inside updatePriceSetting. */}
          {isAdmin && priceSettings && (
            <div className={CARD}>
              <div className="mb-4 flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                  <h2 className="text-lg font-semibold text-slate-100">Unit price</h2>
                  <p className="mt-0.5 text-sm text-slate-400">
                    Price shown on sell forms and charged when a sale is recorded. Changes take effect on the next form mount.
                  </p>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                {VARIANT_KEYS.map((v) => {
                  const row = priceSettings[v]
                  return (
                    <div key={v} className="rounded-xl border border-slate-800 bg-slate-950/40 px-4 py-4">
                      <p className="text-sm uppercase tracking-wide text-slate-400">{stockVariantShort(v)}</p>
                      <p className="mt-1 font-display text-3xl font-bold text-slate-100">
                        ₹{row?.unit_price} <span className="text-base font-normal text-slate-400">/ unit</span>
                      </p>
                      <p className="mt-1 text-sm text-slate-400">
                        {row?.updated_at
                          ? `Updated ${formatDateTimeDDMMYY(row.updated_at)}${row.updated_by_name ? ` by ${row.updated_by_name}` : ''}`
                          : 'Never edited (default)'}
                      </p>
                      <button
                        type="button"
                        onClick={() => openPrice(v)}
                        className="mt-3 rounded-lg bg-slate-800 px-3 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-700"
                      >
                        Edit
                      </button>
                    </div>
                  )
                })}
              </div>

              {priceEdit && (
                <form onSubmit={submitPrice} className="mt-4 space-y-3 rounded-lg border border-slate-800 bg-slate-950/40 p-3">
                  <p className="text-sm font-semibold text-slate-200">
                    Unit price — {stockVariantShort(priceEdit)}
                  </p>
                  <div className="flex items-center gap-2">
                    <span className="text-sm text-slate-400">₹</span>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      value={priceValue}
                      onChange={(e) => { setPriceValue(e.target.value); setPriceConfirm(false) }}
                      className="dashboard-input"
                      placeholder="Unit price (₹)"
                    />
                  </div>
                  <p className="text-sm text-slate-400">
                    Current: ₹{priceSettings[priceEdit]?.unit_price ?? '—'}. Every open sell form keeps its already-loaded price for that session; new mounts pick up the new price.
                  </p>
                  {priceConfirm && !priceErr && (
                    <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm font-semibold text-amber-700">
                      Confirm: set {stockVariantShort(priceEdit)} price to ₹{Number(priceValue) || 0}
                      {priceSettings[priceEdit]?.unit_price != null ? ` (was ₹${priceSettings[priceEdit].unit_price})` : ''}? Click Save again to apply.
                    </p>
                  )}
                  {priceErr && <p className="text-sm font-semibold text-rose-400">{priceErr}</p>}
                  <div className="flex gap-2">
                    <button
                      type="submit"
                      disabled={priceBusy}
                      className={`rounded-lg px-3 py-2 text-sm font-medium text-[#fbf3d4] disabled:opacity-50 ${
                        priceConfirm ? 'bg-amber-600 hover:bg-amber-500' : 'bg-emerald-600 hover:bg-emerald-500'
                      }`}
                    >
                      {priceBusy ? '…' : priceConfirm ? 'Confirm & save' : 'Save'}
                    </button>
                    <button
                      type="button"
                      onClick={closePrice}
                      className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-300 hover:bg-slate-700"
                    >
                      Cancel
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* 3. Stock entries — four lifecycle TABS. Identity closes per batch
              (qty = qty_remaining + held + sold) so the tab totals reconcile
              to lifetime quantity, verified in SQL. "Assigned to" lists who
              currently holds unsold units from a batch. */}
          <div className={CARD}>
            <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <h2 className="text-lg font-semibold text-slate-100">
                  {showArchived ? 'Archived stock' : 'Stock'}
                </h2>
                <p className="mt-0.5 text-sm text-slate-400">
                  {showArchived
                    ? 'Entries removed from circulation (created by mistake). Not counted in At Hand / Dispatched / Sold Out / Expired.'
                    : 'Four lifecycle tabs — units reconcile per-edition against lifetime quantity'}
                </p>
              </div>
              <div className="flex flex-shrink-0 flex-wrap items-center gap-1.5">
                {!showArchived && ['all', ...STOCK_VARIANT_KEYS].map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => setFilter(f)}
                    className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                      filter === f ? 'bg-emerald-600 text-[#fbf3d4]' : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                    }`}
                  >
                    {f === 'all' ? 'All' : stockVariantShort(f)}
                  </button>
                ))}
                <button
                  type="button"
                  onClick={() => setPrintOpen(true)}
                  className="rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-sm font-semibold text-slate-200 hover:bg-slate-800"
                >
                  Print
                </button>
                {isAdmin && (
                  <button
                    type="button"
                    onClick={() => setShowArchived((v) => !v)}
                    className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                      showArchived
                        ? 'bg-rose-600 text-[#fbf3d4] hover:bg-rose-500'
                        : 'border border-slate-700 bg-slate-900 text-slate-200 hover:bg-slate-800'
                    }`}
                  >
                    {showArchived ? `Back to active` : `Show archived (${archivedBatches.length})`}
                  </button>
                )}
              </div>
            </div>

            {showArchived ? (
              archivedBatches.length === 0 ? (
                <p className="rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2 text-sm text-slate-400">
                  No archived stock entries.
                </p>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full min-w-[48rem] border-collapse text-sm">
                    <thead>
                      <tr className="border-b border-slate-800 text-left text-sm uppercase tracking-wide text-slate-400">
                        <th className="py-2 pr-3 font-medium">Stock #</th>
                        <th className="py-2 pr-3 font-medium">Edition</th>
                        <th className="py-2 pr-3 font-medium">Quantity</th>
                        <th className="py-2 pr-3 font-medium">Archived at</th>
                        <th className="py-2 pr-3 font-medium">Archived by</th>
                        <th className="py-2 pr-3 font-medium">Reason</th>
                        <th className="py-2 font-medium text-right">Action</th>
                      </tr>
                    </thead>
                    <tbody>
                      {archivedBatches.map((b) => (
                        <tr key={b.id} className="border-b border-slate-800/70">
                          <td className="py-2.5 pr-3 font-medium text-slate-100">#{b.batch_number}</td>
                          <td className="py-2.5 pr-3 text-slate-300">{b.variant_label || stockVariantShort(b.variant)}</td>
                          <td className="py-2.5 pr-3 text-slate-300">{b.quantity}</td>
                          <td className="py-2.5 pr-3 text-slate-400">
                            {b.archived_at ? formatDateTimeDDMMYY(b.archived_at) : '—'}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-400">
                            {b.archived_by_name || (b.archived_by ? b.archived_by.slice(0, 8) : '—')}
                          </td>
                          <td className="py-2.5 pr-3 text-slate-400">
                            {b.archive_reason || <span className="text-slate-400">—</span>}
                          </td>
                          <td className="py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => openUnarchive(b)}
                              className="rounded-md border border-emerald-500/40 bg-emerald-500/10 px-2.5 py-1 text-sm font-semibold text-emerald-600 hover:bg-emerald-500/20"
                            >
                              Unarchive
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )
            ) : (
              <>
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
                      <p className="truncate text-sm font-semibold uppercase tracking-wide text-slate-200">
                        {meta.label}
                      </p>
                    </div>
                    <p className={`mt-0.5 font-display text-2xl font-bold tabular-nums ${meta.countCls}`}>
                      {tabTotals[k]}
                      <span className="ml-1 text-sm font-normal text-slate-400">unit{tabTotals[k] === 1 ? '' : 's'}</span>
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
                  isAdmin,
                  onArchiveClick: openArchive,
                  shelf,
                })
              })()
            )}
              </>
            )}
          </div>
        </>
      )}

      {/* Archive-confirm modal */}
      <Modal
        isOpen={!!archiveTarget}
        onClose={closeArchive}
        title={archiveTarget ? `Archive stock #${archiveTarget.batch_number}?` : 'Archive'}
      >
        {archiveTarget && (
          <div className="space-y-3 text-sm">
            {archiveChecking ? (
              <p className="text-slate-400">Checking references…</p>
            ) : archiveBlocked ? (
              <>
                <p className="rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-rose-200">
                  This stock entry has already been assigned or sold and cannot be archived.
                </p>
                <ul className="ml-4 list-disc text-sm text-slate-400">
                  {archiveBlocked.tables.map((t) => (
                    <li key={t.table}>
                      <span className="text-slate-300">{t.table}</span>: {t.count} row{t.count === 1 ? '' : 's'}
                    </li>
                  ))}
                </ul>
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={closeArchive}
                    className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-200 hover:bg-slate-700"
                  >
                    Close
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="text-slate-300">
                  This removes <span className="font-semibold text-slate-100">#{archiveTarget.batch_number}</span>{' '}
                  ({archiveTarget.variant_label || stockVariantShort(archiveTarget.variant)}, qty{' '}
                  {archiveTarget.quantity}) from the active stock list and the At Hand pool. Only entries created
                  by mistake — nothing assigned or sold — can be archived. You can unarchive later.
                </p>
                <div>
                  <label className="mb-1 block text-sm uppercase tracking-wide text-slate-400">
                    Reason (optional)
                  </label>
                  <textarea
                    rows={2}
                    value={archiveReason}
                    onChange={(e) => setArchiveReason(e.target.value)}
                    className="dashboard-input w-full"
                    placeholder="e.g. duplicate entry, wrong edition"
                    maxLength={500}
                  />
                </div>
                {archiveErr && <p className="text-sm font-semibold text-rose-400">{archiveErr}</p>}
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    onClick={closeArchive}
                    disabled={archiveBusy}
                    className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-200 hover:bg-slate-700 disabled:opacity-50"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={submitArchive}
                    disabled={archiveBusy}
                    className="rounded-lg bg-rose-600 px-3 py-2 text-sm font-semibold text-[#fbf3d4] hover:bg-rose-500 disabled:opacity-50"
                  >
                    {archiveBusy ? '…' : 'Archive'}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </Modal>

      {/* Unarchive-confirm modal */}
      <Modal
        isOpen={!!unarchiveTarget}
        onClose={closeUnarchive}
        title={unarchiveTarget ? `Unarchive stock #${unarchiveTarget.batch_number}?` : 'Unarchive'}
      >
        {unarchiveTarget && (
          <div className="space-y-3 text-sm">
            <p className="text-slate-300">
              This returns <span className="font-semibold text-slate-100">#{unarchiveTarget.batch_number}</span>{' '}
              ({unarchiveTarget.variant_label || stockVariantShort(unarchiveTarget.variant)},
              qty {unarchiveTarget.quantity}) to the active stock list. It will be counted in At Hand again
              (unless expired).
            </p>
            {unarchiveErr && <p className="text-sm font-semibold text-rose-400">{unarchiveErr}</p>}
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={closeUnarchive}
                disabled={unarchiveBusy}
                className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-200 hover:bg-slate-700 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={submitUnarchive}
                disabled={unarchiveBusy}
                className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-[#fbf3d4] hover:bg-emerald-500 disabled:opacity-50"
              >
                {unarchiveBusy ? '…' : 'Unarchive'}
              </button>
            </div>
          </div>
        )}
      </Modal>

      {/* Print modal */}
      <Modal
        isOpen={printOpen}
        onClose={() => { if (!printBusy) { setPrintOpen(false); setPrintErr(null) } }}
        title="Print stock"
      >
        <div className="space-y-3 text-sm">
          <div>
            <label className="mb-1 block text-sm uppercase tracking-wide text-slate-400">Range</label>
            <div className="flex flex-wrap gap-1.5">
              {[
                { k: 'today',  l: 'Today' },
                { k: 'month',  l: 'This month' },
                { k: 'custom', l: 'Custom' },
              ].map((opt) => (
                <button
                  key={opt.k}
                  type="button"
                  onClick={() => setPrintPreset(opt.k)}
                  className={`rounded-lg px-3 py-1.5 text-sm font-semibold ${
                    printPreset === opt.k
                      ? 'bg-emerald-600 text-[#fbf3d4]'
                      : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                  }`}
                >
                  {opt.l}
                </button>
              ))}
            </div>
          </div>

          {printPreset === 'custom' && (
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="mb-1 block text-sm text-slate-400">From</label>
                <input
                  type="date"
                  value={printFrom}
                  onChange={(e) => setPrintFrom(e.target.value)}
                  className="dashboard-input w-full"
                />
              </div>
              <div>
                <label className="mb-1 block text-sm text-slate-400">To</label>
                <input
                  type="date"
                  value={printTo}
                  onChange={(e) => setPrintTo(e.target.value)}
                  className="dashboard-input w-full"
                />
              </div>
            </div>
          )}

          <label className="flex items-center gap-2 text-slate-300">
            <input
              type="checkbox"
              checked={printIncludeArchived}
              onChange={(e) => setPrintIncludeArchived(e.target.checked)}
            />
            <span>Include archived entries</span>
          </label>

          {printErr && <p className="text-sm font-semibold text-rose-400">{printErr}</p>}

          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => { if (!printBusy) { setPrintOpen(false); setPrintErr(null) } }}
              disabled={printBusy}
              className="rounded-lg bg-slate-800 px-3 py-2 text-sm text-slate-200 hover:bg-slate-700 disabled:opacity-50"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={submitPrint}
              disabled={printBusy}
              className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-semibold text-[#fbf3d4] hover:bg-emerald-500 disabled:opacity-50"
            >
              {printBusy ? '…' : 'Print'}
            </button>
          </div>
        </div>
      </Modal>

      {/* Transient toast for archive / unarchive success */}
      {archiveToast && (
        <div className="pointer-events-none fixed bottom-6 left-1/2 z-50 -translate-x-1/2 rounded-lg border border-emerald-500/40 bg-emerald-500/15 px-4 py-2 text-sm font-semibold text-emerald-600 shadow-lg backdrop-blur">
          {archiveToast}
        </div>
      )}
    </div>
  )
}
