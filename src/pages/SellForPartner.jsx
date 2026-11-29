import { useCallback, useEffect, useMemo, useState } from 'react'
import { ShoppingCart, RefreshCw } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../context/AuthContext'
import UnitWheel from '../components/UnitWheel'
import RefreshButton from '../components/RefreshButton'
import useRefreshable from '../lib/useRefreshable'
import { logAuditEvent } from '../lib/audit'
import {
  getPartnerVariantAvailable,
  recordAgentSaleForPartner,
} from '../lib/partnerInventory'
import { getPriceSettings, priceMapOf } from '../lib/priceSettings'

// 10-digit Indian mobile — server RPC accepts anything; UI enforces this
// tighter format so buyer_contact is a usable phone number for follow-up.
const PHONE_RE = /^\d{10}$/

// ============================================================================
// Phase 4 (Change 4): Agent (or admin) records a sale ON BEHALF of a partner.
//
// THREE-BOX CASCADING FLOW (Raja's spec):
//   Box 1  SELECT PARTNER — lists ALL active partners, each option shows the
//          partner's current holdings summary ("Jat — MG 4 · PL 2", or
//          "— no units"). Selecting a partner populates Box 2.
//   Box 2  SELECT VARIANT — only variants the partner actually holds appear
//          (with unit count). Auto-selects if the partner holds exactly one.
//          Empty state ("This partner holds no units") + Box 3 disabled when
//          the partner holds nothing.
//   Box 3  SELECT UNITS  — capped at the partner's real available for the
//          selected variant. Resets whenever partner or variant changes.
//
// DATA: per-partner holdings come from the Phase-3 helper
// `partner_variant_available(p_partner, p_variant)` — the exact same RPC the
// atomic record_partner_sale / retract_from_partner guards use. Both admin +
// sales see all partners (per Raja's decision); record_agent_sale_for_partner
// itself already permits either caller for any partner.
//
// Nothing here changes the RPC or the stock logic. The `partner_insufficient_stock`
// bound remains the authoritative enforcement — this UI is belt-and-suspenders.
// ============================================================================

const CARD = 'rounded-xl border border-slate-800 bg-slate-900 p-4 sm:p-6 mb-6'

// Variant labels only. Unit price now lives in logistics.price_settings and
// is loaded once at mount into `prices` state, then passed explicitly to the
// RPC as p_unit_price so displayed-price === charged-price.
const VARIANTS = {
  multigrain: { name: 'Multi-Grain High Protein Bread', short: 'Multi-Grain' },
  plain: { name: 'Plain High Protein Bread', short: 'Plain' },
}

const VARIANT_KEYS = ['multigrain', 'plain']

function emptyForm() {
  return {
    partner_id: '',
    variant: '',
    units: 0,
    buyer_name: '',
    buyer_contact: '',
    buyer_location: '',
    customer_notes: '',
  }
}

async function listActivePartners() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, phone, role, status')
    .eq('role', 'partner')
    .order('full_name', { ascending: true })
  if (error) throw error
  return (data || []).filter((p) => (p.status || 'active') === 'active')
}

// Fetch one partner's per-variant holdings via the Phase-3 partner-available
// RPC. Kept in one place so Box 1's dropdown summaries + Box 3's cap always
// agree byte-for-byte with the server's atomic cap.
async function fetchHoldingsForPartner(partnerId) {
  const [mg, pl] = await Promise.all([
    getPartnerVariantAvailable(partnerId, 'multigrain'),
    getPartnerVariantAvailable(partnerId, 'plain'),
  ])
  return { multigrain: mg || 0, plain: pl || 0 }
}

function summariseHoldings(h) {
  if (!h) return '…'
  const total = (h.multigrain || 0) + (h.plain || 0)
  if (total <= 0) return '— no units'
  return `MG ${h.multigrain} · PL ${h.plain}`
}

export default function SellForPartner() {
  const { profile, isDemo } = useAuth()
  const [partners, setPartners] = useState([])
  const [loading, setLoading] = useState(true)
  // Per-partner holdings map { [partnerId]: { multigrain, plain } }. Fetched
  // once on mount for the Box-1 dropdown summaries; the SELECTED partner is
  // additionally refreshed on select + on the 30s poll so the Box-3 cap is
  // always live vs. concurrent sales/retracts elsewhere.
  const [holdingsByPartner, setHoldingsByPartner] = useState({})
  const [holdingsLoading, setHoldingsLoading] = useState(false)
  const [availLoading, setAvailLoading] = useState(false)
  const [form, setForm] = useState(emptyForm())
  const [submitting, setSubmitting] = useState(false)
  const [toast, setToast] = useState(null)
  const [errMsg, setErrMsg] = useState(null)
  // Prices loaded once at mount; the cached value is both DISPLAYED and
  // PASSED to the RPC, so an admin editing the price mid-session cannot
  // create a "shown != charged" mismatch for this open form.
  const [prices, setPrices] = useState(null)

  useEffect(() => {
    if (isDemo) return
    let alive = true
    getPriceSettings()
      .then((s) => { if (alive) setPrices(priceMapOf(s)) })
      .catch((e) => console.warn('SellForPartner: price settings load failed:', e.message))
    return () => { alive = false }
  }, [isDemo])

  const loadPartners = useCallback(async () => {
    if (isDemo) {
      setPartners([])
      setLoading(false)
      return
    }
    try {
      setLoading(true)
      const list = await listActivePartners()
      setPartners(list)
    } catch (e) {
      console.error('SellForPartner: failed to list partners', e)
      setPartners([])
    } finally {
      setLoading(false)
    }
  }, [isDemo])

  // Batch-load holdings for every partner in the dropdown. For a small partner
  // roster (typically <10) this is a handful of parallel RPCs and lets Box 1
  // show real numbers on FIRST render, not after each partner is picked.
  const loadAllHoldings = useCallback(async (partnerList) => {
    if (!partnerList || partnerList.length === 0) return
    setHoldingsLoading(true)
    try {
      const entries = await Promise.all(
        partnerList.map(async (p) => {
          try {
            return [p.id, await fetchHoldingsForPartner(p.id)]
          } catch (e) {
            console.warn(`SellForPartner: holdings load failed for ${p.id}`, e.message)
            return [p.id, { multigrain: 0, plain: 0 }]
          }
        }),
      )
      setHoldingsByPartner(Object.fromEntries(entries))
    } finally {
      setHoldingsLoading(false)
    }
  }, [])

  const refreshOnePartner = useCallback(async (partnerId) => {
    if (!partnerId) return
    setAvailLoading(true)
    try {
      const h = await fetchHoldingsForPartner(partnerId)
      setHoldingsByPartner((prev) => ({ ...prev, [partnerId]: h }))
    } catch (e) {
      console.error('SellForPartner: refresh availability failed', e)
    } finally {
      setAvailLoading(false)
    }
  }, [])

  useEffect(() => {
    loadPartners()
  }, [loadPartners])

  useEffect(() => {
    if (!loading && partners.length > 0) loadAllHoldings(partners)
  }, [loading, partners, loadAllHoldings])

  // Refresh the selected partner's holdings on selection change so the Box 3
  // cap is guaranteed current (initial batch may have been minutes ago).
  useEffect(() => {
    if (form.partner_id) refreshOnePartner(form.partner_id)
  }, [form.partner_id, refreshOnePartner])

  // 30s poll of the selected partner (focus/visibility included via hook)
  // keeps the cap live against concurrent sales/retracts elsewhere.
  useRefreshable(
    () => (form.partner_id ? refreshOnePartner(form.partner_id) : Promise.resolve()),
    { auto: !!form.partner_id, intervalMs: 30000 },
  )

  const selectedPartner = useMemo(
    () => partners.find((p) => p.id === form.partner_id) || null,
    [partners, form.partner_id],
  )

  const selectedHoldings = form.partner_id ? holdingsByPartner[form.partner_id] : null

  // Only variants the partner ACTUALLY holds appear in Box 2. Auto-select the
  // sole held variant when there's exactly one so the flow moves in one tap.
  const heldVariants = useMemo(() => {
    if (!selectedHoldings) return []
    return VARIANT_KEYS.filter((v) => (selectedHoldings[v] || 0) > 0)
  }, [selectedHoldings])

  useEffect(() => {
    // Auto-select the sole held variant; else drop back to '' so Box 2 always
    // reflects real held-only options.
    if (!form.partner_id) {
      if (form.variant !== '') setForm((f) => ({ ...f, variant: '', units: 0 }))
      return
    }
    if (heldVariants.length === 1 && form.variant !== heldVariants[0]) {
      setForm((f) => ({ ...f, variant: heldVariants[0], units: 0 }))
    } else if (heldVariants.length === 0 && form.variant !== '') {
      setForm((f) => ({ ...f, variant: '', units: 0 }))
    } else if (form.variant && !heldVariants.includes(form.variant)) {
      // Previously-picked variant is no longer held → reset.
      setForm((f) => ({ ...f, variant: '', units: 0 }))
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.partner_id, heldVariants.join(',')])

  const cap = form.variant && selectedHoldings ? selectedHoldings[form.variant] : 0
  const maxUnits = Number.isFinite(cap) ? Math.max(0, cap) : 0

  // Customer capture is now REQUIRED. buyer_name must be non-empty; buyer_contact
  // must be a 10-digit phone. buyer_location + notes stay optional.
  const buyerNameOk = form.buyer_name.trim().length > 0
  const buyerContactOk = PHONE_RE.test(form.buyer_contact.trim())

  const canSubmit =
    !!form.partner_id &&
    !!form.variant &&
    form.units > 0 &&
    form.units <= maxUnits &&
    buyerNameOk &&
    buyerContactOk &&
    !!prices &&
    !submitting &&
    !isDemo

  const onChange = (field, value) => {
    setForm((f) => ({ ...f, [field]: value }))
    setErrMsg(null)
  }

  const onPartnerChange = (partnerId) => {
    // New partner → reset the cascade (variant + units) so Box 2/3 don't carry
    // stale selections from the previous partner's holdings.
    setForm((f) => ({ ...f, partner_id: partnerId, variant: '', units: 0 }))
    setErrMsg(null)
  }

  const onVariantChange = (variantKey) => {
    // Reset units when switching variant so the cap always applies to the
    // right pool (the wheel's max prop is variant-scoped).
    setForm((f) => ({ ...f, variant: variantKey, units: 0 }))
    setErrMsg(null)
  }

  const onSubmit = async (e) => {
    e?.preventDefault?.()
    setErrMsg(null)
    if (!canSubmit) return
    if (!profile?.id) {
      setErrMsg('Not signed in')
      return
    }
    setSubmitting(true)
    try {
      const variantDef = VARIANTS[form.variant]
      const unitPrice = prices?.[form.variant] ?? null
      const receipt = await recordAgentSaleForPartner({
        agentId: profile.id,
        partnerId: form.partner_id,
        variant: form.variant,
        units: form.units,
        unitPrice,
        buyerName: form.buyer_name.trim(),
        buyerContact: form.buyer_contact.trim(),
        customerNotes: form.customer_notes.trim() || null,
      })

      // Post-RPC UPDATE of buyer_location. No RPC param exists for it and
      // adding one is out-of-scope here; `sales` UPDATE RLS (`is_admin_or_sales()`)
      // covers this caller. Missing location is silent — it's optional.
      const buyerLocation = form.buyer_location.trim()
      if (buyerLocation && receipt?.last_sale_id) {
        const { error: locErr } = await supabase
          .from('sales')
          .update({ buyer_location: buyerLocation })
          .eq('id', receipt.last_sale_id)
        if (locErr) {
          console.warn(
            `SellForPartner: buyer_location update failed for sale ${receipt.last_sale_id}:`,
            locErr.message,
          )
        }
      }

      await logAuditEvent({
        actionType: 'CREATE',
        entityType: 'sale',
        entityId: receipt?.last_sale_id || form.partner_id,
        category: 'partner',
        description: `Agent recorded ${form.units} × ${variantDef.short} sale for ${selectedPartner?.full_name || 'partner'} (buyer: ${form.buyer_name.trim()})`,
        newValues: {
          partner_id: form.partner_id,
          agent_id: profile.id,
          variant: form.variant,
          units: form.units,
          unit_price: unitPrice,
          buyer_name: form.buyer_name.trim(),
          buyer_contact: form.buyer_contact.trim(),
          buyer_location: buyerLocation || null,
        },
      })

      setToast(
        `Recorded ${form.units} × ${variantDef.short} sale for ${selectedPartner?.full_name || 'partner'}`,
      )
      setTimeout(() => setToast(null), 3000)

      // Reset units + buyer info; keep partner + variant selected so the agent
      // can log another sale for the same partner without picking again.
      setForm((f) => ({
        ...f,
        units: 0,
        buyer_name: '',
        buyer_contact: '',
        buyer_location: '',
        customer_notes: '',
      }))
      await refreshOnePartner(form.partner_id)
    } catch (err) {
      const msg = err?.message || String(err)
      if (msg.includes('partner_insufficient_stock')) {
        setErrMsg('Partner does not have enough stock in hand — refresh and try a smaller number.')
      } else if (err?.code === '42501' || msg.includes('Not authorized')) {
        setErrMsg('Not authorized. Only admin/sales can record a sale on behalf of a partner.')
      } else {
        setErrMsg(`Failed to record sale: ${msg}`)
      }
    } finally {
      setSubmitting(false)
    }
  }

  if (isDemo) {
    return (
      <div className="dashboard-page">
        <h1 className="dashboard-title flex items-center gap-2">
          <ShoppingCart className="h-6 w-6" /> Sell for Partner
        </h1>
        <div className={CARD}>
          <p className="text-slate-400">This flow is not available in demo mode.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="dashboard-page">
      <div className="mb-4 flex items-center justify-between gap-2">
        <div>
          <h1 className="dashboard-title flex items-center gap-2">
            <ShoppingCart className="h-6 w-6" /> Sell for Partner
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Record a sale from the partner&apos;s in-hand units. Draws down real assigned stock
            (bounded by the partner&apos;s aggregate) — no phantom rows can be created.
          </p>
        </div>
        <RefreshButton onClick={() => loadAllHoldings(partners)} />
      </div>

      <form onSubmit={onSubmit} className={CARD}>
        {/* ---------------------------------------------------------------- */}
        {/* BOX 1 — SELECT PARTNER                                            */}
        {/* All partners; each option shows the real holdings summary from    */}
        {/* partner_variant_available (Phase-3 RPC). Selecting cascades.      */}
        {/* ---------------------------------------------------------------- */}
        <section className="rounded-lg border border-slate-800 bg-slate-950/40 p-4">
          <header className="mb-2 flex items-baseline justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                Step 1
              </p>
              <h2 className="text-sm font-semibold text-slate-100">Select partner</h2>
            </div>
            <p className="text-[11px] text-slate-400">
              {holdingsLoading ? 'Loading holdings…' : 'Numbers show real in-hand units'}
            </p>
          </header>
          {/* Inline <label>+<select>: FormField discards children (renders its
              own <input> for unknown types) — using it here silently produced
              a text input instead of the dropdown. */}
          <div className="mb-1">
            <label
              htmlFor="sfp-partner"
              className="mb-1 block text-xs font-semibold text-slate-300"
            >
              Partner<span className="ml-1 text-rose-400">*</span>
            </label>
            <select
              id="sfp-partner"
              className="dashboard-select"
              value={form.partner_id}
              onChange={(e) => onPartnerChange(e.target.value)}
              disabled={loading}
              required
            >
              <option value="">
                {loading
                  ? 'Loading partners…'
                  : partners.length === 0
                  ? 'No partners available'
                  : 'Choose a partner'}
              </option>
              {partners.map((p) => {
                const summary = summariseHoldings(holdingsByPartner[p.id])
                return (
                  <option key={p.id} value={p.id}>
                    {p.full_name || 'Unnamed'} — {summary}
                  </option>
                )
              })}
            </select>
          </div>
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* BOX 2 — SELECT VARIANT                                            */}
        {/* Only variants this partner actually holds. Auto-selects if only  */}
        {/* one is held. Empty state when they hold nothing.                  */}
        {/* ---------------------------------------------------------------- */}
        <section className="mt-4 rounded-lg border border-slate-800 bg-slate-950/40 p-4">
          <header className="mb-2 flex items-baseline justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                Step 2
              </p>
              <h2 className="text-sm font-semibold text-slate-100">Select edition</h2>
            </div>
            <p className="text-[11px] text-slate-400">
              {selectedPartner
                ? availLoading
                  ? 'Refreshing…'
                  : `From ${selectedPartner.full_name || 'partner'}'s in-hand only`
                : 'Pick a partner first'}
            </p>
          </header>

          {!form.partner_id ? (
            <div className="rounded-md border border-dashed border-slate-700 bg-slate-950/30 px-3 py-4 text-center text-sm text-slate-400">
              Pick a partner in Step 1 to see their held editions.
            </div>
          ) : heldVariants.length === 0 ? (
            <div className="rounded-md border border-slate-800 bg-slate-950/40 px-3 py-4 text-center text-sm text-amber-200">
              This partner holds no units. Nothing to sell.
            </div>
          ) : (
            <div className="mb-1">
              <label
                htmlFor="sfp-variant"
                className="mb-1 block text-xs font-semibold text-slate-300"
              >
                Edition<span className="ml-1 text-rose-400">*</span>
              </label>
              <select
                id="sfp-variant"
                className="dashboard-select"
                value={form.variant}
                onChange={(e) => onVariantChange(e.target.value)}
                required
              >
                {heldVariants.length > 1 && (
                  <option value="">Choose an edition</option>
                )}
                {heldVariants.map((v) => (
                  <option key={v} value={v}>
                    {VARIANTS[v].short} ({selectedHoldings?.[v] || 0} available)
                  </option>
                ))}
              </select>
            </div>
          )}
        </section>

        {/* ---------------------------------------------------------------- */}
        {/* BOX 3 — SELECT UNITS                                              */}
        {/* Capped at partner_variant_available for the (partner, variant).   */}
        {/* Server-side bound still enforces partner_insufficient_stock.      */}
        {/* ---------------------------------------------------------------- */}
        <section className="mt-4 rounded-lg border border-slate-800 bg-slate-950/40 p-4">
          <header className="mb-2 flex items-baseline justify-between gap-2">
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wide text-emerald-300">
                Step 3
              </p>
              <h2 className="text-sm font-semibold text-slate-100">Select units</h2>
            </div>
            <p className="text-[11px] text-slate-400">
              {form.partner_id && form.variant
                ? `${maxUnits} available`
                : 'Complete Steps 1 & 2'}
            </p>
          </header>

          {!form.partner_id || !form.variant ? (
            <div className="rounded-md border border-dashed border-slate-700 bg-slate-950/30 px-3 py-4 text-center text-sm text-slate-400">
              {!form.partner_id
                ? 'Pick a partner in Step 1.'
                : heldVariants.length === 0
                ? 'Partner holds no units.'
                : 'Pick a variant in Step 2.'}
            </div>
          ) : maxUnits <= 0 ? (
            <div className="rounded-md border border-slate-800 bg-slate-950/40 px-3 py-4 text-center text-sm text-slate-400">
              Partner has 0 units in hand for {VARIANTS[form.variant].short}.
            </div>
          ) : (
            <div className="mb-1">
              <label className="mb-1 block text-xs font-semibold text-slate-300">
                Units to record as sold (max {maxUnits})
                <span className="ml-1 text-rose-400">*</span>
              </label>
              <UnitWheel
                value={form.units}
                onChange={(v) => onChange('units', v)}
                min={0}
                max={maxUnits}
                hint="Server enforces the cap"
              />
              {prices && form.units > 0 && (
                <p className="mt-2 text-xs text-slate-400">
                  {form.units} × ₹{prices[form.variant]} ={' '}
                  <span className="font-semibold text-slate-200">
                    ₹{form.units * prices[form.variant]}
                  </span>{' '}
                  <span className="text-slate-400">
                    · unit price from Central Stock settings
                  </span>
                </p>
              )}
            </div>
          )}
        </section>

        {/* Buyer capture — REQUIRED (name + 10-digit phone) so every sale row
            has a real customer attached. Location + notes stay optional. */}
        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="mb-1">
            <label
              htmlFor="sfp-buyer-name"
              className="mb-1 block text-xs font-semibold text-slate-300"
            >
              Buyer name<span className="ml-1 text-rose-400">*</span>
            </label>
            <input
              id="sfp-buyer-name"
              className="dashboard-input"
              type="text"
              value={form.buyer_name}
              onChange={(e) => onChange('buyer_name', e.target.value)}
              placeholder="Customer name"
              maxLength={120}
              required
            />
          </div>
          <div className="mb-1">
            <label
              htmlFor="sfp-buyer-contact"
              className="mb-1 block text-xs font-semibold text-slate-300"
            >
              Buyer phone<span className="ml-1 text-rose-400">*</span>
            </label>
            <input
              id="sfp-buyer-contact"
              className="dashboard-input"
              type="tel"
              inputMode="numeric"
              pattern="[0-9]{10}"
              value={form.buyer_contact}
              onChange={(e) => onChange('buyer_contact', e.target.value.replace(/\D/g, '').slice(0, 10))}
              placeholder="10-digit mobile"
              maxLength={10}
              required
            />
            {form.buyer_contact.length > 0 && !buyerContactOk && (
              <p className="mt-1 text-[11px] text-rose-200">
                Enter a 10-digit phone number.
              </p>
            )}
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="mb-1">
            <label
              htmlFor="sfp-buyer-location"
              className="mb-1 block text-xs font-semibold text-slate-300"
            >
              Buyer location <span className="text-slate-400">(optional)</span>
            </label>
            <input
              id="sfp-buyer-location"
              className="dashboard-input"
              type="text"
              value={form.buyer_location}
              onChange={(e) => onChange('buyer_location', e.target.value)}
              placeholder="Area / landmark"
              maxLength={200}
            />
          </div>
          <div className="mb-1">
            <label
              htmlFor="sfp-notes"
              className="mb-1 block text-xs font-semibold text-slate-300"
            >
              Notes <span className="text-slate-400">(optional)</span>
            </label>
            <textarea
              id="sfp-notes"
              className="dashboard-input min-h-[38px]"
              value={form.customer_notes}
              onChange={(e) => onChange('customer_notes', e.target.value)}
              placeholder="Anything worth remembering for this sale"
              maxLength={500}
            />
          </div>
        </div>

        {errMsg && (
          <div className="mt-4 rounded-lg border border-rose-500/40 bg-rose-500/10 px-3 py-2 text-sm text-rose-200">
            {errMsg}
          </div>
        )}

        <div className="mt-6 flex flex-wrap items-center justify-between gap-3">
          <div className="text-xs text-slate-400">
            Attributed to{' '}
            <span className="font-semibold text-slate-300">
              {profile?.full_name || 'you'}
            </span>{' '}
            (agent_id stamped on any converted rows)
          </div>
          <button
            type="submit"
            disabled={!canSubmit}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-[#fbf3d4] transition hover:bg-emerald-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {submitting ? (
              <>
                <RefreshCw className="h-4 w-4 animate-spin" /> Recording…
              </>
            ) : (
              <>
                <ShoppingCart className="h-4 w-4" /> Record sale for partner
              </>
            )}
          </button>
        </div>
      </form>

      {toast && (
        <div className="fixed bottom-24 right-4 z-[60] rounded-lg bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-[#fbf3d4] shadow-lg ring-1 ring-emerald-400/40 md:bottom-16">
          {toast}
        </div>
      )}
    </div>
  )
}
