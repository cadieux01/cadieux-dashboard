import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { stockVariantShort } from '../lib/stockVariants'
import { formatDateTimeDDMMYY } from '../lib/date'
import UnitWheel from '../components/UnitWheel'
import RefreshButton from '../components/RefreshButton'
import CentralStockSummary from '../components/CentralStockSummary'
import {
  getStockPool,
  allot,
  listAllAllotments,
  withdrawAllotment,
} from '../lib/allot'
import { useAuth } from '../context/AuthContext'

// ============================================================================
// Assign (admin) — manage the central stock pool and hand units to agents.
//   • Central pool: authoritative total per edition. "Available" = total minus
//     units already reserved by pending/accepted assignments.
//   • Assign: send units to a sales agent. The DB guard blocks over-assignment;
//     the agent then accepts (credits their inventory) or rejects (back to pool).
// This never writes to logistics.sales, so the Overview ASSIGNED KPI is
// unaffected.
//
// NOTE: The underlying tables/functions still use the old "allotment" / "exec"
// vocabulary (allotments table, allot()/listAllAllotments() functions,
// exec_id column). Only display strings have been changed.
// ============================================================================

const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'
const VARIANT_KEYS = ['multigrain', 'plain']

const STATUS_META = {
  pending: { label: 'Pending', cls: 'text-amber-200' },
  accepted: { label: 'Accepted', cls: 'text-emerald-300' },
  rejected: { label: 'Rejected', cls: 'text-rose-400' },
  withdrawn: { label: 'Withdrawn', cls: 'text-orange-400' },
}

export default function Allot({ embedded = false }) {
  const { isDemo } = useAuth()
  const [pool, setPool] = useState(null)
  const [execs, setExecs] = useState([])
  const [allotments, setAllotments] = useState([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [withdrawingId, setWithdrawingId] = useState(null)

  // Assign form
  const [allotForm, setAllotForm] = useState({ exec_id: '', variant: 'multigrain', units: '' })
  const [allotBusy, setAllotBusy] = useState(false)
  const [allotErr, setAllotErr] = useState(null)

  // Assigned-history status filter: pending | accepted | rejected | all.
  // 'all' includes the historical 'withdrawn' rows too (they remain visible).
  const [statusFilter, setStatusFilter] = useState('all')

  const load = async (isRefresh = false) => {
    if (isRefresh) setRefreshing(true)
    else setLoading(true)
    try {
      const [p, a] = await Promise.all([getStockPool(), listAllAllotments()])
      setPool(p)
      setAllotments(a)
    } catch (e) {
      console.warn('Allot load failed:', e.message)
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }

  useEffect(() => {
    load()
    supabase
      .from('profiles')
      .select('id, full_name, phone, status')
      .eq('role', 'sales')
      .order('full_name', { ascending: true })
      .then(({ data }) => setExecs((data || []).filter((e) => (e.status || 'active') === 'active')))
  }, [])

  const submitAllot = async (e) => {
    e.preventDefault()
    setAllotErr(null)
    const units = parseInt(allotForm.units) || 0
    if (!allotForm.exec_id) { setAllotErr('Please select an agent.'); return }
    if (units <= 0) { setAllotErr('Please enter a unit count.'); return }
    setAllotBusy(true)
    try {
      await allot({ execId: allotForm.exec_id, variant: allotForm.variant, units })
      setAllotForm({ exec_id: '', variant: 'multigrain', units: '' })
      await load(true)
    } catch (e2) {
      setAllotErr(e2.message)
    } finally {
      setAllotBusy(false)
    }
  }

  const availForVariant = pool?.[allotForm.variant]?.available || 0

  const handleWithdraw = async (a) => {
    if (isDemo) return
    const msg = a.status === 'pending'
      ? `Withdraw this assignment? ${a.units} × ${a.variant_label} will return to central stock.`
      : `Withdraw this assignment? The agent's remaining unsold units (up to ${a.units} × ${a.variant_label}) will return to central stock. Sold units are never clawed back.`
    if (!window.confirm(msg)) return
    setWithdrawingId(a.id)
    try {
      await withdrawAllotment(a.id)
      await load(true)
    } catch (e) {
      window.alert(e.message || 'Could not withdraw the assignment.')
    } finally {
      setWithdrawingId(null)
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
            <h1 className="dashboard-title">Assign</h1>
            <p className="dashboard-subtitle hidden truncate sm:block">
              Hold central stock and assign units to your agents. They accept into their own inventory.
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
          {/* Central pool — per-edition + total available (shared with Stock) */}
          <CentralStockSummary pool={pool} />

          {/* Assign to agent */}
          <div className={CARD}>
            <h2 className="mb-4 text-lg font-semibold text-slate-100">Assign to an agent</h2>
            <form onSubmit={submitAllot} className="space-y-3">
              <select
                value={allotForm.exec_id}
                onChange={(e) => setAllotForm({ ...allotForm, exec_id: e.target.value })}
                className="dashboard-select"
                aria-label="Select agent"
              >
                <option value="">Select agent…</option>
                {execs.map((ex) => (
                  <option key={ex.id} value={ex.id}>{ex.full_name || ex.phone || 'Agent'}</option>
                ))}
              </select>
              <select
                value={allotForm.variant}
                onChange={(e) => setAllotForm({ ...allotForm, variant: e.target.value })}
                className="dashboard-select"
                aria-label="Select edition"
              >
                {/* Labels from the central-stock catalogue so this dropdown
                    agrees with the Central stock summary rendered directly
                    above it — that summary now reads "Protein Rich", and the
                    same product reading "Plain" two inches below it is the
                    kind of mismatch that gets the wrong thing assigned.
                    BREAD ONLY, deliberately: these two keys are all that
                    logistics.allotments' CHECK constraint accepts. */}
                <option value="multigrain">{stockVariantShort('multigrain')}</option>
                <option value="plain">{stockVariantShort('plain')}</option>
              </select>
              <UnitWheel
                label="Units"
                value={parseInt(allotForm.units) || 0}
                max={availForVariant}
                onChange={(n) => setAllotForm({ ...allotForm, units: n })}
                hint={`Central available: ${availForVariant}`}
                emptyMessage="0 in central stock"
              />
              {allotErr && <p className="text-sm font-semibold text-rose-400">{allotErr}</p>}
              <button
                type="submit"
                disabled={allotBusy || availForVariant <= 0}
                className="rounded-lg bg-emerald-600 px-3 py-2 text-sm font-medium text-[#fbf3d4] hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {allotBusy ? '…' : 'Assign'}
              </button>
            </form>
          </div>

          {/* Assigned History — status filter: Pending / Accepted / Rejected / All.
              'all' still shows historical 'withdrawn' rows (the retracted trail
              users have already seen); it is not a filter option per spec. */}
          <div className={CARD}>
            <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <h2 className="text-lg font-semibold text-slate-100">Assigned History</h2>
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <span>Status</span>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="dashboard-select w-auto"
                  aria-label="Filter assigned history by status"
                >
                  <option value="all">All</option>
                  <option value="pending">Pending</option>
                  <option value="accepted">Accepted</option>
                  <option value="rejected">Rejected</option>
                </select>
              </label>
            </div>
            {(() => {
              const visible = statusFilter === 'all'
                ? allotments
                : allotments.filter((a) => a.status === statusFilter)
              if (visible.length === 0) {
                return <p className="text-sm text-slate-400">No assignments to show.</p>
              }
              return (
              <div className="max-h-96 space-y-2 overflow-y-auto pr-1">
                {visible.map((a) => {
                  const meta = STATUS_META[a.status] || { label: a.status, cls: 'text-slate-300' }
                  const canWithdraw = !isDemo && (a.status === 'pending' || a.status === 'accepted')
                  return (
                    <div
                      key={a.id}
                      className="flex items-start justify-between gap-3 rounded-lg border border-slate-800 bg-slate-950/40 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-slate-100">
                          {a.units} × {a.variant_label} · {a.exec_name}
                        </p>
                        <p className="text-sm text-slate-400">
                          {formatDateTimeDDMMYY(a.allotted_at)} · by {a.allotted_by_name}
                        </p>
                      </div>
                      <div className="flex flex-shrink-0 flex-col items-end gap-1.5">
                        <span className={`text-sm font-semibold ${meta.cls}`}>{meta.label}</span>
                        {canWithdraw && (
                          <button
                            onClick={() => handleWithdraw(a)}
                            disabled={withdrawingId === a.id}
                            className="rounded-md border border-orange-500/40 px-2 py-0.5 text-sm font-semibold text-orange-400 transition-colors hover:bg-orange-500/10 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            {withdrawingId === a.id ? '…' : 'Withdraw'}
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
              )
            })()}
          </div>
        </>
      )}
    </div>
  )
}
