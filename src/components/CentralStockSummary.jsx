import { useEffect, useState } from 'react'
import { VARIANTS } from '../lib/demoData'
import { getStockPool } from '../lib/allot'
import {
  fetchCentralLifecycle,
  computeLifecycle,
  assertLifecycleReconciles,
} from '../lib/lifecycle'

// ============================================================================
// Central stock summary — DISPLAY-ONLY lifecycle breakdown per edition.
//
// The four buckets are derived in src/lib/lifecycle.js. See that file for the
// full derivation. Summary:
//
//   AVAILABLE AT HAND  central_stock_batches.quantity_remaining, non-expired,
//                      archived_at IS NULL. (Reserved by pending assignments is
//                      called out as a caveat: Available = At Hand − Reserved.)
//   DISPATCHED         held by agents + partners on LIVE batches (from
//                      getBatchHolders — ledger FIFO for agents, sales-row
//                      remainders for partners; NOT from partner_assignments.units
//                      which is a mutable/drained remaining-balance column).
//   SOLD OUT           Σ sales.units_sold (real customer sales, not a residual).
//   EXPIRED            central-remaining on expired batches PLUS units held on a
//                      batch whose expiry_at ≤ now.
//
// The prior computeLifecycle used `sold = qty − rem − held` as a residual,
// which silently included retracted sales and any accounting slack — inflating
// Sold Out. This component now reads sales.units_sold directly (with a single
// shared product_variant → edition mapping in lifecycle.js) and asserts the
// full identity in dev mode.
//
//   • Controlled: pass `pool` (from getStockPool()) when the parent already
//     loaded it (Assign). We still self-fetch lifecycle data.
//   • Self-fetching: omit `pool`; re-fetches whenever `refreshKey` changes.
// ============================================================================

const VARIANT_KEYS = ['multigrain', 'plain']
const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'

// Colour + tone tokens per lifecycle group, kept consistent with the rest of
// the app (emerald=active, amber=running/reserved, slate=neutral/sold,
// rose=expired).
const SECTIONS = [
  {
    key: 'active',
    label: 'Available Stock at Hand',
    caption: 'In central, non-expired · ready to assign',
    dotCls: 'bg-emerald-400',
    borderCls: 'border-emerald-500/25',
    bgCls: 'bg-emerald-500/5',
    numberCls: 'text-emerald-300',
  },
  {
    key: 'running',
    label: 'Dispatched',
    caption: 'With agents / partners · non-expired, unsold',
    dotCls: 'bg-amber-400',
    borderCls: 'border-amber-500/25',
    bgCls: 'bg-amber-500/5',
    numberCls: 'text-amber-200',
  },
  {
    key: 'sold',
    label: 'Sold Out',
    caption: 'Sold through to end customers · all-time',
    dotCls: 'bg-slate-400',
    borderCls: 'border-slate-700',
    bgCls: 'bg-slate-800/40',
    numberCls: 'text-slate-200',
  },
  {
    key: 'expired',
    label: 'Expired',
    caption: 'Past expiry · still-unsold units (central + held)',
    dotCls: 'bg-rose-400',
    borderCls: 'border-rose-500/25',
    bgCls: 'bg-rose-500/5',
    numberCls: 'text-rose-300',
  },
]

function VariantChip({ v, value, numberCls }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="text-[10px] uppercase tracking-wide text-slate-400">
        {VARIANTS[v]?.short || v}
      </span>
      <span className={`text-lg font-semibold tabular-nums ${numberCls}`}>
        {value}
      </span>
    </div>
  )
}

export default function CentralStockSummary({ pool: poolProp, refreshKey }) {
  const [poolState, setPoolState] = useState(null)
  const [data, setData] = useState({ batches: [], sales: [], holdersByBatch: {} })
  const [now, setNow] = useState(Date.now())

  // Pool: controlled or self-fetched (kept for the Reserved caveat under Active).
  useEffect(() => {
    if (poolProp !== undefined) return undefined
    let alive = true
    getStockPool()
      .then((p) => {
        if (alive) setPoolState(p)
      })
      .catch((e) => console.warn('CentralStockSummary pool load failed:', e.message))
    return () => {
      alive = false
    }
  }, [poolProp, refreshKey])

  // Lifecycle inputs: non-archived batches + sales + per-batch holders.
  // Always self-fetched because the parent (Assign) doesn't otherwise need
  // them; refetched with refreshKey.
  useEffect(() => {
    let alive = true
    fetchCentralLifecycle()
      .then((next) => {
        if (alive) setData(next)
      })
      .catch((e) =>
        console.warn('CentralStockSummary lifecycle load failed:', e.message),
      )
    return () => {
      alive = false
    }
  }, [refreshKey])

  // Tick "now" every second so a batch flipping to expired mid-view is
  // reflected without waiting on the next refetch.
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])

  const pool = poolProp !== undefined ? poolProp : poolState
  const lifecycle = computeLifecycle({
    batches: data.batches,
    holdersByBatch: data.holdersByBatch,
    sales: data.sales,
    nowMs: now,
  })

  // Dev-mode identity guard. Silent in prod builds.
  useEffect(() => {
    if (import.meta.env.MODE !== 'development') return
    assertLifecycleReconciles(lifecycle)
    // Recheck when the tallies change, not on every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    lifecycle.multigrain.qty, lifecycle.multigrain.active, lifecycle.multigrain.running,
    lifecycle.multigrain.sold, lifecycle.multigrain.expired, lifecycle.multigrain.retracted,
    lifecycle.plain.qty,      lifecycle.plain.active,      lifecycle.plain.running,
    lifecycle.plain.sold,     lifecycle.plain.expired,     lifecycle.plain.retracted,
  ])

  const totals = SECTIONS.reduce((acc, s) => {
    acc[s.key] = VARIANT_KEYS.reduce((sum, v) => sum + (lifecycle[v]?.[s.key] || 0), 0)
    return acc
  }, {})

  const reservedByVariant = {
    multigrain: pool?.multigrain?.pending || 0,
    plain: pool?.plain?.pending || 0,
  }
  const reservedTotal = reservedByVariant.multigrain + reservedByVariant.plain

  return (
    <div className={CARD}>
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-100">Central stock</h2>
        <p className="text-xs text-slate-400">At Hand → Dispatched → Sold Out → Expired</p>
      </div>

      <div className="space-y-3">
        {SECTIONS.map((s) => {
          const total = totals[s.key] || 0
          return (
            <div
              key={s.key}
              className={`rounded-xl border ${s.borderCls} ${s.bgCls} px-3 py-3 sm:px-4 sm:py-4`}
            >
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className={`h-2 w-2 rounded-full ${s.dotCls}`} />
                    <p className="text-xs font-semibold uppercase tracking-wide text-slate-200">
                      {s.label}
                    </p>
                  </div>
                  <p className="mt-0.5 text-[11px] leading-snug text-slate-400">
                    {s.caption}
                  </p>
                </div>
                <div className="flex flex-shrink-0 items-center gap-4">
                  {VARIANT_KEYS.map((v) => (
                    <VariantChip
                      key={v}
                      v={v}
                      value={lifecycle[v]?.[s.key] || 0}
                      numberCls={s.numberCls}
                    />
                  ))}
                  <div className="border-l border-slate-800 pl-4">
                    <p className="text-[10px] uppercase tracking-wide text-slate-400">Total</p>
                    <p className={`font-display text-2xl font-bold tabular-nums ${s.numberCls}`}>
                      {total}
                    </p>
                  </div>
                </div>
              </div>

              {s.key === 'active' && reservedTotal > 0 && (
                <p className="mt-2 text-[11px] leading-snug text-amber-200/80">
                  {reservedTotal} unit{reservedTotal === 1 ? '' : 's'} reserved by pending
                  assignments{reservedByVariant.multigrain > 0 || reservedByVariant.plain > 0 ? ' — ' : ''}
                  {reservedByVariant.multigrain > 0 && (
                    <span>{reservedByVariant.multigrain} {VARIANTS.multigrain?.short || 'multigrain'}</span>
                  )}
                  {reservedByVariant.multigrain > 0 && reservedByVariant.plain > 0 && ', '}
                  {reservedByVariant.plain > 0 && (
                    <span>{reservedByVariant.plain} {VARIANTS.plain?.short || 'plain'}</span>
                  )}
                  . Available to assign = At Hand − Reserved.
                </p>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}
