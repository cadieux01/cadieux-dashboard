import { useEffect, useState } from 'react'
import { BREAD_VARIANT_KEYS, stockVariantShort } from '../lib/stockVariants'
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
//
// WHICH VARIANTS
// `variants` defaults to the BREAD pair, so the copy embedded in the Assign
// tab keeps showing only what can actually be assigned — putting pizza-base
// figures beside an assign form that rejects pizza bases would be noise at
// best and misdirection at worst. Central Stock passes all six.
// ============================================================================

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
    numberCls: 'text-rose-200',
  },
]

// Desktop presentation: a compact inline chip.
function VariantChip({ v, value, numberCls }) {
  return (
    <div className="flex items-baseline gap-1.5">
      <span className="text-sm uppercase tracking-wide text-slate-400">
        {stockVariantShort(v)}
      </span>
      <span className={`text-lg font-semibold tabular-nums ${numberCls}`}>
        {value}
      </span>
    </div>
  )
}

// Phone presentation: one row per variant, name left and number right. Six
// chips in a row collapse into an unreadable column of wrapped two-word
// labels at 390px, so below `sm` the same numbers become a stacked list.
function VariantRow({ v, value, numberCls }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-slate-800/60 py-1 last:border-b-0">
      <span className="min-w-0 text-sm text-slate-300">{stockVariantShort(v)}</span>
      <span className={`flex-shrink-0 text-base font-semibold tabular-nums ${numberCls}`}>
        {value}
      </span>
    </div>
  )
}

export default function CentralStockSummary({
  pool: poolProp,
  refreshKey,
  variants = BREAD_VARIANT_KEYS,
  // Demo mode: the caller supplies { batches, sales, holdersByBatch } and the
  // lifecycle fetch is skipped entirely. Passing fixtures in rather than
  // branching on isDemo in here keeps the derivation (computeLifecycle) and
  // the reconciliation guard running on the demo numbers too — so the demo
  // renders through the real code path.
  lifecycleData,
}) {
  const [poolState, setPoolState] = useState(null)
  const [data, setData] = useState({ batches: [], sales: [], holdersByBatch: {} })
  const [now, setNow] = useState(Date.now())

  // Pool: controlled or self-fetched (kept for the Reserved caveat under Active).
  useEffect(() => {
    if (poolProp !== undefined) return undefined
    let alive = true
    getStockPool({ variants })
      .then((p) => {
        if (alive) setPoolState(p)
      })
      .catch((e) => console.warn('CentralStockSummary pool load failed:', e.message))
    return () => {
      alive = false
    }
    // `variants` is a stable module-level array at every call site.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [poolProp, refreshKey])

  // Lifecycle inputs: non-archived batches + sales + per-batch holders.
  // Always self-fetched because the parent (Assign) doesn't otherwise need
  // them; refetched with refreshKey.
  useEffect(() => {
    if (lifecycleData) {
      setData(lifecycleData)
      return undefined
    }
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
  }, [refreshKey, lifecycleData])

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

  // One signature string over every bucket of every edition, so the identity
  // guard re-runs when a tally changes but not on every 1s tick. The previous
  // form listed all 12 numbers by hand; at six editions that is 36, and a
  // forgotten one is a check that silently stops re-running.
  const lifecycleSignature = Object.keys(lifecycle)
    .sort()
    .map((v) => {
      const r = lifecycle[v] || {}
      return `${v}:${r.qty}/${r.active}/${r.running}/${r.sold}/${r.expired}/${r.retracted}`
    })
    .join('|')

  // Dev-mode identity guard. Silent in prod builds.
  useEffect(() => {
    if (import.meta.env.MODE !== 'development') return
    assertLifecycleReconciles(lifecycle)
    // Recheck when the tallies change, not on every tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lifecycleSignature])

  const totals = SECTIONS.reduce((acc, s) => {
    acc[s.key] = variants.reduce((sum, v) => sum + (lifecycle[v]?.[s.key] || 0), 0)
    return acc
  }, {})

  // Reserved-by-pending-assignment only exists for bread — the other four
  // cannot be assigned, so they can never be reserved. Built from whichever
  // variants are on show so the caveat matches the numbers above it.
  const reserved = variants
    .map((v) => ({ v, units: pool?.[v]?.pending || 0 }))
    .filter((r) => r.units > 0)
  const reservedTotal = reserved.reduce((sum, r) => sum + r.units, 0)

  return (
    <div className={CARD}>
      <div className="mb-4 flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-slate-100">Central stock</h2>
        <p className="text-sm text-slate-400">At Hand → Dispatched → Sold Out → Expired</p>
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
                    <p className="text-sm font-semibold uppercase tracking-wide text-slate-200">
                      {s.label}
                    </p>
                  </div>
                  <p className="mt-0.5 text-sm leading-snug text-slate-400">
                    {s.caption}
                  </p>
                </div>
                {/* Desktop: inline chips beside the running total. */}
                <div className="hidden flex-shrink-0 items-center gap-4 sm:flex">
                  {variants.map((v) => (
                    <VariantChip
                      key={v}
                      v={v}
                      value={lifecycle[v]?.[s.key] || 0}
                      numberCls={s.numberCls}
                    />
                  ))}
                  <div className="border-l border-slate-800 pl-4">
                    <p className="text-sm uppercase tracking-wide text-slate-400">Total</p>
                    <p className={`font-display text-2xl font-bold tabular-nums ${s.numberCls}`}>
                      {total}
                    </p>
                  </div>
                </div>

                {/* Phone: the total only, with the per-variant breakdown
                    stacked underneath (see VariantRow). */}
                <div className="flex-shrink-0 text-right sm:hidden">
                  <p className="text-sm uppercase tracking-wide text-slate-400">Total</p>
                  <p className={`font-display text-2xl font-bold tabular-nums ${s.numberCls}`}>
                    {total}
                  </p>
                </div>
              </div>

              {/* Phone-only stacked list — one row per variant. */}
              <div className="mt-2 sm:hidden">
                {variants.map((v) => (
                  <VariantRow
                    key={v}
                    v={v}
                    value={lifecycle[v]?.[s.key] || 0}
                    numberCls={s.numberCls}
                  />
                ))}
              </div>

              {s.key === 'active' && reservedTotal > 0 && (
                /* text-amber-700, not the previous text-amber-200/80: measured
                   on the rendered card at 4.32:1, under the 5.0 bar, with the
                   80% alpha accounting for most of the loss. This is 6.59:1,
                   and it is the amber the order cards already use on light. */
                <p className="mt-2 text-sm leading-snug text-amber-700">
                  {reservedTotal} unit{reservedTotal === 1 ? '' : 's'} reserved by pending
                  assignments — {reserved
                    .map((r) => `${r.units} ${stockVariantShort(r.v)}`)
                    .join(', ')}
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
