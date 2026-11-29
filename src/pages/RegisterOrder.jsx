import { useCallback, useEffect, useMemo, useState } from 'react'
import { ShoppingCart, Search, Loader2, Check, AlertTriangle } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { logAuditEvent } from '../lib/audit'
import { getCatalog, emptyOrderLines, orderTotalPaise } from '../lib/catalog'
import { lookupCustomerByPhone } from '../lib/websiteCustomers'
import { canLookupCustomerByPhone, formatPaise } from '../lib/customerAccess'
import { PageDescription } from '../components/PageHeader'

// ============================================================================
// REGISTER ORDER — all six products, one order, line items in sale_items.
// ----------------------------------------------------------------------------
// Prices are read from public.products AT RUNTIME (src/lib/catalog.js) and the
// number shown on screen is the number sent to the server as
// unit_price_paise. Never hardcode an MRP here: the website edits prices
// through its own admin and a baked-in figure is how a stale price reaches a
// receipt.
//
// The write goes through logistics.record_sale_with_items, which creates ONE
// order header, writes every line, and delegates the stock drawdown for
// 'multigrain' / 'high-protein' to the existing hardened record_partner_sale
// FIFO. If the drawdown fails for want of stock the whole order rolls back,
// so a partially-written order is not a state this screen can produce.
//
// KNOWN GAP, deliberately visible in the UI: only those two products have a
// stock model. The four newer products (buns, pizza bases) record line items
// with no stock accounting behind them, because central stock and partner
// assignments are modelled per variant and only those two variants exist.
//
// Requires SALE_ITEMS_AND_ADMIN_CUSTOMERS.sql to be applied. Until then the
// submit fails with "Could not find the function".
// ============================================================================

const STOCK_TRACKED = new Set(['multigrain', 'high-protein'])

async function listActivePartners() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, full_name, phone, role, status')
    .eq('role', 'partner')
    .order('full_name', { ascending: true })
  if (error) throw error
  return (data || []).filter((p) => (p.status || 'active') === 'active')
}

export default function RegisterOrder() {
  const { role } = useAuth()
  const mayLookup = canLookupCustomerByPhone(role)

  const [catalog, setCatalog] = useState([])
  const [lines, setLines] = useState([])
  const [partners, setPartners] = useState([])
  const [partnerId, setPartnerId] = useState('')
  const [buyerName, setBuyerName] = useState('')
  const [buyerPhone, setBuyerPhone] = useState('')
  const [notes, setNotes] = useState('')
  const [matches, setMatches] = useState(null)
  const [lookingUp, setLookingUp] = useState(false)
  const [lookupMsg, setLookupMsg] = useState('')
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [done, setDone] = useState(null)

  useEffect(() => {
    let alive = true
    ;(async () => {
      try {
        const [cat, ps] = await Promise.all([getCatalog(), listActivePartners()])
        if (!alive) return
        setCatalog(cat)
        setLines(emptyOrderLines(cat))
        setPartners(ps)
      } catch (e) {
        // The raw error used to go straight to the banner, so an unreachable
        // Supabase rendered the literal string "TypeError: Failed to fetch" to
        // a sales user mid-order. That is a network fault, not something they
        // can act on, and it says nothing about what is broken or what to do.
        //
        // This is NOT demo-mode logic: getCatalog() reads public.products at
        // runtime and does not check demo mode — only AuthContext does — so on
        // the deployed site the anon key reads the catalogue normally. The
        // fault is reachability, which is why the message talks about the
        // connection rather than the mode.
        if (!alive) return
        const offline = e instanceof TypeError || /failed to fetch|networkerror/i.test(e?.message || '')
        setError(
          offline
            ? 'Catalogue unavailable — could not reach the product catalogue. An order cannot be priced without it. Check the connection and refresh.'
            : e.message || 'Could not load the catalogue.',
        )
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => {
      alive = false
    }
  }, [])

  const setQty = (slug, next) => {
    setLines((prev) =>
      prev.map((l) =>
        l.slug === slug ? { ...l, qty: Math.max(0, Math.floor(Number(next) || 0)) } : l,
      ),
    )
  }

  const totalPaise = useMemo(() => orderTotalPaise(lines), [lines])
  const activeLines = useMemo(() => lines.filter((l) => l.qty > 0), [lines])

  const runLookup = useCallback(async () => {
    setLookupMsg('')
    setMatches(null)
    const digits = buyerPhone.replace(/[^0-9]/g, '')
    if (digits.length < 10) {
      setLookupMsg('Enter at least 10 digits to look a customer up.')
      return
    }
    setLookingUp(true)
    try {
      const found = await lookupCustomerByPhone(digits)
      setMatches(found)
      if (found.length === 0) {
        setLookupMsg('No website customer with that number — this will be a new buyer.')
      } else if (found.length === 1 && !buyerName.trim()) {
        setBuyerName(found[0].name || '')
      }
    } catch (e) {
      setLookupMsg(e.message || 'Lookup failed.')
    } finally {
      setLookingUp(false)
    }
  }, [buyerPhone, buyerName])

  const submit = async () => {
    setError('')
    setDone(null)
    if (!partnerId) {
      setError('Pick the partner this order is being sold from.')
      return
    }
    if (activeLines.length === 0) {
      setError('Add a quantity to at least one product.')
      return
    }
    setSaving(true)
    try {
      const items = activeLines.map((l) => ({
        slug: l.slug,
        qty: l.qty,
        // The displayed price IS the charged price. Same number, one source.
        unit_price_paise: l.unitPricePaise,
      }))
      const { data, error: rpcErr } = await supabase.rpc('record_sale_with_items', {
        p_partner: partnerId,
        p_buyer_name: buyerName.trim() || null,
        p_buyer_contact: buyerPhone.replace(/[^0-9]/g, '') || null,
        p_items: items,
        p_customer_notes: notes.trim() || null,
        p_agent_override: null,
      })
      if (rpcErr) throw rpcErr

      await logAuditEvent({
        actionType: 'CREATE',
        entityType: 'sale',
        entityId: data,
        category: 'partner',
        description: `Registered a ${activeLines.length}-product order (${formatPaise(totalPaise)})`,
        newValues: { sale_id: data, items },
      }).catch(() => {})

      setDone({ saleId: data, count: activeLines.length, totalPaise })
      setLines(emptyOrderLines(catalog))
      setBuyerName('')
      setBuyerPhone('')
      setNotes('')
      setMatches(null)
    } catch (e) {
      setError(e.message || 'Could not register the order.')
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <div className="dashboard-page flex min-h-[40vh] items-center justify-center">
        <div className="h-7 w-7 animate-spin rounded-full border-4 border-indigo-400 border-t-transparent" />
      </div>
    )
  }

  return (
    <div className="dashboard-page space-y-4">
      <header className="flex items-center gap-2">
        <ShoppingCart className="h-5 w-5 text-indigo-500" />
        <h1 className="text-lg font-semibold text-[#024628]">Register an order</h1>
      </header>
      <PageDescription />

      {done && (
        <div className="flex items-start gap-2 rounded-lg border border-emerald-500/30 bg-emerald-500/10 p-4 text-sm text-emerald-800">
          <Check className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p className="font-semibold">
              Order registered — {done.count} line{done.count === 1 ? '' : 's'},{' '}
              {formatPaise(done.totalPaise)}
            </p>
            <p className="mt-0.5 font-mono text-sm opacity-80">{done.saleId}</p>
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-4 text-sm text-rose-800">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
          <div>
            <p>{error}</p>
            {/function|does not exist|schema cache/i.test(error) && (
              <p className="mt-1 text-sm">
                SALE_ITEMS_AND_ADMIN_CUSTOMERS.sql has not been applied yet —
                logistics.record_sale_with_items() does not exist.
              </p>
            )}
          </div>
        </div>
      )}

      {/* ---------------------------------------------------------- buyer */}
      <section className="space-y-3 rounded-xl border border-[#E8E0D4] bg-white p-4">
        <h2 className="text-sm font-semibold uppercase tracking-[0.12em] text-slate-400">
          Buyer
        </h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-400">Partner</span>
            <select
              value={partnerId}
              onChange={(e) => setPartnerId(e.target.value)}
              className="h-9 w-full rounded-lg border border-[#E8E0D4] bg-white px-2 text-sm text-[#1D1D1F]"
            >
              <option value="">Select a partner…</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name || p.id}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-400">
              Phone {mayLookup && <span className="text-slate-400">— look up to attach</span>}
            </span>
            <div className="flex gap-2">
              <input
                value={buyerPhone}
                onChange={(e) => setBuyerPhone(e.target.value)}
                inputMode="numeric"
                placeholder="10 digits"
                className="h-9 w-full rounded-lg border border-[#E8E0D4] bg-white px-2 text-sm text-[#1D1D1F]"
              />
              {mayLookup && (
                <button
                  type="button"
                  onClick={runLookup}
                  disabled={lookingUp}
                  className="inline-flex h-9 shrink-0 items-center gap-1 rounded-lg border border-[#E8E0D4] bg-white px-3 text-sm font-semibold text-slate-400 disabled:opacity-50"
                >
                  {lookingUp ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <Search className="h-3.5 w-3.5" />
                  )}
                  Find
                </button>
              )}
            </div>
          </label>

          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-400">Name</span>
            <input
              value={buyerName}
              onChange={(e) => setBuyerName(e.target.value)}
              className="h-9 w-full rounded-lg border border-[#E8E0D4] bg-white px-2 text-sm text-[#1D1D1F]"
            />
          </label>

          <label className="block">
            <span className="mb-1 block text-sm font-medium text-slate-400">Notes</span>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              className="h-9 w-full rounded-lg border border-[#E8E0D4] bg-white px-2 text-sm text-[#1D1D1F]"
            />
          </label>
        </div>

        {lookupMsg && <p className="text-sm text-slate-400">{lookupMsg}</p>}
        {matches && matches.length > 0 && (
          <ul className="space-y-1">
            {matches.map((m) => (
              <li key={m.id}>
                <button
                  type="button"
                  onClick={() => setBuyerName(m.name || '')}
                  className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-2 py-1 text-sm font-medium text-emerald-800"
                >
                  Use “{m.name || 'unnamed'}” · {m.phone}
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* -------------------------------------------------------- products */}
      <section className="rounded-xl border border-[#E8E0D4] bg-white p-4">
        {/* Was "Products — MRP from the live catalogue". Uppercase at 14px with
            0.12em tracking, that wrapped to two heavy lines at 390px. The MRP
            point is already made by the page description directly above, so
            the heading carries the noun and nothing else. */}
        <h2 className="mb-3 text-sm font-semibold uppercase tracking-[0.12em] text-slate-400">
          Products
        </h2>
        <div className="space-y-2">
          {lines.map((l) => (
            <div
              key={l.slug}
              className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-[#E8E0D4] px-3 py-2"
            >
              <div className="min-w-0">
                <p className="truncate text-sm font-medium text-[#1D1D1F]">
                  {l.name}
                  {!STOCK_TRACKED.has(l.slug) && (
                    <span
                      className="ml-2 rounded-full bg-amber-500/15 px-1.5 py-0.5 text-sm font-semibold text-amber-700"
                      title="No stock model for this product — the line is recorded, but nothing is drawn down."
                    >
                      no stock tracking
                    </span>
                  )}
                </p>
                <p className="text-sm text-slate-400">
                  {l.weight} · {formatPaise(l.unitPricePaise)} each
                </p>
              </div>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={l.qty}
                  onChange={(e) => setQty(l.slug, e.target.value)}
                  className="h-8 w-16 rounded-lg border border-[#E8E0D4] bg-white px-2 text-center text-sm text-[#1D1D1F]"
                />
                <span className="w-20 text-right text-sm font-semibold text-slate-400">
                  {l.qty > 0 ? formatPaise(l.qty * l.unitPricePaise) : '—'}
                </span>
              </div>
            </div>
          ))}
        </div>

        <footer className="mt-4 flex flex-wrap items-center justify-between gap-3 border-t border-[#E8E0D4] pt-3">
          <span className="text-sm font-semibold text-[#1D1D1F]">
            Total {formatPaise(totalPaise)}
            <span className="ml-2 text-sm font-normal text-slate-400">
              {activeLines.length} line{activeLines.length === 1 ? '' : 's'}
            </span>
          </span>
          <button
            type="button"
            onClick={submit}
            disabled={saving || activeLines.length === 0 || !partnerId}
            className="inline-flex h-9 items-center gap-2 rounded-lg bg-[#024628] px-4 text-sm font-semibold text-[#fbf3d4] disabled:opacity-40"
          >
            {saving && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Register order
          </button>
        </footer>
      </section>
    </div>
  )
}
