import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Bell, BellOff, RefreshCw, ShieldAlert } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { listRecentOrders } from '../lib/websiteCustomers'
import { canBrowseCustomerList, formatPaise } from '../lib/customerAccess'
import { IST, istToday } from '../lib/customerFilters'
import OrderCard from '../components/OrderCard'
import { PageDescription } from '../components/PageHeader'

// ============================================================================
// LIVE ORDERS — admin only, READ-ONLY.
// ----------------------------------------------------------------------------
// Polls logistics.admin_recent_orders every 20s, passing the newest createdAt
// already on screen as p_since, so the server returns only genuinely newer
// rows and nothing already shown can be re-announced as new.
//
// Polling runs ONLY while the tab is visible. A dashboard left open on a
// second monitor overnight would otherwise make ~4,300 pointless round trips
// against prod before anyone looked at it.
//
// There is no confirm, cancel or edit control anywhere on this page, by
// instruction and by design. See components/OrderCard.jsx.
// ============================================================================

const POLL_MS = 20000
const PAGE_SIZE = 50
const CHIME_KEY = 'cdx_live_orders_chime'

/** A short two-note chime from the Web Audio API — no asset to ship, no
 *  autoplay-blocked <audio> element, and it can only ever run from a poll
 *  that happened while the tab was visible. */
function playChime() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext
    if (!Ctx) return
    const ctx = new Ctx()
    const now = ctx.currentTime
    for (const [i, freq] of [880, 1320].entries()) {
      const osc = ctx.createOscillator()
      const gain = ctx.createGain()
      osc.frequency.value = freq
      osc.type = 'sine'
      gain.gain.setValueAtTime(0.0001, now + i * 0.12)
      gain.gain.exponentialRampToValueAtTime(0.12, now + i * 0.12 + 0.02)
      gain.gain.exponentialRampToValueAtTime(0.0001, now + i * 0.12 + 0.18)
      osc.connect(gain).connect(ctx.destination)
      osc.start(now + i * 0.12)
      osc.stop(now + i * 0.12 + 0.2)
    }
    setTimeout(() => ctx.close().catch(() => {}), 800)
  } catch {
    /* a chime is a nicety; never let it break the page */
  }
}

/** IST calendar date of a timestamp, for "today's" figures. The browser is
 *  routinely not in IST and the business day is. */
function istDateOf(iso) {
  if (!iso) return null
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: IST, year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date(iso))
}

function Stat({ label, value, sub }) {
  return (
    <div className="rounded-xl border border-[#E8E0D4] bg-white p-3">
      <p className="text-sm font-semibold uppercase tracking-[0.08em] text-slate-300">{label}</p>
      <p className="mt-1 font-display text-2xl font-bold text-[#024628]">{value}</p>
      {sub && <p className="text-sm text-slate-400">{sub}</p>}
    </div>
  )
}

export default function LiveOrders() {
  const { role } = useAuth()
  const allowed = canBrowseCustomerList(role)

  const [orders, setOrders] = useState([])
  const [newIds, setNewIds] = useState(() => new Set())
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [chime, setChime] = useState(() => {
    try { return localStorage.getItem(CHIME_KEY) === '1' } catch { return false }
  })
  const [now, setNow] = useState(() => Date.now())

  const newestRef = useRef(null)
  const baseTitleRef = useRef(typeof document !== 'undefined' ? document.title : '')

  // --------------------------------------------------------------- loading
  const loadInitial = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const rows = await listRecentOrders({ limit: PAGE_SIZE })
      setOrders(rows)
      newestRef.current = rows[0]?.createdAt ?? null
    } catch (e) {
      // Never render an empty board for a refusal: "no orders today" and
      // "your session ended" look identical and cost very differently.
      setError(e)
      setOrders([])
    } finally {
      setLoading(false)
    }
  }, [])

  const poll = useCallback(async () => {
    if (!newestRef.current) return
    try {
      const fresh = await listRecentOrders({ since: newestRef.current, limit: PAGE_SIZE })
      if (fresh.length === 0) return
      newestRef.current = fresh[0].createdAt
      setOrders((prev) => {
        const seen = new Set(prev.map((o) => o.id))
        const added = fresh.filter((o) => !seen.has(o.id))
        if (added.length === 0) return prev
        return [...added, ...prev].slice(0, 200)
      })
      setNewIds((prev) => {
        const next = new Set(prev)
        for (const o of fresh) next.add(o.id)
        return next
      })
      setError(null)
      if (chime) playChime()
    } catch (e) {
      setError(e)
    }
  }, [chime])

  useEffect(() => {
    if (!allowed) { setLoading(false); return }
    loadInitial()
  }, [allowed, loadInitial])

  // Poll only while the tab is visible, and catch up immediately on return.
  useEffect(() => {
    if (!allowed || loading) return
    let timer = null
    const start = () => {
      stop()
      timer = setInterval(poll, POLL_MS)
    }
    const stop = () => { if (timer) { clearInterval(timer); timer = null } }
    const onVisibility = () => {
      if (document.visibilityState === 'visible') { poll(); start() } else stop()
    }
    if (document.visibilityState === 'visible') start()
    document.addEventListener('visibilitychange', onVisibility)
    return () => { stop(); document.removeEventListener('visibilitychange', onVisibility) }
  }, [allowed, loading, poll])

  // Keep "2m ago" honest without re-fetching anything.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])

  // Unread count in the tab title, restored on the way out.
  useEffect(() => {
    const base = baseTitleRef.current || 'Cadieux | Core Element — Operations'
    document.title = newIds.size > 0 ? `(${newIds.size}) new · ${base}` : base
    return () => { document.title = base }
  }, [newIds])

  useEffect(() => {
    try { localStorage.setItem(CHIME_KEY, chime ? '1' : '0') } catch { /* ignore */ }
  }, [chime])

  // ---------------------------------------------------------------- totals
  const today = istToday()
  const todays = useMemo(
    () => orders.filter((o) => istDateOf(o.createdAt) === today && !o.isCancelled),
    [orders, today],
  )
  const todayRevenue = todays.reduce((s, o) => s + o.totalPaise, 0)
  const todayPrepaid = todays.filter((o) => o.paymentMode === 'prepaid').length
  const todayCod = todays.filter((o) => o.paymentMode === 'cod').length

  // ---------------------------------------------------------------- denied
  if (!allowed) {
    return (
      <div className="dashboard-page">
        <div className="mx-auto mt-10 max-w-md rounded-xl border border-amber-500/30 bg-white p-8 text-center">
          <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-amber-700" />
          <h2 className="mb-2 text-lg font-semibold text-[#024628]">Admin only</h2>
          <p className="text-sm text-slate-300">Live orders are restricted to admins.</p>
        </div>
      </div>
    )
  }

  return (
    <div className="dashboard-page space-y-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h1 className="dashboard-title">Live orders</h1>
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => setChime((c) => !c)} aria-pressed={chime}
              className={`inline-flex h-9 items-center gap-2 rounded-lg border px-3 text-sm font-semibold transition-colors ${
                chime
                  ? 'border-emerald-600/40 bg-emerald-500/15 text-emerald-700'
                  : 'border-[#E8E0D4] bg-white text-slate-300'
              }`}>
              {chime ? <Bell className="h-4 w-4" /> : <BellOff className="h-4 w-4" />}
              Chime {chime ? 'on' : 'off'}
            </button>
            <button type="button" onClick={loadInitial}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#E8E0D4] bg-white px-3 text-sm font-semibold text-[#024628]">
              <RefreshCw className="h-4 w-4" />
              Refresh
            </button>
          </div>
        </div>
        <PageDescription className="mt-1" />
      </div>

      {error && (
        <div className={`rounded-lg border p-4 text-sm ${
          error.signedOut || error.forbidden
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-800'
            : 'border-rose-500/30 bg-rose-500/10 text-rose-800'
        }`}>
          <p className="font-semibold">
            {error.signedOut ? 'Signed out' : error.forbidden ? 'Admin only' : 'Could not load orders'}
          </p>
          <p className="mt-1">{error.message}</p>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat label="Orders today" value={todays.length} sub="IST, cancellations excluded" />
        <Stat label="Revenue today" value={formatPaise(todayRevenue)} />
        <Stat label="Prepaid today" value={todayPrepaid} />
        <Stat label="COD today" value={todayCod} />
      </div>

      {newIds.size > 0 && (
        <button type="button" onClick={() => setNewIds(new Set())}
          className="w-full rounded-lg border border-emerald-600/30 bg-emerald-500/15 px-3 py-2 text-sm font-semibold text-emerald-700">
          {newIds.size} new order{newIds.size === 1 ? '' : 's'} — tap to mark seen
        </button>
      )}

      {loading ? (
        <div className="flex min-h-[200px] items-center justify-center">
          <div className="h-7 w-7 animate-spin rounded-full border-4 border-emerald-600 border-t-transparent" />
        </div>
      ) : orders.length === 0 && !error ? (
        <p className="rounded-xl border border-[#E8E0D4] bg-white p-6 text-sm text-slate-300">
          No orders yet.
        </p>
      ) : (
        <div className="space-y-2">
          {orders.map((o) => (
            <OrderCard key={o.id} order={o} isNew={newIds.has(o.id)} now={now} />
          ))}
        </div>
      )}
    </div>
  )
}
