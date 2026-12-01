import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { Download, Phone, MessageCircle, Repeat, Search, ShieldAlert, Users, Zap } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import DataTable from '../components/DataTable'
import { listCustomersFiltered, listAllCustomersFiltered, listRecentOrders } from '../lib/websiteCustomers'
import { canBrowseCustomerList, formatPaise } from '../lib/customerAccess'
import {
  EMPTY_FILTERS,
  PAGE_SIZE,
  PRODUCTS,
  filtersToSearchParams,
  searchParamsToFilters,
} from '../lib/customerFilters'
import { ActiveChips, FiltersButton, FiltersRow, FiltersSheet } from '../components/CustomerFilters'
import { OrderChip } from '../components/OrderCard'
import { downloadCsv } from '../components/drilldown/Shared'
import { formatDateDDMMYY } from '../lib/date'
import { PageDescription } from '../components/PageHeader'

// ============================================================================
// WEBSITE CUSTOMERS — admin only, READ-ONLY.
// ----------------------------------------------------------------------------
// NOT pages/Customers.jsx, which manages logistics LEADS inside Team. This one
// lists people who actually bought on cadieux.in.
//
// Reads logistics.admin_customers_filtered. Filtering, sorting and paging all
// happen IN POSTGRES: there are 1,434 customers and PostgREST truncates at
// 1,000 rows with no error at all, so filtering a fetched page in the browser
// would filter a subset and present it as the whole answer.
//
// Filters live in the URL so a list can be shared and reproduced exactly.
// ============================================================================

const SORT_BY_COLUMN = {
  name: 'name',
  orders: 'orders',
  items: 'items',
  revenue: 'revenue',
  lastOrder: 'last_order',
  firstOrder: 'first_order',
  signedUp: 'signed_up',
}
const COLUMN_BY_SORT = Object.fromEntries(Object.entries(SORT_BY_COLUMN).map(([k, v]) => [v, k]))

const PRODUCT_NAME = Object.fromEntries(PRODUCTS.map((p) => [p.slug, p.name]))

const CSV_COLUMNS = [
  { label: 'Name', key: 'name' },
  { label: 'Phone', key: 'phone' },
  { label: 'Area', key: 'city' },
  { label: 'Orders', key: 'orders' },
  { label: 'Cancelled', key: 'cancelledOrders' },
  { label: 'Items', key: 'items' },
  { label: 'Revenue (₹)', value: (r) => Math.round(r.revenuePaise / 100) },
  { label: 'Prepaid orders', key: 'prepaidOrders' },
  { label: 'COD orders', key: 'codOrders' },
  { label: 'Pickup orders', key: 'pickupOrders' },
  { label: 'Products', value: (r) => r.products.map((s) => PRODUCT_NAME[s] || s).join(' | ') },
  { label: 'First order', value: (r) => (r.firstOrderAt ? r.firstOrderAt.slice(0, 10) : '') },
  { label: 'Last order', value: (r) => (r.lastOrderAt ? r.lastOrderAt.slice(0, 10) : '') },
  { label: 'Days since last', value: (r) => (r.daysSinceLastOrder ?? '') },
  { label: 'Signed up', value: (r) => (r.signedUpAt ? r.signedUpAt.slice(0, 10) : '') },
  { label: 'Marketing opt-in', value: (r) => (r.marketingOptIn ? 'yes' : 'no') },
]

function RepeatBadge({ orders }) {
  if (orders < 2) return null
  return (
    <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-emerald-600/25 bg-emerald-500/15 px-2 py-0.5 text-sm font-semibold text-emerald-700">
      <Repeat className="h-3 w-3" />
      {orders}× repeat
    </span>
  )
}

/** Latest three orders, so this page shows life without becoming Live orders.
 *  Read-only; "See all" is the only way out of it. */
function FreshOrders() {
  const [orders, setOrders] = useState([])
  // One clock for every chip, ticked here rather than read during render, so
  // the three timestamps always agree with each other.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 30000)
    return () => clearInterval(t)
  }, [])
  useEffect(() => {
    let alive = true
    listRecentOrders({ limit: 3 })
      .then((rows) => { if (alive) setOrders(rows) })
      .catch(() => { if (alive) setOrders([]) })   // the page's own error banner owns reporting
    return () => { alive = false }
  }, [])

  if (orders.length === 0) return null
  return (
    <section className="rounded-xl border border-[#E8E0D4] bg-[#F0EBE3] p-3">
      <div className="mb-2 flex items-center gap-2">
        <Zap className="h-4 w-4 text-emerald-700" />
        <h2 className="text-sm font-semibold text-[#024628]">Fresh orders</h2>
        <Link to="/admin/live-orders" className="ml-auto text-sm font-semibold text-emerald-700 underline">
          See all
        </Link>
      </div>
      <div className="flex flex-wrap gap-2">
        {orders.map((o) => <OrderChip key={o.id} order={o} now={now} />)}
      </div>
    </section>
  )
}

export default function WebsiteCustomers() {
  const { role } = useAuth()
  const allowed = canBrowseCustomerList(role)
  const [searchParams, setSearchParams] = useSearchParams()

  // The URL is the source of truth for filters, so a shared link reproduces
  // the list exactly and the back button works.
  const { filters: urlFilters, page: urlPage } = useMemo(
    () => searchParamsToFilters(searchParams),
    [searchParams],
  )

  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [sheetOpen, setSheetOpen] = useState(false)
  const [loadingAll, setLoadingAll] = useState(false)
  const [allProgress, setAllProgress] = useState(0)
  const [searchInput, setSearchInput] = useState(urlFilters.search)

  const filters = urlFilters
  const page = urlPage

  const applyFilters = useCallback((next, nextPage = 0) => {
    setSearchParams(filtersToSearchParams(next, nextPage), { replace: false })
  }, [setSearchParams])

  // Debounce the search box: typing a 10-digit phone is one query, not ten.
  const firstSearchSync = useRef(true)
  useEffect(() => {
    if (firstSearchSync.current) { firstSearchSync.current = false; return }
    const t = setTimeout(() => {
      if (searchInput !== filters.search) applyFilters({ ...filters, search: searchInput }, 0)
    }, 350)
    return () => clearTimeout(t)
  }, [searchInput, filters, applyFilters])

  const load = useCallback(async () => {
    if (!allowed) { setLoading(false); return }
    setLoading(true)
    setError(null)
    try {
      const res = await listCustomersFiltered(filters, { page, pageSize: PAGE_SIZE })
      setRows(res.rows)
      setTotal(res.total)
    } catch (e) {
      // Never fall back to an empty table. Empty reads as "no customers" and
      // is exactly how a permissions or session problem would hide.
      setError(e)
      setRows([])
      setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [allowed, filters, page])

  useEffect(() => { load() }, [load])

  const onSort = (columnKey) => {
    const next = SORT_BY_COLUMN[columnKey]
    if (!next) return
    if (next === filters.sort) applyFilters({ ...filters, desc: !filters.desc }, 0)
    else applyFilters({ ...filters, sort: next, desc: true }, 0)
  }

  const loadAll = async () => {
    setLoadingAll(true)
    setAllProgress(0)
    try {
      const res = await listAllCustomersFiltered(filters, { onProgress: (n) => setAllProgress(n) })
      setRows(res.rows)
      setTotal(res.total)
    } catch (e) {
      setError(e)
    } finally {
      setLoadingAll(false)
    }
  }

  const exportCsv = async () => {
    setLoadingAll(true)
    try {
      // Export the whole FILTERED set, not the page on screen — a CSV that
      // silently holds 200 of 1,434 is worse than no CSV.
      const res = await listAllCustomersFiltered(filters, { onProgress: (n) => setAllProgress(n) })
      downloadCsv(`website-customers-${new Date().toISOString().slice(0, 10)}.csv`, res.rows, CSV_COLUMNS)
    } catch (e) {
      setError(e)
    } finally {
      setLoadingAll(false)
    }
  }

  const columns = useMemo(() => [
    {
      key: 'name',
      label: 'Customer',
      sortable: true,
      render: (_v, row) => (
        <div className="min-w-0">
          <div className="flex items-center">
            <span className="font-medium text-[#1D1D1F]">{row.name || '—'}</span>
            <RepeatBadge orders={row.orders} />
          </div>
          {row.city && <div className="text-sm text-slate-400">{row.city}</div>}
        </div>
      ),
    },
    {
      key: 'phone',
      label: 'Phone',
      render: (_v, row) => row.phone ? (
        <span className="inline-flex items-center gap-2 font-mono text-sm">
          {row.phone}
          <a href={`tel:${row.phone}`} className="text-slate-400 hover:text-emerald-700" title="Call">
            <Phone className="h-3.5 w-3.5" />
          </a>
          <a href={`https://wa.me/91${String(row.phone).replace(/[^0-9]/g, '').slice(-10)}`}
            target="_blank" rel="noreferrer"
            className="text-slate-400 hover:text-emerald-700" title="WhatsApp">
            <MessageCircle className="h-3.5 w-3.5" />
          </a>
        </span>
      ) : '—',
    },
    {
      key: 'orders',
      label: 'Orders',
      sortable: true,
      render: (_v, row) => (
        <span>
          {row.orders}
          {row.cancelledOrders > 0 && (
            <span className="ml-1 text-sm text-rose-700"
              title={`${row.cancelledOrders} cancelled — excluded from the order count, items, revenue and dates`}>
              ({row.cancelledOrders} canc.)
            </span>
          )}
          {(row.prepaidOrders > 0 || row.codOrders > 0) && (
            <div className="text-sm text-slate-400">
              {row.prepaidOrders} prepaid · {row.codOrders} COD
              {row.pickupOrders > 0 ? ` · ${row.pickupOrders} pickup` : ''}
            </div>
          )}
        </span>
      ),
    },
    { key: 'items', label: 'Items', sortable: true },
    {
      key: 'revenue',
      label: 'Revenue',
      sortable: true,
      render: (_v, row) => (
        <span className="font-semibold text-[#1D1D1F]">{formatPaise(row.revenuePaise)}</span>
      ),
    },
    {
      key: 'lastOrder',
      label: 'Last order',
      sortable: true,
      render: (_v, row) => row.lastOrderAt ? (
        <span>
          {formatDateDDMMYY(row.lastOrderAt)}
          {row.daysSinceLastOrder !== null && (
            <span className="ml-1 text-sm text-slate-400">({row.daysSinceLastOrder}d)</span>
          )}
        </span>
      ) : <span className="text-slate-400">never</span>,
    },
    {
      key: 'signedUp',
      label: 'Signed up',
      sortable: true,
      render: (_v, row) => (
        <span className="text-sm text-slate-300">
          {row.signedUpAt ? formatDateDDMMYY(row.signedUpAt) : '—'}
          {row.marketingOptIn && <span className="ml-1 text-emerald-700" title="Marketing opt-in">✓</span>}
        </span>
      ),
    },
  ], [])

  // ------------------------------------------------------------------ denied
  if (!allowed) {
    return (
      <div className="dashboard-page">
        <div className="mx-auto mt-10 max-w-md rounded-xl border border-amber-500/30 bg-white p-8 text-center">
          <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-amber-700" />
          <h2 className="mb-2 text-lg font-semibold text-[#024628]">Admin only</h2>
          <p className="text-sm text-slate-300">
            The website customer list is restricted to admins. You can still look a
            customer up by phone number while registering an order.
          </p>
        </div>
      </div>
    )
  }

  const from = total === 0 ? 0 : page * PAGE_SIZE + 1
  const to = Math.min(page * PAGE_SIZE + rows.length, total)
  const pageCount = Math.max(Math.ceil(total / PAGE_SIZE), 1)
  const showingAll = rows.length >= total && total > 0

  return (
    <div className="dashboard-page space-y-4">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <Users className="h-5 w-5 text-emerald-700" />
            <h1 className="dashboard-title">Website customers</h1>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <label className="relative">
              <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
              <input
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Search name or phone"
                aria-label="Search customers by name or phone"
                className="h-9 w-56 rounded-lg border border-[#E8E0D4] bg-white pl-8 pr-2 text-sm text-[#1D1D1F] outline-none focus:border-emerald-600"
              />
            </label>
            <FiltersButton onClick={() => setSheetOpen(true)} filters={filters} />
            <button type="button" onClick={exportCsv} disabled={loadingAll || total === 0}
              className="inline-flex h-9 items-center gap-2 rounded-lg border border-[#E8E0D4] bg-white px-3 text-sm font-semibold text-[#024628] disabled:opacity-50">
              <Download className="h-4 w-4" />
              Download CSV
            </button>
          </div>
        </div>
        <PageDescription className="mt-1" />
      </div>

      <FreshOrders />

      <FiltersRow filters={filters} onChange={(next) => applyFilters(next, 0)} />
      <FiltersSheet open={sheetOpen} onClose={() => setSheetOpen(false)} filters={filters}
        onChange={(next) => applyFilters(next, 0)} matchCount={total} />

      <ActiveChips
        filters={filters}
        onChange={(next) => applyFilters(next, 0)}
        onClearAll={() => { setSearchInput(''); applyFilters(EMPTY_FILTERS, 0) }}
        matchCount={total}
        loading={loading}
      />

      {error && (
        <div className={`rounded-lg border p-4 text-sm ${
          error.signedOut || error.forbidden
            ? 'border-amber-500/30 bg-amber-500/10 text-amber-800'
            : 'border-rose-500/30 bg-rose-500/10 text-rose-800'
        }`}>
          <p className="font-semibold">
            {error.signedOut ? 'Signed out' : error.forbidden ? 'Admin only' : 'Could not load customers'}
          </p>
          <p className="mt-1">{error.message}</p>
        </div>
      )}

      {loading ? (
        <div className="flex min-h-[200px] items-center justify-center">
          <div className="h-7 w-7 animate-spin rounded-full border-4 border-emerald-600 border-t-transparent" />
        </div>
      ) : (
        <>
          <DataTable
            columns={columns}
            data={rows}
            onSort={onSort}
            sortField={COLUMN_BY_SORT[filters.sort]}
            sortDirection={filters.desc ? 'desc' : 'asc'}
            rowClassName={(row) => (row.orders >= 2 ? 'bg-emerald-500/[0.04]' : '')}
          />

          <footer className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-300">
            <span>
              {total === 0
                ? 'No customers match'
                : `Showing ${from.toLocaleString('en-IN')}–${to.toLocaleString('en-IN')} of ${total.toLocaleString('en-IN')}`}
              {loadingAll && allProgress > 0 && ` · loading ${allProgress.toLocaleString('en-IN')}…`}
            </span>
            <div className="flex items-center gap-2">
              {!showingAll && total > PAGE_SIZE && (
                <button type="button" onClick={loadAll} disabled={loadingAll}
                  className="h-8 rounded-lg border border-emerald-600/30 bg-emerald-500/15 px-3 font-semibold text-emerald-700 disabled:opacity-50">
                  {loadingAll ? 'Loading…' : `Load all ${total.toLocaleString('en-IN')}`}
                </button>
              )}
              <button type="button" disabled={page === 0 || loadingAll}
                onClick={() => applyFilters(filters, Math.max(page - 1, 0))}
                className="h-8 rounded-lg border border-[#E8E0D4] bg-white px-3 font-medium disabled:opacity-40">
                Previous
              </button>
              <span>Page {page + 1} of {pageCount}</span>
              <button type="button" disabled={page + 1 >= pageCount || loadingAll}
                onClick={() => applyFilters(filters, page + 1)}
                className="h-8 rounded-lg border border-[#E8E0D4] bg-white px-3 font-medium disabled:opacity-40">
                Next
              </button>
            </div>
          </footer>
        </>
      )}
    </div>
  )
}
