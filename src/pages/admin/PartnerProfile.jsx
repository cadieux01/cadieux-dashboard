import { useMemo, useState, useEffect, useCallback } from 'react'
import { useParams } from 'react-router-dom'
import { useAuth } from '../../context/AuthContext'
import { supabase } from '../../lib/supabase'
import {
  demoPartnerProfile,
  demoCTAData,
  demoBlock,
  DRILLDOWN_RANGES,
  VARIANTS,
  PARTNER_TYPE_LABELS,
  PARTNER_TYPE_PILL,
} from '../../lib/demoData'
import { formatDateDDMMYY } from '../../lib/date'
import { getShelfLife } from '../../lib/batches'
import { SHELF_LIFE_FALLBACK, formatShelfLife } from '../../lib/stockVariants'
import PartnerUnsold from '../../components/PartnerUnsold'
import PartnerPayments from '../../components/PartnerPayments'
import EarningsCalculator from '../../components/EarningsCalculator'
import { setPartnerMargins } from '../../lib/payments'
import { getPriceSettings, priceMapOf } from '../../lib/priceSettings'
import {
  PageHeader,
  StatTile,
  Pagination,
  FadeIn,
  VariantPill,
  REASON_PILL,
  MonthlyLineChart,
} from '../../components/drilldown/Shared'

const ROWS_PER_PAGE = 20

// --- Live-mode helpers ------------------------------------------------------

// Date-range filter against the real "now" (live mode only).
function liveInRange(dateStr, range) {
  if (range === 'all' || !dateStr) return range === 'all'
  const d = new Date(dateStr)
  if (Number.isNaN(d.getTime())) return false
  const diff = (Date.now() - d.getTime()) / 86400000
  switch (range) {
    case 'today':     return diff < 1
    case 'week':      return diff <= 7
    case 'month':     return diff <= 30
    case 'lastmonth': return diff > 30 && diff <= 60
    case '3m':        return diff <= 90
    case '6m':        return diff <= 180
    case 'year':      return diff <= 365
    default:          return true
  }
}

function variantKeyFromName(name) {
  return /plain/i.test(name || '') ? 'plain' : 'multigrain'
}

// Whole days of shelf life for the histogram's x-axis. 2.5 days has a day 3
// (a short one), so ceil — and a missing value yields 0 buckets rather than a
// made-up axis.
function bucketDays(shelfDaysMap, variantKey) {
  const n = Number(shelfDaysMap?.[variantKey])
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.ceil(n)) : 0
}

// Per-day sell breakdown for one variant: units sold on shelf-day 1..N.
// days_to_sell is whole days from assignment → sale, so sell-day = days+1.
// `shelfDaysMap` is read from logistics.shelf_life_settings by the caller —
// this function no longer knows any shelf life of its own.
function byDayFromHistory(salesHistory, variantKey, shelfDaysMap) {
  const total = bucketDays(shelfDaysMap, variantKey)
  const shelfLifeDays = Number(shelfDaysMap?.[variantKey])
  const buckets = Array.from({ length: total }, (_, i) => ({ day: i + 1, units: 0 }))
  let unitsSum = 0
  let weighted = 0
  for (const s of salesHistory) {
    if (s.variant !== variantKey) continue
    const d = Math.min(Math.max((s.days_to_sell || 0) + 1, 1), total)
    buckets[d - 1].units += s.units
    unitsSum += s.units
    weighted += d * s.units
  }
  return {
    // totalDays is the HISTOGRAM AXIS (whole days); shelfLifeDays is the real
    // shelf life from the settings table. Keeping them apart is what stops the
    // label reading "3d shelf" for a 60-hour bread.
    totalDays: total,
    shelfLifeDays: Number.isFinite(shelfLifeDays) && shelfLifeDays > 0 ? shelfLifeDays : null,
    totalUnits: unitsSum,
    avgSellDay: unitsSum > 0 ? Math.round((weighted / unitsSum) * 10) / 10 : 0,
    days: buckets.map((b) => ({ ...b, pct: unitsSum > 0 ? Math.round((b.units / unitsSum) * 100) : 0 })),
  }
}

function buildLiveMonthly(soldRows) {
  const months = []
  const ref = new Date()
  for (let i = 11; i >= 0; i--) {
    const d = new Date(ref.getFullYear(), ref.getMonth() - i, 1)
    months.push({
      key: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`,
      label: d.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
      multigrain: 0,
      plain: 0,
    })
  }
  const byKey = Object.fromEntries(months.map((m) => [m.key, m]))
  for (const r of soldRows) {
    const d = new Date(r.date)
    const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`
    if (byKey[k]) byKey[k][r.variant] += r.units
  }
  return months
}

// Shapes a live profile row + raw sales rows into the same object the demo
// builder returns, so every section below renders identically.
function buildLivePartnerProfile(prof, salesRows, range, priceMap, shelfDaysMap) {
  const rows = (salesRows || []).filter((r) => liveInRange(r.purchase_date || r.created_at, range))
  // Live-setting price (from logistics.price_settings) for the info label
  // "₹X/unit" shown at the top of each variant tile. Historical revenue below
  // is computed row-by-row from the STORED unit_price so past sales aren't
  // retroactively rewritten by a settings change.
  const livePrice = (k) => (priceMap && priceMap[k] != null ? priceMap[k] : 0)

  const variantRow = (key) => {
    const assigned = rows.reduce(
      (s, r) => s + (key === 'multigrain' ? (r.multigrain_assigned || 0) : (r.plain_assigned || 0)),
      0,
    )
    const variantRows = rows.filter((r) => variantKeyFromName(r.product_variant) === key)
    const sold = variantRows.reduce((s, r) => s + (r.units_sold || 0), 0)
    const retracted = variantRows.reduce((s, r) => s + (r.retracted_units || 0), 0)
    // FIX: revenue was computed as `sold * hardcoded VARIANTS[key].price`
    // which ignored the per-row stored unit_price and produced a wrong
    // number on partner profile screens after the price change (159/120).
    // Sum per-row (units_sold × unit_price), never fabricate a fallback.
    const revenue = variantRows.reduce(
      (s, r) => s + (r.units_sold || 0) * (Number(r.unit_price) || 0),
      0,
    )
    return {
      key,
      label: VARIANTS[key].short,
      price: livePrice(key),
      assigned,
      sold,
      retracted,
      left: Math.max(0, assigned - sold - retracted),
      revenue,
      sellThrough: assigned > 0 ? (sold / assigned) * 100 : 0,
    }
  }

  const mg = variantRow('multigrain')
  const plain = variantRow('plain')

  const salesHistory = rows
    .filter((r) => (r.units_sold || 0) > 0)
    .map((r) => {
      const key = variantKeyFromName(r.product_variant)
      const v = VARIANTS[key]
      const date = r.purchase_date || r.created_at
      const days = r.date_of_assignment && date
        ? Math.max(0, Math.round((new Date(date) - new Date(r.date_of_assignment)) / 86400000))
        : 0
      return {
        id: r.id,
        date,
        variant: key,
        variant_label: v.short,
        units: r.units_sold || 0,
        // Historical fidelity: use the row's stamped unit_price; never
        // fabricate from a hardcoded fallback. Null → 0 revenue.
        revenue: (r.units_sold || 0) * (Number(r.unit_price) || 0),
        customer: r.buyer_name || '—',
        contact: r.buyer_contact || '',
        days_to_sell: days,
      }
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date))

  const attributionHistory = rows
    .filter((r) => (r.retracted_units || 0) > 0)
    .map((r) => {
      const key = variantKeyFromName(r.product_variant)
      return {
        id: `${r.id}-ret`,
        date: r.purchase_date || r.created_at,
        variant: key,
        variant_label: VARIANTS[key].short,
        units: r.retracted_units || 0,
        reason: r.retraction_reason || 'other',
        reason_label: r.retraction_reason || 'Retracted',
        diverted_to: r.diverted_to || 'other',
        notes: r.retraction_notes || '',
        attributed_by: '',
      }
    })
    .sort((a, b) => new Date(b.date) - new Date(a.date))

  const speedFor = (key) => {
    const list = salesHistory.filter((s) => s.variant === key)
    if (list.length === 0) return { variant: key, label: VARIANTS[key].short, count: 0, avg: 0, fastest: 0, slowest: 0 }
    const days = list.map((r) => r.days_to_sell)
    return {
      variant: key,
      label: VARIANTS[key].short,
      count: list.length,
      avg: Math.round((days.reduce((a, b) => a + b, 0) / days.length) * 10) / 10,
      fastest: Math.min(...days),
      slowest: Math.max(...days),
    }
  }
  const within = (lo, hi) => salesHistory.filter((s) => s.days_to_sell >= lo && (hi == null || s.days_to_sell < hi)).length

  const customers = salesHistory.map((s) => ({
    id: s.id, name: s.customer, contact: s.contact, variant: s.variant,
    variant_label: s.variant_label, units: s.units, revenue: s.revenue, date: s.date,
  }))
  const withPhone = customers.filter((c) => c.contact).length

  return {
    id: prof.id,
    name: prof.full_name || 'Partner',
    phone: prof.phone || prof.phone_number || '',
    status: prof.status || 'active',
    partner_type: prof.partner_type || 'other',
    margin_percent: prof.margin_percent ?? null,
    margin_percent_multigrain: prof.margin_percent_multigrain ?? null,
    margin_percent_plain: prof.margin_percent_plain ?? null,
    payout_days: prof.payout_days ?? null,
    joined_at: prof.created_at || null,
    variants: { multigrain: mg, plain: plain },
    totals: {
      assigned: mg.assigned + plain.assigned,
      sold: mg.sold + plain.sold,
      retracted: mg.retracted + plain.retracted,
      revenue: mg.revenue + plain.revenue,
    },
    sellingSpeed: {
      multigrain: speedFor('multigrain'),
      plain: speedFor('plain'),
      distribution: { total: salesHistory.length, within1: within(0, 2), within2: within(2, 3), within3plus: within(3, null) },
      byDay: {
        multigrain: byDayFromHistory(salesHistory, 'multigrain', shelfDaysMap),
        plain: byDayFromHistory(salesHistory, 'plain', shelfDaysMap),
      },
    },
    customers,
    customerStats: { unique: new Set(customers.map((c) => c.name.toLowerCase())).size, withPhone, withoutPhone: customers.length - withPhone },
    remarks: [],
    salesHistory,
    attributionHistory,
    monthly: buildLiveMonthly(salesHistory),
  }
}

// Partner per-variant margins + payout cycle — the share of gross the partner
// keeps per variant; the rest is owed to the company on credit assignments.
// ADMIN-ONLY to edit (server-enforced via set_partner_margins). Sales/agents
// see it read-only. Includes an earnings calculator over a chosen period.
function PartnerMarginCard({ partnerId, profile, canEdit, onSaved }) {
  const str = (v) => (v == null ? '' : String(v))
  const [editing, setEditing] = useState(false)
  const [mg, setMg] = useState(str(profile.margin_percent_multigrain ?? profile.margin_percent))
  const [plain, setPlain] = useState(str(profile.margin_percent_plain ?? profile.margin_percent))
  const [days, setDays] = useState(str(profile.payout_days))
  const [busy, setBusy] = useState(false)
  const [err, setErr] = useState(null)

  const openEdit = () => {
    setMg(str(profile.margin_percent_multigrain ?? profile.margin_percent))
    setPlain(str(profile.margin_percent_plain ?? profile.margin_percent))
    setDays(str(profile.payout_days))
    setEditing(true)
  }

  const save = async () => {
    setErr(null)
    setBusy(true)
    try {
      await setPartnerMargins(partnerId, {
        multigrain: String(mg).trim() === '' ? null : Number(mg),
        plain: String(plain).trim() === '' ? null : Number(plain),
        payoutDays: String(days).trim() === '' ? null : Number(days),
      })
      setEditing(false)
      onSaved?.()
    } catch (e) {
      console.error('Set partner margins failed:', e)
      setErr(e.message || 'Could not save margins.')
    } finally {
      setBusy(false)
    }
  }

  const mgVal = profile.margin_percent_multigrain ?? profile.margin_percent
  const plVal = profile.margin_percent_plain ?? profile.margin_percent

  return (
    <section className="dashboard-panel mb-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="dashboard-title text-base">Margins &amp; payout</h2>
          <p className="text-sm text-slate-400">
            Share the partner keeps per variant; the remainder is owed to the company on credit assignments.
          </p>
        </div>
        {!editing && (
          <div className="flex items-center gap-3">
            <div className="text-right text-sm">
              <div className="font-mono font-semibold text-slate-100">
                Multi-Grain {mgVal == null ? '—' : `${Number(mgVal)}%`} · Plain {plVal == null ? '—' : `${Number(plVal)}%`}
              </div>
              <div className="text-sm text-slate-400">
                Payout cycle: {profile.payout_days == null ? '—' : `${Number(profile.payout_days)} days`}
              </div>
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={openEdit}
                className="rounded-lg border border-slate-700 px-3 py-1.5 text-sm font-medium text-slate-200 transition-colors hover:border-slate-600"
              >
                Edit
              </button>
            )}
          </div>
        )}
      </div>

      {editing && (
        <div className="mt-3 space-y-3">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <label className="flex flex-col text-sm text-slate-400">
              Multi-Grain margin (%)
              <input type="number" min="0" max="100" step="1" value={mg} onChange={(e) => setMg(e.target.value)} placeholder="0–100" className="dashboard-input mt-1 text-sm" />
            </label>
            <label className="flex flex-col text-sm text-slate-400">
              Plain margin (%)
              <input type="number" min="0" max="100" step="1" value={plain} onChange={(e) => setPlain(e.target.value)} placeholder="0–100" className="dashboard-input mt-1 text-sm" />
            </label>
            <label className="flex flex-col text-sm text-slate-400">
              Payout cycle (days)
              <input type="number" min="1" step="1" value={days} onChange={(e) => setDays(e.target.value)} placeholder="e.g. 10" className="dashboard-input mt-1 text-sm" />
            </label>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={save}
              disabled={busy}
              className="rounded-lg bg-emerald-600 px-4 py-2 text-sm font-medium text-[#fbf3d4] transition-colors hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? 'Saving…' : 'Save'}
            </button>
            <button
              type="button"
              onClick={() => { setEditing(false); setErr(null) }}
              disabled={busy}
              className="rounded-lg border border-slate-700 px-4 py-2 text-sm text-slate-300 transition-colors hover:border-slate-600 disabled:opacity-50"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {err && <p className="mt-2 text-sm text-rose-200">{err}</p>}

      <div className="mt-4">
        <h3 className="mb-2 text-sm font-semibold uppercase tracking-wider text-slate-400">Earnings calculator</h3>
        <EarningsCalculator partnerId={partnerId} payoutDays={profile.payout_days} scope="admin" />
      </div>
    </section>
  )
}

export default function PartnerProfile() {
  const { id } = useParams()
  const { isDemo, isAdmin, isAdminOrSales, profile: me } = useAuth()
  const [range, setRange] = useState('month')
  const [tick, setTick] = useState(0)
  const [salesPage, setSalesPage] = useState(1)
  const [attrPage, setAttrPage] = useState(1)
  const [custPage, setCustPage] = useState(1)
  const [liveProfile, setLiveProfile] = useState(null)
  const [liveLoading, setLiveLoading] = useState(!isDemo)
  const [liveError, setLiveError] = useState(null)

  useEffect(() => { setSalesPage(1); setAttrPage(1); setCustPage(1) }, [range, id])

  // Live fetch: pull the partner row + their sales, then shape it.
  useEffect(() => {
    if (isDemo) return
    let alive = true
    setLiveLoading(true)
    setLiveError(null)
    ;(async () => {
      // Partner row — select('*') avoids unknown-column errors.
      let prof = null
      try {
        const { data, error } = await supabase
          .from('profiles')
          .select('*')
          .eq('id', id)
          .single()
        if (error) throw error
        prof = data
      } catch (err) {
        console.warn('Partner row query failed:', err.message)
      }
      if (!prof) { if (alive) { setLiveProfile(null); setLiveLoading(false) } return }

      // Sales — isolated so a failure here never blocks the profile.
      let salesRows = []
      try {
        const { data, error } = await supabase
          .from('sales')
          .select('*')
          .eq('trainer_id', id)
        if (error) throw error
        salesRows = data || []
      } catch (err) {
        console.warn('Partner sales query failed:', err.message)
      }

      // Live unit prices — used only for the "₹X/unit" info label on the
      // variant tile. Historical revenue always uses each row's stamped price.
      let priceMap = null
      try {
        priceMap = priceMapOf(await getPriceSettings())
      } catch (err) {
        console.warn('Price settings fetch failed:', err.message)
      }

      // Shelf life for the sell-speed histogram's axis. Read from the
      // settings table; on failure the histogram renders no buckets rather
      // than an axis built from a number this bundle invented.
      let shelfDaysMap = {}
      try {
        shelfDaysMap = await getShelfLife()
      } catch (err) {
        console.warn('Shelf-life settings fetch failed:', err.message)
      }

      if (alive) {
        setLiveProfile(buildLivePartnerProfile(prof, salesRows, range, priceMap, shelfDaysMap))
        setLiveLoading(false)
      }
    })()
    return () => { alive = false }
  }, [isDemo, id, range, tick])

  const profile = useMemo(() => {
    if (isDemo) return demoPartnerProfile(id, { range })
    return liveProfile
  }, [isDemo, id, range, tick, liveProfile])

  if (!isDemo && liveLoading && !profile) {
    return (
      <FadeIn className="dashboard-page">
        <PageHeader backTo="/admin/team" backLabel="Team" title="Partner profile" />
        <div className="flex items-center justify-center py-16">
          <div className="h-8 w-8 animate-spin rounded-full border-4 border-emerald-500 border-t-transparent" />
        </div>
      </FadeIn>
    )
  }

  if (liveError) {
    return (
      <FadeIn className="dashboard-page">
        <PageHeader backTo="/admin/team" backLabel="Team" title="Partner profile" />
        <div className="dashboard-subpanel rounded-[24px] px-5 py-8 text-center text-sm text-rose-200">{liveError}</div>
      </FadeIn>
    )
  }

  if (!profile) {
    return (
      <FadeIn className="dashboard-page">
        <PageHeader backTo="/admin/team" backLabel="Team" title="Partner not found" />
        <div className="dashboard-subpanel rounded-[24px] px-5 py-8 text-center text-sm text-slate-400">
          No partner with id "{id}".
        </div>
      </FadeIn>
    )
  }

  const active = profile.status === 'active'
  const typePill = PARTNER_TYPE_PILL[profile.partner_type] || PARTNER_TYPE_PILL.other
  const typeLabel = PARTNER_TYPE_LABELS[profile.partner_type] || 'Other'

  const salesTotalPages = Math.max(1, Math.ceil(profile.salesHistory.length / ROWS_PER_PAGE))
  const salesPaged = profile.salesHistory.slice((salesPage - 1) * ROWS_PER_PAGE, salesPage * ROWS_PER_PAGE)

  const attrTotalPages = Math.max(1, Math.ceil(profile.attributionHistory.length / ROWS_PER_PAGE))
  const attrPaged = profile.attributionHistory.slice((attrPage - 1) * ROWS_PER_PAGE, attrPage * ROWS_PER_PAGE)

  const custTotalPages = Math.max(1, Math.ceil(profile.customers.length / ROWS_PER_PAGE))
  const custPaged = profile.customers.slice((custPage - 1) * ROWS_PER_PAGE, custPage * ROWS_PER_PAGE)

  return (
    <FadeIn className="dashboard-page">
      <PageHeader
        backTo="/admin/team"
        backLabel="Team"
        title={profile.name}
        subtitle={`📞 ${profile.phone || 'N/A'} · joined ${profile.joined_at ? formatDateDDMMYY(profile.joined_at) : 'N/A'}`}
        onRefresh={() => setTick((t) => t + 1)}
      />

      {/* SECTION HEADER — status, type badge, contact actions */}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <span className={`inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-semibold ${active ? 'bg-emerald-400/15 text-emerald-600' : 'bg-amber-400/15 text-amber-700'}`}>
          {active ? '🟢 Active' : '🟡 Inactive'}
        </span>
        <span className={`inline-flex items-center rounded-full border px-3 py-1.5 text-sm font-semibold ${typePill}`}>{typeLabel}</span>
        <a href={`tel:${profile.phone}`} className="rounded-full border border-emerald-300/20 bg-emerald-400/10 px-3 py-1.5 text-sm font-semibold text-emerald-100 transition hover:bg-emerald-400/20">📞 Call</a>
        <a href={`sms:${profile.phone}`} className="rounded-full border border-indigo-300/20 bg-indigo-400/10 px-3 py-1.5 text-sm font-semibold text-indigo-500 transition hover:bg-indigo-400/20">💬 SMS</a>
      </div>

      {/* TIME RANGE — affects every section below */}
      <div className="mb-4">
        <label className="mr-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Time range</label>
        <select value={range} onChange={(e) => setRange(e.target.value)} className="dashboard-select inline-block !w-auto">
          {DRILLDOWN_RANGES.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>

      {/* SECTION A — Overview KPIs */}
      <div className="mb-6 grid grid-cols-2 gap-2 lg:grid-cols-4">
        <StatTile label="Received"  value={profile.totals.assigned.toLocaleString()} color="indigo" />
        <StatTile label="Sold"      value={profile.totals.sold.toLocaleString()} color="emerald" />
        <StatTile label="Returned"  value={profile.totals.retracted.toLocaleString()} color="amber" />
        <StatTile label="Revenue"   value={`₹${profile.totals.revenue.toLocaleString()}`} color="green" />
      </div>

      {/* SECTION B — Variant breakdown */}
      <div className="mb-6 grid grid-cols-1 gap-3 sm:grid-cols-2">
        <VariantBreakdownCard data={profile.variants.multigrain} speed={profile.sellingSpeed.multigrain} />
        <VariantBreakdownCard data={profile.variants.plain} speed={profile.sellingSpeed.plain} />
      </div>

      {/* SECTION C — Selling speed */}
      <SellingSpeedSection speed={profile.sellingSpeed} />

      {/* SECTION C2 — Sell speed breakdown (per shelf day) */}
      {profile.sellingSpeed.byDay && <SellSpeedBreakdown speed={profile.sellingSpeed} />}

      {/* Current stock — shelf life status */}
      {isDemo && <CurrentStockSection partnerId={id} />}

      {/* Partner margin — admin-only to edit. */}
      {!isDemo && (
        <PartnerMarginCard
          partnerId={id}
          profile={profile}
          canEdit={isAdmin}
          onSaved={() => setTick((t) => t + 1)}
        />
      )}

      {/* Received stock countdowns + expiry → unsold (Stage 7). admin/sales can record. */}
      {!isDemo && <PartnerUnsold partnerId={id} canManage={isAdminOrSales} />}

      {/* Credit / payments ledger (read-only here; verification lives on /admin/payments). */}
      {!isDemo && <PartnerPayments partnerId={id} mode="admin" />}

      {/* SECTION D — Customer log */}
      <section className="mb-6">
        <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Customer log</h2>
          <p className="text-sm text-slate-400">
            <span className="font-semibold text-slate-100">{profile.customerStats.unique}</span> customers ·
            {' '}<span className="text-emerald-300">{profile.customerStats.withPhone} with phone</span> ·
            {' '}<span className="text-slate-400">{profile.customerStats.withoutPhone} without</span>
          </p>
        </div>
        {profile.customers.length === 0 ? (
          <div className="dashboard-subpanel rounded-[20px] px-5 py-6 text-center text-sm text-slate-400">No customers in this period.</div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="dashboard-table min-w-full">
                <thead>
                  <tr>
                    <Th>Customer</Th><Th>Phone</Th><Th>Edition</Th><Th right>Units</Th><Th right>Revenue</Th><Th>Date</Th>
                  </tr>
                </thead>
                <tbody>
                  {custPaged.map((c) => (
                    <tr key={c.id}>
                      <td className="px-3 py-2 font-medium text-slate-100">{c.name}</td>
                      <td className="px-3 py-2 text-slate-300">{c.contact || <span className="text-slate-400">—</span>}</td>
                      <td className="px-3 py-2"><VariantPill variant={c.variant} label={c.variant_label} /></td>
                      <td className="px-3 py-2 text-right font-semibold text-emerald-200">{c.units}</td>
                      <td className="px-3 py-2 text-right font-mono text-indigo-200">₹{c.revenue.toLocaleString()}</td>
                      <td className="px-3 py-2 text-slate-400">{formatDateDDMMYY(c.date)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-2 md:hidden">
              {custPaged.map((c) => (
                <div key={c.id} className="dashboard-subpanel rounded-[20px] px-4 py-3">
                  <div className="flex items-center justify-between">
                    <p className="font-semibold text-slate-100">{c.name}</p>
                    <p className="text-sm text-slate-400">{formatDateDDMMYY(c.date)}</p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <VariantPill variant={c.variant} label={c.variant_label} />
                    <span className="text-sm font-semibold text-emerald-200">{c.units} units</span>
                    <span className="text-sm font-mono text-indigo-200">₹{c.revenue.toLocaleString()}</span>
                    {c.contact && <span className="text-sm text-slate-400">📞 {c.contact}</span>}
                  </div>
                </div>
              ))}
            </div>
            <Pagination page={custPage} totalPages={custTotalPages} onChange={setCustPage} />
          </>
        )}
      </section>

      {/* SECTION E — Remarks / notes */}
      <RemarksSection
        partnerId={id}
        remarks={profile.remarks}
        canAdd={isAdminOrSales}
        isDemo={isDemo}
        authorName={me?.full_name || 'You'}
        onAdded={() => setTick((t) => t + 1)}
      />

      {/* SECTION F — Sales history */}
      <section className="mb-6">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Sales history</h2>
        {profile.salesHistory.length === 0 ? (
          <div className="dashboard-subpanel rounded-[20px] px-5 py-6 text-center text-sm text-slate-400">No sales in this period.</div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="dashboard-table min-w-full">
                <thead>
                  <tr><Th>Date</Th><Th>Edition</Th><Th right>Units</Th><Th right>Revenue</Th><Th>Customer</Th><Th right>Days</Th></tr>
                </thead>
                <tbody>
                  {salesPaged.map((s) => (
                    <tr key={s.id}>
                      <td className="px-3 py-2 text-slate-300">{formatDateDDMMYY(s.date)}</td>
                      <td className="px-3 py-2"><VariantPill variant={s.variant} label={s.variant_label} /></td>
                      <td className="px-3 py-2 text-right font-semibold text-emerald-200">{s.units}</td>
                      <td className="px-3 py-2 text-right font-mono text-indigo-200">₹{s.revenue.toLocaleString()}</td>
                      <td className="px-3 py-2 text-slate-300">{s.customer}</td>
                      <td className="px-3 py-2 text-right text-slate-400">{s.days_to_sell}d</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-2 md:hidden">
              {salesPaged.map((s) => (
                <div key={s.id} className="dashboard-subpanel rounded-[20px] px-4 py-3">
                  <div className="flex items-center justify-between">
                    <p className="font-semibold text-slate-100">{s.customer}</p>
                    <p className="text-sm text-slate-400">{formatDateDDMMYY(s.date)}</p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <VariantPill variant={s.variant} label={s.variant_label} />
                    <span className="text-sm font-semibold text-emerald-200">{s.units} units</span>
                    <span className="text-sm font-mono text-indigo-200">₹{s.revenue.toLocaleString()}</span>
                    <span className="text-sm text-slate-400">{s.days_to_sell}d</span>
                  </div>
                </div>
              ))}
            </div>
            <Pagination page={salesPage} totalPages={salesTotalPages} onChange={setSalesPage} />
          </>
        )}
      </section>

      {/* SECTION G — Retraction / return history */}
      <section className="mb-6">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Retraction history</h2>
        {profile.attributionHistory.length === 0 ? (
          <div className="dashboard-subpanel rounded-[20px] px-5 py-6 text-center text-sm text-slate-400">No retractions in this period.</div>
        ) : (
          <>
            <div className="hidden md:block overflow-x-auto">
              <table className="dashboard-table min-w-full">
                <thead>
                  <tr><Th>Date</Th><Th>Edition</Th><Th right>Units</Th><Th>Reason</Th><Th>Diverted to</Th><Th>Notes</Th></tr>
                </thead>
                <tbody>
                  {attrPaged.map((r) => (
                    <tr key={r.id}>
                      <td className="px-3 py-2 text-slate-300">{formatDateDDMMYY(r.date)}</td>
                      <td className="px-3 py-2"><VariantPill variant={r.variant} label={r.variant_label} /></td>
                      <td className="px-3 py-2 text-right font-semibold text-amber-200">{r.units}</td>
                      <td className="px-3 py-2">
                        <span className={`inline-flex rounded-full border px-2 py-0.5 text-sm font-semibold ${REASON_PILL[r.reason] || REASON_PILL.other}`}>{r.reason_label}</span>
                      </td>
                      <td className="px-3 py-2 text-slate-300">{DIVERTED_LABEL[r.diverted_to] || '—'}</td>
                      <td className="px-3 py-2 max-w-[260px] truncate text-slate-400" title={r.notes}>{r.notes || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="space-y-2 md:hidden">
              {attrPaged.map((r) => (
                <div key={r.id} className="dashboard-subpanel rounded-[20px] px-4 py-3">
                  <div className="flex items-center justify-between">
                    <VariantPill variant={r.variant} label={r.variant_label} />
                    <p className="text-sm text-slate-400">{formatDateDDMMYY(r.date)}</p>
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <span className={`inline-flex rounded-full border px-2 py-0.5 text-sm font-semibold ${REASON_PILL[r.reason] || REASON_PILL.other}`}>{r.reason_label}</span>
                    <span className="text-sm font-semibold text-amber-200">{r.units} units</span>
                    <span className="text-sm text-slate-400">→ {DIVERTED_LABEL[r.diverted_to] || '—'}</span>
                  </div>
                  {r.notes && <p className="mt-2 text-sm text-slate-400">{r.notes}</p>}
                </div>
              ))}
            </div>
            <Pagination page={attrPage} totalPages={attrTotalPages} onChange={setAttrPage} />
          </>
        )}
      </section>

      {/* SECTION H — Monthly performance chart */}
      <section className="mb-6">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Monthly performance</h2>
        <MonthlyLineChart data={profile.monthly} />
      </section>
    </FadeIn>
  )
}

const DIVERTED_LABEL = {
  food_stalls: 'Food Stalls',
  b2b: 'B2B Channels',
  disposed: 'Disposed',
  other: 'Other',
}

function Th({ children, right }) {
  return (
    <th className={`border-b border-[#E8E0D4] px-3 py-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400 ${right ? 'text-right' : 'text-left'}`}>
      {children}
    </th>
  )
}

function SellingSpeedSection({ speed }) {
  const dist = speed.distribution
  const pct = (n) => (dist.total > 0 ? Math.round((n / dist.total) * 100) : 0)
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Selling speed</h2>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {[speed.multigrain, speed.plain].map((s) => (
          <div key={s.variant} className="dashboard-subpanel rounded-[20px] p-4">
            <div className="flex items-center gap-2">
              <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: s.variant === 'plain' ? '#FBF3D4' : '#024628' }} />
              <p className="font-semibold text-slate-100">{s.label}</p>
              <span className="ml-auto text-sm text-slate-400">{s.count} sales</span>
            </div>
            <div className="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
              <div className="rounded-[12px] bg-[#F0EBE3] px-2 py-1.5">
                <p className="text-sm uppercase tracking-[0.16em] text-slate-400">Avg</p>
                <p className="mt-0.5 font-semibold text-slate-100">{s.avg}d</p>
              </div>
              <div className="rounded-[12px] bg-[#F0EBE3] px-2 py-1.5">
                <p className="text-sm uppercase tracking-[0.16em] text-slate-400">Fastest</p>
                <p className="mt-0.5 font-semibold text-emerald-200">{s.fastest}d</p>
              </div>
              <div className="rounded-[12px] bg-[#F0EBE3] px-2 py-1.5">
                <p className="text-sm uppercase tracking-[0.16em] text-slate-400">Slowest</p>
                <p className="mt-0.5 font-semibold text-amber-200">{s.slowest}d</p>
              </div>
            </div>
          </div>
        ))}
      </div>
      <div className="mt-3 dashboard-subpanel rounded-[20px] p-4">
        <p className="mb-3 text-sm font-semibold uppercase tracking-[0.16em] text-slate-400">Sold within</p>
        <div className="grid grid-cols-3 gap-2 text-center">
          <SpeedBucket label="≤ 1 day"  value={dist.within1}     pct={pct(dist.within1)} color="bg-emerald-400" />
          <SpeedBucket label="2 days"   value={dist.within2}     pct={pct(dist.within2)} color="bg-indigo-400" />
          <SpeedBucket label="3+ days"  value={dist.within3plus} pct={pct(dist.within3plus)} color="bg-amber-400" />
        </div>
      </div>
    </section>
  )
}

// Color for a shelf-day bar: day 1 fresh/bright, mid days green, the final day
// red (or amber for the 3-day Multi-Grain whose last day is a discount day),
// and the penultimate day amber for longer (Plain) shelf lives.
function dayBarColor(day, total) {
  // Tokens, not literals: #34d399 measured 1.62:1 and #D97706 2.68:1 against
  // the #F0EBE3 track — under the 3:1 a non-text bar needs.
  if (day === 1) return 'var(--color-emerald-400)'   // fastest
  if (day === total) return total <= 3 ? 'var(--color-amber-600)' : 'var(--color-rose-600)'
  if (total > 3 && day === total - 1) return 'var(--color-amber-600)'
  return 'var(--color-emerald-500)'                  // still fresh
}

function SellSpeedBreakdown({ speed }) {
  const byDay = speed.byDay
  // "Sell By" options span the largest variant shelf life.
  const maxDays = Math.max(byDay.multigrain.totalDays, byDay.plain.totalDays)
  const [sellBy, setSellBy] = useState('all')
  const cutoff = sellBy === 'all' ? maxDays : Number(sellBy)

  const variants = [byDay.multigrain, byDay.plain].map((b, i) => ({
    ...b,
    label: i === 0 ? 'Multi-Grain' : 'Plain',
    dot: i === 0 ? '#024628' : '#FBF3D4',
    // Cumulative % of units sold by the selected cutoff day.
    soldByCutoff: b.totalUnits > 0
      ? Math.round((b.days.filter((d) => d.day <= cutoff).reduce((s, d) => s + d.units, 0) / b.totalUnits) * 100)
      : 0,
  }))

  return (
    <section className="mb-6">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Sell speed breakdown</h2>
        <div className="flex items-center gap-2">
          <label className="text-sm font-semibold uppercase tracking-[0.14em] text-slate-400">Sell by</label>
          <select value={sellBy} onChange={(e) => setSellBy(e.target.value)} className="dashboard-select !w-auto">
            <option value="all">All days</option>
            {Array.from({ length: maxDays }, (_, i) => i + 1).map((d) => (
              <option key={d} value={d}>Day {d}</option>
            ))}
          </select>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {variants.map((v) => {
          const maxPct = Math.max(1, ...v.days.map((d) => d.pct))
          return (
            <div key={v.label} className="dashboard-subpanel rounded-[20px] p-4">
              <div className="flex items-center gap-2">
                <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: v.dot }} />
                <p className="font-semibold text-slate-100">{v.label}</p>
                <span className="ml-auto text-sm text-slate-400">{v.totalUnits} sold · {formatShelfLife(v.shelfLifeDays)} shelf</span>
              </div>

              <div className="mt-3 space-y-1.5">
                {v.days.map((d) => {
                  const dimmed = d.day > cutoff
                  return (
                    <div key={d.day} className={`flex items-center gap-2 ${dimmed ? 'opacity-35' : ''}`}>
                      <span className="w-12 shrink-0 text-sm font-semibold text-slate-400">Day {d.day}</span>
                      <div className="h-3 flex-1 overflow-hidden rounded-full bg-[#F0EBE3]">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${(d.pct / maxPct) * 100}%`, backgroundColor: dayBarColor(d.day, v.totalDays) }}
                        />
                      </div>
                      <span className="w-16 shrink-0 text-right text-sm text-slate-400">
                        <span className="font-semibold text-slate-100">{d.units}</span> · {d.pct}%
                      </span>
                    </div>
                  )
                })}
              </div>

              <p className="mt-3 rounded-[12px] bg-[#F0EBE3] px-3 py-2 text-sm text-slate-400">
                Average sell time: <span className="font-semibold text-slate-100">{v.avgSellDay} day{v.avgSellDay === 1 ? '' : 's'}</span>
                {sellBy !== 'all' && (
                  <> · <span className="font-semibold text-emerald-300">{v.soldByCutoff}%</span> sold by Day {cutoff}</>
                )}
              </p>
            </div>
          )
        })}
      </div>

      <p className="mt-3 text-sm text-slate-400">
        Average sell time — <span className="font-semibold text-slate-100">MG {byDay.multigrain.avgSellDay} days</span>
        {' '}/ <span className="font-semibold text-slate-100">Plain {byDay.plain.avgSellDay} days</span>
      </p>
    </section>
  )
}

function SpeedBucket({ label, value, pct, color }) {
  return (
    <div className="rounded-[12px] bg-[#F0EBE3] px-2 py-2">
      <p className="text-sm uppercase tracking-[0.16em] text-slate-400">{label}</p>
      <p className="mt-0.5 text-lg font-semibold text-slate-100">{value}</p>
      <div className="mt-1 h-1.5 w-full overflow-hidden rounded-full bg-[#F0EBE3]">
        <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
      </div>
      <p className="mt-1 text-sm text-slate-400">{pct}%</p>
    </div>
  )
}

function RemarksSection({ partnerId, remarks, canAdd, isDemo, authorName, onAdded }) {
  const [text, setText] = useState('')
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState(null)

  const submit = useCallback(async () => {
    if (!text.trim()) return
    if (isDemo) { demoBlock('Adding remarks is disabled in demo mode'); return }
    setSaving(true)
    setErr(null)
    try {
      const { error } = await supabase.from('partner_remarks').insert({
        partner_id: partnerId,
        author: authorName,
        text: text.trim(),
      })
      if (error) throw error
      setText('')
      onAdded?.()
    } catch (e) {
      setErr(e.message || 'Could not save remark')
    } finally {
      setSaving(false)
    }
  }, [text, isDemo, partnerId, authorName, onAdded])

  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Remarks &amp; notes</h2>
      {canAdd && (
        <div className="mb-3 dashboard-subpanel rounded-[20px] p-3">
          <textarea
            value={text}
            onChange={(e) => setText(e.target.value)}
            rows={2}
            placeholder="Add a remark about this partner…"
            className="dashboard-textarea w-full"
          />
          {err && <p className="mt-1 text-sm text-rose-200">{err}</p>}
          <div className="mt-2 flex justify-end">
            <button
              onClick={submit}
              disabled={saving || !text.trim()}
              className="rounded-full bg-emerald-600 px-4 py-1.5 text-sm font-semibold text-[#fbf3d4] transition hover:bg-emerald-500 disabled:opacity-40"
            >
              {saving ? 'Saving…' : 'Add remark'}
            </button>
          </div>
        </div>
      )}
      {remarks.length === 0 ? (
        <div className="dashboard-subpanel rounded-[20px] px-5 py-6 text-center text-sm text-slate-400">No remarks yet.</div>
      ) : (
        <div className="space-y-2">
          {remarks.map((r) => (
            <div key={r.id} className="dashboard-subpanel rounded-[20px] px-4 py-3">
              <div className="flex items-center justify-between">
                <p className="text-sm font-semibold text-slate-100">
                  {r.author}
                  {r.author_role && <span className="ml-2 text-sm font-medium uppercase tracking-[0.12em] text-slate-400">{r.author_role}</span>}
                </p>
                <p className="text-sm text-slate-400">{formatDateDDMMYY(r.date)}</p>
              </div>
              <p className="mt-1 text-sm text-slate-300">{r.text}</p>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

const STATUS_DOT = { active: 'bg-emerald-400', expiring_soon: 'bg-amber-400', expired: 'bg-rose-400' }
const STATUS_TEXT = { active: 'text-emerald-200', expiring_soon: 'text-amber-200', expired: 'text-rose-200' }
const STATUS_LABEL = { active: 'Active', expiring_soon: 'Expiring Soon', expired: 'Expired' }

function CurrentStockSection({ partnerId }) {
  const ctaRows = useMemo(
    () => demoCTAData().filter((r) => r.partner_id === partnerId),
    [partnerId],
  )
  if (ctaRows.length === 0) return null
  return (
    <section className="mb-6">
      <h2 className="mb-2 text-sm font-semibold uppercase tracking-[0.18em] text-slate-400">Current Stock</h2>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {ctaRows.map((row) => {
          // Demo rows carry the shelfInfo the live page derives from the
          // server's expiry, so the percentage and the "Nd life" label come
          // from the row rather than from a constant in this file.
          const info = row.shelf || {}
          const pct = Number.isFinite(info.pctUsed) ? 100 - info.pctUsed : 0
          return (
            <div key={row.id} className="dashboard-subpanel rounded-[18px] p-3">
              <div className="mb-2 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className={`h-2 w-2 rounded-full ${STATUS_DOT[row.status]}`} />
                  <span className={`text-sm font-semibold ${STATUS_TEXT[row.status]}`}>{STATUS_LABEL[row.status]}</span>
                </div>
                <span className="text-sm text-slate-400">{row.variant_label} · {formatShelfLife(info.total)} life</span>
              </div>
              <div className="grid grid-cols-3 gap-1.5 text-center text-sm">
                <div className="rounded-[8px] bg-[#F0EBE3] px-1.5 py-1">
                  <p className="text-sm text-slate-400">Received</p>
                  <p className="font-semibold text-slate-100">{row.units_assigned}</p>
                </div>
                <div className="rounded-[8px] bg-[#F0EBE3] px-1.5 py-1">
                  <p className="text-sm text-slate-400">Sold</p>
                  <p className="font-semibold text-emerald-300">{row.units_sold}</p>
                </div>
                <div className="rounded-[8px] bg-[#F0EBE3] px-1.5 py-1">
                  <p className="text-sm text-slate-400">Left</p>
                  <p className={`font-semibold ${STATUS_TEXT[row.status]}`}>{row.units_remaining}</p>
                </div>
              </div>
              <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-[#F0EBE3]">
                <div className={`h-full rounded-full ${STATUS_DOT[row.status]}`} style={{ width: `${pct}%` }} />
              </div>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function VariantBreakdownCard({ data, speed }) {
  const isPlain = data.key === 'plain'
  return (
    <div className="dashboard-subpanel rounded-[20px] p-4">
      <div className="flex items-center gap-2">
        <span className="h-2.5 w-2.5 rounded-full" style={{ backgroundColor: isPlain ? '#FBF3D4' : '#024628' }} />
        <p className="font-semibold text-slate-100">{data.label}</p>
        <span className="ml-auto text-sm text-slate-400">₹{data.price}/unit</span>
      </div>
      <div className="mt-3 grid grid-cols-2 gap-2 text-sm">
        <Cell label="Received"  value={data.assigned}  className="text-slate-100" />
        <Cell label="Sold"      value={data.sold}      className="text-emerald-200" />
        <Cell label="Left"      value={data.left}      className="text-slate-200" />
        <Cell label="Returned"  value={data.retracted} className="text-rose-200" />
      </div>
      <div className="mt-3 flex justify-between text-sm">
        <span className="text-slate-400">Sell-through</span>
        <span className="font-semibold text-slate-100">{data.sellThrough.toFixed(0)}%</span>
      </div>
      <div className="flex justify-between text-sm">
        <span className="text-slate-400">Revenue</span>
        <span className="font-mono font-semibold text-indigo-200">₹{data.revenue.toLocaleString()}</span>
      </div>
      {speed && speed.count > 0 && (
        <div className="mt-2 flex justify-between text-sm">
          <span className="text-slate-400">Avg sell time</span>
          <span className="font-semibold text-slate-100">{speed.avg}d</span>
        </div>
      )}
    </div>
  )
}

function Cell({ label, value, className }) {
  return (
    <div className="rounded-[12px] bg-[#F0EBE3] px-2.5 py-1.5">
      <p className="text-sm uppercase tracking-[0.16em] text-slate-400">{label}</p>
      <p className={`mt-0.5 font-semibold ${className}`}>{value.toLocaleString()}</p>
    </div>
  )
}
