import { useEffect, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import KPICard from '../components/KPICard'
import Modal from '../components/Modal'
import FormField from '../components/FormField'
import RefreshButton from '../components/RefreshButton'
import RefreshStatus from '../components/RefreshStatus'
import useRefreshable from '../lib/useRefreshable'
import { supabase } from '../lib/supabase'
import { logAuditEvent, createAuditDescription } from '../lib/audit'
import { getAgentRecords } from '../lib/records'
import { formatDateDDMMYY } from '../lib/date'
import { useAuth } from '../context/AuthContext'
import {
  demoBlock,
  demoTrainers,
  demoRankings,
  demoVariantTotals,
  demoVariantByPartner,
  demoPartnerPerformance,
  demoDrilldownTotals,
  VARIANTS,
} from '../lib/demoData'
import { Pagination } from '../components/drilldown/Shared'
import { PageDescription } from '../components/PageHeader'

const UNIT_PRICE = 100
const ACCENT_GREEN = '#024628'
const ACCENT_CREAM = '#FBF3D4'

const DATE_RANGES = [
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 Days' },
  { value: '15d', label: 'Last 15 Days' },
  { value: 'month', label: 'Last Month' },
  { value: '2m', label: 'Last 2 Months' },
  { value: '3m', label: 'Last 3 Months' },
  { value: '6m', label: 'Last 6 Months' },
  { value: 'year', label: '1 Year' },
  { value: 'all', label: 'Overall' },
]

// Aggregate raw sales rows into per-variant totals + per-partner breakdown.
function aggregateVariantRows(rows, nameById) {
  const byPartner = {}
  const totals = {
    multigrain: { assigned: 0, sold: 0, revenue: 0 },
    plain: { assigned: 0, sold: 0, revenue: 0 },
  }
  for (const r of rows || []) {
    const pid = r.trainer_id
    if (!byPartner[pid]) {
      byPartner[pid] = { partner: nameById[pid] || 'Unknown', mg_assigned: 0, mg_sold: 0, plain_assigned: 0, plain_sold: 0, revenue: 0 }
    }
    const mgA = r.multigrain_assigned || 0
    const plA = r.plain_assigned || 0
    byPartner[pid].mg_assigned += mgA
    byPartner[pid].plain_assigned += plA
    totals.multigrain.assigned += mgA
    totals.plain.assigned += plA

    const isPlain = r.product_variant === VARIANTS.plain.name
    const units = r.units_sold || 0
    // Never fabricate a price for a row that has none — a null unit_price row
    // contributes 0 to revenue rather than inflating totals with a stale
    // hardcoded MRP. Prod today has 0 such rows; guard is defensive.
    const price = r.unit_price ?? 0
    const rev = units * price
    if (isPlain) {
      byPartner[pid].plain_sold += units
      totals.plain.sold += units
      totals.plain.revenue += rev
    } else {
      byPartner[pid].mg_sold += units
      totals.multigrain.sold += units
      totals.multigrain.revenue += rev
    }
    byPartner[pid].revenue += rev
  }
  return { totals, byPartner: Object.values(byPartner) }
}

// ===========================================================================
// PartnerPerformanceSection — independently-scrolling list of partners,
// each rendered as two CSS bars (sold = green, retracted = red).
// ===========================================================================
function PartnerPerformanceSection({ data, dateRange, onDateRangeChange }) {
  const [hover, setHover] = useState(null)

  const maxSold = useMemo(
    () => data.reduce((m, p) => Math.max(m, p.totalSold || 0), 0),
    [data],
  )
  const maxRetracted = useMemo(
    () => data.reduce((m, p) => Math.max(m, p.totalRetracted || 0), 0),
    [data],
  )

  return (
    <section className="dashboard-panel flex flex-col overflow-hidden rounded-[32px] p-5 sm:p-6">
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-sm font-semibold uppercase tracking-[0.24em] text-slate-400">Performance</p>
          <h2 className="mt-2 font-display text-2xl font-semibold tracking-[-0.04em] text-slate-100">
            Partner Performance
          </h2>
        </div>
        <select
          value={dateRange}
          onChange={(e) => onDateRangeChange(e.target.value)}
          className="dashboard-select !w-auto"
          aria-label="Performance date range"
        >
          {DATE_RANGES.map((opt) => (
            <option key={opt.value} value={opt.value}>{opt.label}</option>
          ))}
        </select>
      </div>

      {data.length === 0 ? (
        <div className="dashboard-subpanel flex h-[200px] items-center justify-center rounded-[24px] px-5 text-center text-sm text-slate-400">
          No partner data yet
        </div>
      ) : (
        <div
          className="max-h-[400px] overflow-y-auto overscroll-contain pr-1 scroll-smooth"
          style={{ scrollbarWidth: 'thin', scrollbarColor: '#024628 #F0EBE3' }}
        >
          {data.map((p) => {
            const soldPct = maxSold > 0 ? (p.totalSold / maxSold) * 100 : 0
            const retPct = maxRetracted > 0 ? (p.totalRetracted / maxRetracted) * 100 : 0
            const soldHovered = hover?.id === p.id && hover.kind === 'sold'
            const retHovered = hover?.id === p.id && hover.kind === 'retracted'

            return (
              <div key={p.id} className="relative border-b border-[#E8E0D4] py-2">
                <p className="mb-1 text-sm font-semibold text-[#1A2B1F] sm:text-sm">{p.name}</p>

                {/* The value label sits BESIDE the track, never on the fill. It used to be
                    rendered inside the bar in cream on an inline #10b981, which measured
                    2.28:1 (sold) and 3.38:1 (retracted) at 11px on the landing screen. The
                    fill colours are inline, so no @theme token reaches them and no static
                    scan can see them. Outside the track the label is dark on the white card
                    at 8.6:1 and cannot regress when someone retunes a hue. It also collapses
                    the two code paths this had — label inside when the bar was wide, outside
                    when it was narrow — into one. */}
                {/* FILL COLOURS COME FROM @theme, NOT FROM A HEX HERE.
                    They were '#10b981' and '#ef4444' — raw Tailwind green and red
                    in a Foundation Green brand. Being literals, no token sweep
                    could see them, which is how they outlived four of them.
                    Against the #F0EBE3 track the old green measured 2.14:1 —
                    under the 3:1 WCAG 1.4.11 asks of a meaningful graphic.
                    emerald-500 is 4.62:1 and rose-600 is 5.45:1.
                
                    DO NOT PUT THE VALUE LABEL BACK INSIDE THE FILL. The two bars
                    are told apart by hue alone, and red/green is the commonest
                    colour-vision confusion there is. That is only acceptable
                    because the number sits in text BESIDE the track, so the
                    meaning never rests on the colour. Moving the label back
                    inside removes the text that makes the hue pair safe AND
                    reintroduces the contrast failure. */}
                <div className="mb-1 flex items-center gap-2">
                  <div
                    className="relative h-4 flex-1 overflow-hidden rounded bg-[#F0EBE3] sm:h-5"
                    onMouseEnter={() => setHover({ id: p.id, kind: 'sold' })}
                    onMouseLeave={() => setHover(null)}
                  >
                    <div
                      className="h-full rounded transition-[width] duration-500 ease-out"
                      style={{
                        width: `${Math.max(soldPct, p.totalSold > 0 ? 6 : 0)}%`,
                        backgroundColor: 'var(--color-emerald-500)',
                      }}
                    />
                  </div>
                  <span className="shrink-0 text-sm font-semibold text-slate-300 tabular-nums">
                    {p.totalSold} units
                  </span>
                </div>

                {/* The value label sits BESIDE the track, never on the fill. It used to be
                    rendered inside the bar in cream on an inline #ef4444, which measured
                    2.28:1 (sold) and 3.38:1 (retracted) at 11px on the landing screen. The
                    fill colours are inline, so no @theme token reaches them and no static
                    scan can see them. Outside the track the label is dark on the white card
                    at 8.6:1 and cannot regress when someone retunes a hue. It also collapses
                    the two code paths this had — label inside when the bar was wide, outside
                    when it was narrow — into one. */}
                <div className="flex items-center gap-2">
                  <div
                    className="relative h-4 flex-1 overflow-hidden rounded bg-[#F0EBE3] sm:h-5"
                    onMouseEnter={() => setHover({ id: p.id, kind: 'retracted' })}
                    onMouseLeave={() => setHover(null)}
                  >
                    <div
                      className="h-full rounded transition-[width] duration-500 ease-out"
                      style={{
                        width: `${Math.max(retPct, p.totalRetracted > 0 ? 6 : 0)}%`,
                        backgroundColor: 'var(--color-rose-600)',
                      }}
                    />
                  </div>
                  <span className="shrink-0 text-sm font-semibold text-slate-300 tabular-nums">
                    {p.totalRetracted} retracted
                  </span>
                </div>

                {(soldHovered || retHovered) && (
                  <div className="pointer-events-none absolute right-2 top-[-6px] z-10 -translate-y-full rounded-lg border border-[#E8E0D4] bg-white px-3 py-2 text-sm shadow-[0_8px_24px_rgba(2,70,40,0.18)]">
                    <p className="font-semibold text-[#1A2B1F]">
                      {p.name}{retHovered ? ' — Retracted' : ''}
                    </p>
                    {soldHovered ? (
                      <div className="mt-1.5 space-y-0.5 text-sm text-[#5C6D62]">
                        <div className="flex justify-between gap-6">
                          <span className="text-slate-400">Total Sold</span>
                          <span>{p.totalSold} units</span>
                        </div>
                        <div className="flex justify-between gap-6">
                          <span className="text-slate-400">Revenue</span>
                          <span className="text-emerald-600">₹{p.totalRevenue.toLocaleString()}</span>
                        </div>
                      </div>
                    ) : (
                      <div className="mt-1.5 space-y-0.5 text-sm text-[#5C6D62]">
                        <div className="flex justify-between gap-6">
                          <span className="text-slate-400">Total Retracted</span>
                          <span>{p.totalRetracted} units</span>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}

// ===========================================================================
// TopPartnersSection — independent-scrolling rank list, 20 per page,
// each row navigates to /admin/partner/:id.
// ===========================================================================
const RANK_PER_PAGE = 20
function TopPartnersSection({ rankings }) {
  const navigate = useNavigate()
  const [page, setPage] = useState(1)
  useEffect(() => { setPage(1) }, [rankings])

  const totalPages = Math.max(1, Math.ceil(rankings.length / RANK_PER_PAGE))
  const paged = rankings.slice((page - 1) * RANK_PER_PAGE, page * RANK_PER_PAGE)

  return (
    <section className="dashboard-panel flex flex-col overflow-hidden rounded-[32px] p-5 sm:p-6">
      <div className="mb-5">
        <p className="text-sm font-semibold uppercase tracking-[0.24em] text-slate-400">Rank</p>
        <h2 className="mt-2 font-display text-2xl font-semibold tracking-[-0.04em] text-slate-100">Top partners</h2>
      </div>

      {paged.length === 0 ? (
        <div className="dashboard-subpanel rounded-[24px] px-5 py-8 text-center text-sm text-slate-400">
          No partner data available yet.
        </div>
      ) : (
        <div
          className="max-h-[400px] space-y-2.5 overflow-y-auto overscroll-contain pr-1 scroll-smooth"
          style={{ scrollbarWidth: 'thin', scrollbarColor: '#024628 #F0EBE3' }}
        >
          {paged.map((trainer, index) => {
            const absIdx = (page - 1) * RANK_PER_PAGE + index
            return (
              <button
                key={trainer.trainer_id || index}
                type="button"
                onClick={() => navigate(`/admin/partner/${trainer.trainer_id || ''}`)}
                className="dashboard-subpanel flex w-full items-center gap-4 rounded-[24px] px-4 py-3 text-left transition hover:-translate-y-0.5 hover:bg-[#F0EBE3]"
              >
                <div className="flex h-9 w-9 items-center justify-center rounded-2xl bg-[#F0EBE3] text-sm font-semibold text-slate-100">
                  {absIdx + 1}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-slate-100">{trainer.trainer_name}</p>
                  <p className="truncate text-sm text-slate-400">{trainer.trainer_contact || 'No contact added'}</p>
                </div>
                <div className="text-right">
                  <p className="text-sm font-semibold text-emerald-100">
                    {trainer.total_units_sold.toLocaleString()} sold
                  </p>
                  <p className="text-sm text-slate-400">
                    {trainer.total_units_assigned.toLocaleString()} assigned
                  </p>
                </div>
              </button>
            )
          })}
        </div>
      )}

      <Pagination page={page} totalPages={totalPages} onChange={setPage} />
    </section>
  )
}

// ===========================================================================
// AgentInsightsSection — per-agent analytics (sales role only). Each agent
// sees ONLY their own data (scoped via sales.agent_id = profile.id): which
// variant they've sold most, broken down by which partner took it, with units
// and the timeframe over which it moved. Reuses getAgentRecords (no admin
// data is fetched).
// ===========================================================================
function AgentInsightsSection({ agentId }) {
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    setLoading(true)
    getAgentRecords(agentId)
      .then((d) => { if (!cancelled) setRows(d) })
      .catch((e) => console.warn('Agent insights load failed:', e.message))
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [agentId])

  const insights = useMemo(() => {
    const v = {
      multigrain: { sold: 0, partners: new Map() },
      plain: { sold: 0, partners: new Map() },
    }
    for (const r of rows) {
      const mg = r.multigrain_assigned || 0
      const pl = r.plain_assigned || 0
      const key = mg > 0 && pl === 0 ? 'multigrain' : pl > 0 && mg === 0 ? 'plain' : null
      if (!key) continue
      const sold = r.units_sold || 0
      v[key].sold += sold
      const pid = r.trainer_id || 'unknown'
      if (!v[key].partners.has(pid)) {
        v[key].partners.set(pid, { name: r.trainers?.name || 'Unknown partner', sold: 0, first: null, last: null })
      }
      const p = v[key].partners.get(pid)
      p.sold += sold
      const da = r.date_of_assignment ? new Date(r.date_of_assignment).getTime() : null
      const pd = r.purchase_date ? new Date(r.purchase_date).getTime() : null
      if (da != null) p.first = p.first == null ? da : Math.min(p.first, da)
      const latest = pd ?? da
      if (latest != null) p.last = p.last == null ? latest : Math.max(p.last, latest)
    }
    const mk = (key) => ({
      key,
      label: VARIANTS[key].short,
      sold: v[key].sold,
      partners: Array.from(v[key].partners.values())
        .filter((p) => p.sold > 0)
        .sort((a, b) => b.sold - a.sold),
    })
    const variants = [mk('multigrain'), mk('plain')]
    const total = v.multigrain.sold + v.plain.sold
    const top = v.multigrain.sold === v.plain.sold ? null : v.multigrain.sold > v.plain.sold ? 'multigrain' : 'plain'
    return { variants, total, top }
  }, [rows])

  const fmtRange = (p) => {
    if (p.first == null) return ''
    const a = formatDateDDMMYY(new Date(p.first).toISOString())
    if (p.last == null || p.last === p.first) return `since ${a}`
    return `${a} → ${formatDateDDMMYY(new Date(p.last).toISOString())}`
  }

  return (
    <section className="dashboard-panel mb-8 rounded-[32px] p-5 sm:p-6">
      <div className="mb-5 flex items-center gap-2">
        <span className="text-lg" aria-hidden>🎯</span>
        <h2 className="font-display text-xl font-semibold tracking-[-0.03em] text-slate-100 sm:text-2xl">Your sales analytics</h2>
        <span className="ml-2 text-sm font-semibold uppercase tracking-[0.16em] text-slate-400">Only you</span>
      </div>

      {loading ? (
        <p className="text-sm text-slate-400">Loading your analytics…</p>
      ) : insights.total === 0 ? (
        <div className="dashboard-subpanel rounded-[20px] px-5 py-8 text-center text-sm text-slate-400">
          No sales recorded yet. Once your partners sell, your variant breakdown shows here.
        </div>
      ) : (
        <>
          {insights.top && (
            <div className="mb-4 inline-flex items-center gap-2 rounded-full border border-emerald-500/25 bg-emerald-500/10 px-4 py-1.5 text-sm font-semibold text-emerald-600">
              Top seller: {VARIANTS[insights.top].short} · {insights.variants.find((x) => x.key === insights.top).sold} units
            </div>
          )}
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {insights.variants.map((variant) => {
              const max = variant.partners.reduce((m, p) => Math.max(m, p.sold), 0)
              return (
                <div key={variant.key} className="dashboard-subpanel rounded-[20px] p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <p className="text-sm font-semibold text-slate-100">{variant.label}</p>
                    <p className="text-sm font-bold text-emerald-300">{variant.sold} sold</p>
                  </div>
                  {variant.partners.length === 0 ? (
                    <p className="text-sm text-slate-400">No sales for this edition yet.</p>
                  ) : (
                    <div className="space-y-2.5">
                      {variant.partners.map((p, i) => {
                        const pct = max > 0 ? Math.max((p.sold / max) * 100, 8) : 0
                        return (
                          <div key={i}>
                            <div className="mb-0.5 flex items-center justify-between gap-2 text-sm">
                              <span className="truncate font-medium text-slate-200">{p.name}</span>
                              <span className="flex-shrink-0 font-semibold text-slate-100">{p.sold} units</span>
                            </div>
                            <div className="h-2.5 w-full overflow-hidden rounded bg-[#F0EBE3]">
                              <div className="h-full rounded" style={{ width: `${pct}%`, backgroundColor: 'var(--color-emerald-500)' }} />
                            </div>
                            {fmtRange(p) && <p className="mt-0.5 text-sm text-slate-400">{fmtRange(p)}</p>}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        </>
      )}
    </section>
  )
}

// ===========================================================================
// Main page
// ===========================================================================
export default function Sales() {
  const { isDemo, role, profile } = useAuth()
  const [trainers, setTrainers] = useState([])
  const [rankings, setRankings] = useState([])
  const [loading, setLoading] = useState(true)
  const [dateRange, setDateRange] = useState('all')
  const [partnerPerformance, setPartnerPerformance] = useState([])
  const [variantData, setVariantData] = useState(null)
  const [isAddTrainerModalOpen, setIsAddTrainerModalOpen] = useState(false)
  const [editingTrainerId, setEditingTrainerId] = useState(null)
  const [editingTrainerData, setEditingTrainerData] = useState(null)
  const [trainerFormData, setTrainerFormData] = useState({
    name: '',
    contact: '',
    notes: '',
    joining_date: new Date().toISOString().split('T')[0],
  })

  const { refresh, refreshing, lastUpdated, pullDistance } = useRefreshable(() => fetchData(), { auto: true })

  useEffect(() => { fetchData() }, [])

  const fetchData = async () => {
    if (isDemo) {
      setTrainers(demoTrainers())
      setRankings(demoRankings())
      setVariantData({ totals: demoVariantTotals(), byPartner: demoVariantByPartner() })
      setLoading(false)
      return
    }
    try {
      // Partners — select('*') avoids unknown-column errors.
      let partnersData = []
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('role', 'partner')
          .order('full_name', { ascending: true, nullsFirst: false })
        if (error) throw error
        partnersData = data || []
      } catch (err) {
        console.warn('Partners query failed:', err.message)
      }

      // Sales — isolated so a failure here still leaves the partner list usable.
      let salesData = []
      try {
        const { data, error } = await supabase
          .from('sales')
          .select('trainer_id, units_assigned, units_sold, retracted_units')
        if (error) throw error
        salesData = data || []
      } catch (err) {
        console.warn('Sales query failed:', err.message)
      }

      const normalizedPartners = (partnersData || []).map((partner) => ({
        id: partner.id,
        name: partner.full_name || partner.email || 'N/A',
        contact: partner.phone_number || '',
        notes: partner.notes || '',
        created_at: partner.created_at,
      }))

      const totalsByPartner = {}
      for (const sale of salesData || []) {
        const partnerId = sale.trainer_id
        if (!partnerId) continue
        if (!totalsByPartner[partnerId]) {
          totalsByPartner[partnerId] = {
            total_units_assigned: 0,
            total_units_sold: 0,
            total_units_retracted: 0,
          }
        }
        totalsByPartner[partnerId].total_units_assigned += sale.units_assigned || 0
        totalsByPartner[partnerId].total_units_sold += sale.units_sold || 0
        totalsByPartner[partnerId].total_units_retracted += sale.retracted_units || 0
      }

      const rankingBase = normalizedPartners.map((partner) => {
        const totals = totalsByPartner[partner.id] || { total_units_assigned: 0, total_units_sold: 0, total_units_retracted: 0 }
        return {
          trainer_id: partner.id,
          trainer_name: partner.name,
          trainer_contact: partner.contact,
          total_units_assigned: totals.total_units_assigned,
          total_units_sold: totals.total_units_sold,
          total_units_retracted: totals.total_units_retracted,
        }
      })

      const sortedRankings = rankingBase.sort((a, b) => b.total_units_sold - a.total_units_sold)
      let previousSold = null
      let currentRank = 0
      const rankingsData = sortedRankings.map((row, index) => {
        if (row.total_units_sold !== previousSold) {
          currentRank = index + 1
          previousSold = row.total_units_sold
        }
        return { ...row, rank: currentRank }
      })

      setTrainers(normalizedPartners)
      setRankings(rankingsData || [])

      const nameById = {}
      for (const p of normalizedPartners) nameById[p.id] = p.name
      try {
        const { data: variantRows, error: variantError } = await supabase
          .from('sales')
          .select('trainer_id, units_sold, unit_price, product_variant, multigrain_assigned, plain_assigned')
        if (!variantError && variantRows) {
          setVariantData(aggregateVariantRows(variantRows, nameById))
        } else {
          setVariantData(null)
        }
      } catch {
        setVariantData(null)
      }
    } catch (error) {
      console.error('Error fetching data:', error)
    } finally {
      setLoading(false)
    }
  }

  const handleDeleteTrainer = async (id) => {
    if (isDemo) return demoBlock()
    if (!confirm('Are you sure you want to delete this partner? This action cannot be undone.')) return
    try {
      const trainer = trainers.find((item) => item.id === id)
      const { error } = await supabase.from('profiles').delete().eq('role', 'partner').eq('id', id)
      if (error) throw error
      const oldTrainerDelVals = trainer ? { name: trainer.name, contact: trainer.contact, notes: trainer.notes, created_at: trainer.created_at } : null
      await logAuditEvent({
        actionType: 'DELETE',
        entityType: 'user',
        entityId: id,
        description: createAuditDescription('DELETE', 'user', { name: trainer?.name }, null, oldTrainerDelVals, null),
        oldValues: oldTrainerDelVals,
      })
      await fetchData()
    } catch (error) {
      console.error('Error deleting trainer:', error)
      alert(`Error deleting partner: ${error.message}`)
    }
  }

  const handleSaveTrainer = async () => {
    if (isDemo) return demoBlock()
    if (!trainerFormData.name.trim()) { alert('Please enter a partner name'); return }
    try {
      const joiningTimestamp = trainerFormData.joining_date
        ? new Date(trainerFormData.joining_date).toISOString()
        : new Date().toISOString()
      if (editingTrainerId) {
        const { error } = await supabase
          .from('profiles')
          .update({
            full_name: trainerFormData.name.trim(),
            phone_number: trainerFormData.contact.trim() || null,
            notes: trainerFormData.notes.trim() || null,
            created_at: joiningTimestamp,
          })
          .eq('role', 'partner')
          .eq('id', editingTrainerId)
        if (error) throw error
        const oldTrainerUpdVals = editingTrainerData ? {
          full_name: editingTrainerData.name,
          phone_number: editingTrainerData.contact,
          notes: editingTrainerData.notes,
          created_at: editingTrainerData.created_at,
        } : null
        const newTrainerUpdVals = {
          full_name: trainerFormData.name.trim(),
          phone_number: trainerFormData.contact.trim() || null,
          notes: trainerFormData.notes.trim() || null,
          created_at: joiningTimestamp,
        }
        await logAuditEvent({
          actionType: 'UPDATE',
          entityType: 'user',
          entityId: editingTrainerId,
          description: createAuditDescription('UPDATE', 'user', { name: trainerFormData.name.trim() }, null, oldTrainerUpdVals, newTrainerUpdVals),
          oldValues: oldTrainerUpdVals,
          newValues: newTrainerUpdVals,
        })
      } else {
        alert('Create new partners from the Partners page.')
        return
      }
      setTrainerFormData({ name: '', contact: '', notes: '', joining_date: new Date().toISOString().split('T')[0] })
      setEditingTrainerId(null)
      setEditingTrainerData(null)
      setIsAddTrainerModalOpen(false)
      await fetchData()
    } catch (error) {
      console.error('Error saving trainer:', error)
      alert(`Error saving partner: ${error.message}`)
    }
  }

  const handleCloseTrainerModal = () => {
    setIsAddTrainerModalOpen(false)
    setEditingTrainerId(null)
    setEditingTrainerData(null)
    setTrainerFormData({ name: '', contact: '', notes: '', joining_date: new Date().toISOString().split('T')[0] })
  }

  const summary = useMemo(() => {
    const totalUnitsAssigned = rankings.reduce((sum, ranking) => sum + (ranking.total_units_assigned || 0), 0)
    const totalUnitsSold = rankings.reduce((sum, ranking) => sum + (ranking.total_units_sold || 0), 0)
    const totalUnitsRetracted = rankings.reduce((sum, ranking) => sum + (ranking.total_units_retracted || 0), 0)
    const activePartners = rankings.filter((ranking) => (ranking.total_units_sold || 0) > 0).length
    const sellThrough = totalUnitsAssigned > 0 ? (totalUnitsSold / totalUnitsAssigned) * 100 : 0
    const topPartner = rankings[0] || null
    return { totalUnitsAssigned, totalUnitsSold, totalUnitsRetracted, activePartners, sellThrough, topPartner }
  }, [rankings])

  // Demo drill-down totals — used when live numbers haven't been wired yet.
  const drilldownTotals = useMemo(() => (isDemo ? demoDrilldownTotals({ range: 'all' }) : null), [isDemo])

  const kpiPartnersCount = drilldownTotals?.partners ?? trainers.length
  const kpiAssigned      = drilldownTotals?.assigned ?? summary.totalUnitsAssigned
  const kpiSold          = drilldownTotals?.sold ?? summary.totalUnitsSold
  const kpiAttributed    = drilldownTotals?.attributed ?? summary.totalUnitsRetracted
  const kpiActivePartners = drilldownTotals?.activePartners ?? summary.activePartners

  useEffect(() => {
    if (isDemo) {
      setPartnerPerformance(demoPartnerPerformance(dateRange))
      return
    }
    const shaped = rankings
      .map((r, i) => ({
        id: r.trainer_id || String(i + 1),
        name: r.trainer_name,
        totalSold: r.total_units_sold || 0,
        totalRetracted: r.total_units_retracted || 0,
        totalRevenue: (r.total_units_sold || 0) * UNIT_PRICE,
        mg_sold: 0, plain_sold: 0, mg_retracted: 0, plain_retracted: 0,
        mg_revenue: 0, plain_revenue: 0,
      }))
      .sort((a, b) => b.totalSold - a.totalSold)
    setPartnerPerformance(shaped)
  }, [isDemo, dateRange, rankings])

  const variantTotals = variantData?.totals || null

  const variantSummary = useMemo(() => {
    if (!variantTotals) return null
    const mgThrough = variantTotals.multigrain.assigned > 0
      ? (variantTotals.multigrain.sold / variantTotals.multigrain.assigned) * 100
      : 0
    const plThrough = variantTotals.plain.assigned > 0
      ? (variantTotals.plain.sold / variantTotals.plain.assigned) * 100
      : 0
    const winner = variantTotals.multigrain.sold === variantTotals.plain.sold
      ? null
      : variantTotals.multigrain.sold > variantTotals.plain.sold
        ? VARIANTS.multigrain.short
        : VARIANTS.plain.short
    return { mgThrough, plThrough, winner }
  }, [variantTotals])

  if (loading) {
    return (
      <div className="dashboard-page flex min-h-screen items-center justify-center">
        <div className="h-8 w-8 animate-spin rounded-full border-4 border-indigo-400 border-t-transparent" />
      </div>
    )
  }

  return (
    <div className="dashboard-page !pt-2 sm:!pt-3 lg:!pt-4">
      <div className="relative z-10 mb-3 flex flex-col gap-3 xl:flex-row xl:items-center xl:justify-between">
        {/* The description must live INSIDE the title's column. The wrapper is
            xl:flex-row, so as a sibling it became a third column and rendered
            BESIDE the title at >=1280px instead of beneath it. */}
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <h1 className="dashboard-title">Overview</h1>
            <PageDescription className="mt-1" />
          </div>
          <RefreshButton onRefresh={refresh} loading={refreshing} />
        </div>

        <div className="dashboard-panel flex items-center justify-between gap-4 rounded-2xl px-4 py-3 xl:max-w-md">
          <div className="min-w-0">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Top contributor</p>
            <p className="mt-0.5 truncate font-display text-lg font-semibold tracking-[-0.03em] text-slate-100">
              {summary.topPartner?.trainer_name || 'No activity yet'}
            </p>
          </div>
          <div className="flex-shrink-0 rounded-full border border-[#E8E0D4] bg-[#F0EBE3] px-3 py-1.5 text-right">
            <p className="text-sm uppercase tracking-[0.18em] text-slate-400">Sell-through</p>
            <p className="text-base font-semibold text-[#024628]">
              {summary.sellThrough.toFixed(1)}%
            </p>
          </div>
        </div>
      </div>

      {/* Linked KPI cards — each opens a dedicated drill-down page */}
      <div className="mb-4 grid grid-cols-2 gap-2 md:grid-cols-2 xl:grid-cols-4">
        <Link to="/admin/overview/partners">
          <KPICard
            title="Partners"
            value={kpiPartnersCount.toLocaleString()}
            subtitle={`${kpiActivePartners} active · View →`}
            color="indigo"
            icon={
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M17 20h5v-2a3 3 0 00-5.356-1.857M17 20H7m10 0v-2c0-.656-.126-1.283-.356-1.857M7 20H2v-2a3 3 0 015.356-1.857M7 20v-2c0-.656.126-1.283.356-1.857m0 0a5.002 5.002 0 019.288 0M15 7a3 3 0 11-6 0 3 3 0 016 0z" />
              </svg>
            }
          />
        </Link>
        <Link to="/admin/overview/assigned">
          <KPICard
            title="Assigned"
            value={kpiAssigned.toLocaleString()}
            subtitle="Stock · View →"
            color="amber"
            icon={
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M20 7l-8-4-8 4m16 0l-8 4m8-4v10l-8 4m0-10L4 7m8 4v10" />
              </svg>
            }
          />
        </Link>
        <Link to="/admin/overview/sold">
          <KPICard
            title="Sold"
            value={kpiSold.toLocaleString()}
            subtitle="Closed · View →"
            color="emerald"
            icon={
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M5 13l4 4L19 7" />
              </svg>
            }
          />
        </Link>
        <Link to="/admin/overview/attributed">
          <KPICard
            title="Retracted"
            value={kpiAttributed.toLocaleString()}
            subtitle="Pulled back · View →"
            color="amber"
            icon={
              <svg className="h-6 w-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M3 10h10a4 4 0 010 8h-2m-8-8l4-4m-4 4l4 4" />
              </svg>
            }
          />
        </Link>
      </div>

      {role === 'sales' && !isDemo && profile?.id && (
        <AgentInsightsSection agentId={profile.id} />
      )}

      <div className="mb-8 grid grid-cols-1 gap-6 lg:grid-cols-2">
        <PartnerPerformanceSection
          data={partnerPerformance}
          dateRange={dateRange}
          onDateRangeChange={setDateRange}
        />
        <TopPartnersSection rankings={rankings} />
      </div>

      {/* Variant comparison — each card is a Link to /admin/overview/variant/:key */}
      {variantTotals && (
        <div className="mb-8">
          <section className="dashboard-panel rounded-[32px] p-5 sm:p-6">
            <div className="mb-5 flex items-center gap-2">
              <span className="text-lg" aria-hidden>📊</span>
              <h2 className="font-display text-xl font-semibold tracking-[-0.03em] text-slate-100 sm:text-2xl">Edition Performance</h2>
              <span className="ml-2 text-sm font-semibold uppercase tracking-[0.16em] text-slate-400">Tap an edition</span>
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {[
                { key: 'multigrain', label: VARIANTS.multigrain.short, color: ACCENT_GREEN, totals: variantTotals.multigrain, through: variantSummary?.mgThrough || 0 },
                { key: 'plain',      label: VARIANTS.plain.short,      color: ACCENT_CREAM, totals: variantTotals.plain,      through: variantSummary?.plThrough || 0 },
              ].map((v) => (
                <Link
                  key={v.key}
                  to={`/admin/overview/variant/${v.key}`}
                  className="dashboard-subpanel block rounded-[20px] p-4 transition hover:-translate-y-0.5 hover:bg-[#F0EBE3]"
                >
                  <div className="flex items-center gap-2">
                    <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: v.color }} />
                    <p className="text-sm font-semibold text-slate-100">{v.label}</p>
                    <span className="ml-auto text-sm font-semibold text-slate-400">View →</span>
                  </div>
                  <div className="mt-3 space-y-1.5 text-sm">
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Assigned</span>
                      <span className="font-semibold text-slate-100">{v.totals.assigned.toLocaleString()}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Sold</span>
                      <span className="font-semibold text-emerald-300">{v.totals.sold.toLocaleString()}</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Sell-through</span>
                      <span className="font-semibold text-slate-100">{v.through.toFixed(0)}%</span>
                    </div>
                    <div className="flex items-center justify-between">
                      <span className="text-slate-400">Revenue</span>
                      <span className="font-mono font-semibold text-indigo-200">₹{v.totals.revenue.toLocaleString()}</span>
                    </div>
                  </div>
                </Link>
              ))}
            </div>
            {variantSummary?.winner && (
              <div className="mt-4 flex items-center justify-center gap-2 rounded-[16px] border border-emerald-500/25 bg-emerald-500/10 px-4 py-2.5 text-sm font-semibold text-emerald-600">
                Winner: {variantSummary.winner} 🏆
              </div>
            )}
          </section>
        </div>
      )}

      <Modal
        isOpen={isAddTrainerModalOpen}
        onClose={handleCloseTrainerModal}
        title={editingTrainerId ? 'Edit Partner' : 'Add New Partner'}
      >
        <form onSubmit={(event) => { event.preventDefault(); handleSaveTrainer() }}>
          <FormField label="Partner Name" value={trainerFormData.name}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, name: value })}
            placeholder="Enter partner name" required />
          <FormField label="Contact" value={trainerFormData.contact}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, contact: value })}
            placeholder="Enter contact number or email" />
          <FormField label="Joining Date" type="date" value={trainerFormData.joining_date}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, joining_date: value })} />
          <FormField label="Notes" type="textarea" value={trainerFormData.notes}
            onChange={(value) => setTrainerFormData({ ...trainerFormData, notes: value })}
            placeholder="Add context or reminders for this partner" />
          <div className="mt-6 flex gap-3">
            {editingTrainerId && (
              <button type="button"
                onClick={async () => {
                  if (confirm('Are you sure you want to delete this partner? This action cannot be undone.')) {
                    await handleDeleteTrainer(editingTrainerId)
                    handleCloseTrainerModal()
                  }
                }}
                className="dashboard-button inline-flex border border-rose-300/18 bg-rose-400/12 px-4 py-2 text-rose-100">
                Delete
              </button>
            )}
            <button type="button" onClick={handleCloseTrainerModal} className="dashboard-button dashboard-button-secondary flex-1">Cancel</button>
            <button type="submit" className="dashboard-button dashboard-button-primary flex-1">{editingTrainerId ? 'Update' : 'Add'} Partner</button>
          </div>
        </form>
      </Modal>

      <RefreshStatus pullDistance={pullDistance} refreshing={refreshing} at={lastUpdated} onRefresh={refresh} />
    </div>
  )
}
