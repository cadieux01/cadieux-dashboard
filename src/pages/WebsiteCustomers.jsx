import { useCallback, useEffect, useMemo, useState } from 'react'
import { Search, Users, Repeat, ShieldAlert, Phone, MessageCircle } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import DataTable from '../components/DataTable'
import { listWebsiteCustomers } from '../lib/websiteCustomers'
import {
  DEFAULT_PAGE_SIZE,
  canBrowseCustomerList,
  formatPaise,
} from '../lib/customerAccess'
import { formatDateDDMMYY } from '../lib/date'
import { PageDescription } from '../components/PageHeader'

// ============================================================================
// WEBSITE CUSTOMERS — admin only.
// ----------------------------------------------------------------------------
// NOT the same screen as pages/Customers.jsx. That one manages logistics
// LEADS (buyer_name / buyer_contact / trainer_id / status) inside Team, and is
// about people an agent is working. This one lists people who have actually
// bought on cadieux.in — public.customers joined to public.orders — and is
// read-only.
//
// Everything here comes from logistics.admin_customers(), which raises
// SQLSTATE 42501 for a non-admin. Three separate things have to agree before a
// row is drawn:
//   1. the route (ProtectedRoute requiredRole="admin")
//   2. this component (canBrowseCustomerList)
//   3. the database function (logistics.is_admin())
// Only (3) is a real control — the first two just avoid a pointless round trip
// and a scary error flash. If (3) ever regresses, 1 and 2 are not a substitute.
//
// Sorting and paging are SERVER-side. >1400 customers and PostgREST silently
// truncates at 1000 rows, so sorting a fetched page in the browser would sort
// a subset and call it a ranking.
// ============================================================================

const SORT_BY_COLUMN = {
  revenue: 'revenue',
  orders: 'orders',
  items: 'items',
  lastOrder: 'last_order',
  name: 'name',
}

// 2+ NON-CANCELLED orders. The count behind this badge already excludes
// cancellations, so it agrees with the revenue and item columns beside it.
function RepeatBadge({ orders }) {
  if (orders < 2) return null
  return (
    <span className="ml-2 inline-flex items-center gap-1 rounded-full border border-emerald-500/30 bg-emerald-500/20 px-2 py-0.5 text-[10px] font-semibold text-emerald-700">
      <Repeat className="h-3 w-3" />
      {orders}× repeat
    </span>
  )
}

export default function WebsiteCustomers() {
  const { role } = useAuth()
  const allowed = canBrowseCustomerList(role)

  const [rows, setRows] = useState([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [pageSize] = useState(DEFAULT_PAGE_SIZE)
  const [sort, setSort] = useState('revenue')
  const [desc, setDesc] = useState(true)
  const [repeatOnly, setRepeatOnly] = useState(false)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)

  // Debounce the search box so typing a 10-digit phone is one query, not ten.
  useEffect(() => {
    const t = setTimeout(() => {
      setSearch(searchInput)
      setPage(0)
    }, 350)
    return () => clearTimeout(t)
  }, [searchInput])

  const load = useCallback(async () => {
    if (!allowed) {
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const res = await listWebsiteCustomers({
        search,
        page,
        pageSize,
        sort,
        desc,
        repeatOnly,
      })
      setRows(res.rows)
      setTotal(res.total)
    } catch (e) {
      // Never fall back to an empty table here. An empty table is
      // indistinguishable from "no customers", which is exactly how a
      // permissions regression would hide.
      setError(e)
      setRows([])
      setTotal(0)
    } finally {
      setLoading(false)
    }
  }, [allowed, search, page, pageSize, sort, desc, repeatOnly])

  useEffect(() => {
    load()
  }, [load])

  const onSort = (columnKey) => {
    const next = SORT_BY_COLUMN[columnKey]
    if (!next) return // name/phone/actions columns are not sortable server-side
    if (next === sort) {
      setDesc((d) => !d)
    } else {
      setSort(next)
      setDesc(true)
    }
    setPage(0)
  }

  const columns = useMemo(
    () => [
      {
        key: 'name',
        label: 'Customer',
        sortable: true,
        render: (_v, row) => (
          <div className="flex items-center">
            <span className="font-medium text-[#1D1D1F]">{row.name || '—'}</span>
            <RepeatBadge orders={row.orders} />
          </div>
        ),
      },
      {
        key: 'phone',
        label: 'Phone',
        render: (_v, row) =>
          row.phone ? (
            <span className="inline-flex items-center gap-2 font-mono text-[11px]">
              {row.phone}
              <a
                href={`tel:${row.phone}`}
                className="text-slate-400 transition-colors hover:text-indigo-500"
                title="Call"
              >
                <Phone className="h-3.5 w-3.5" />
              </a>
              <a
                href={`https://wa.me/91${String(row.phone).replace(/[^0-9]/g, '').slice(-10)}`}
                target="_blank"
                rel="noreferrer"
                className="text-slate-400 transition-colors hover:text-emerald-600"
                title="WhatsApp"
              >
                <MessageCircle className="h-3.5 w-3.5" />
              </a>
            </span>
          ) : (
            '—'
          ),
      },
      {
        key: 'orders',
        // Excludes cancellations, like every other figure on this row.
        label: 'Orders',
        sortable: true,
        render: (_v, row) => (
          <span>
            {row.orders}
            {row.cancelledOrders > 0 && (
              <span
                className="ml-1 text-[10px] text-rose-500"
                title={`${row.cancelledOrders} cancelled — excluded from the order count, items, revenue and dates`}
              >
                ({row.cancelledOrders} canc.)
              </span>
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
        render: (_v, row) =>
          row.lastOrderAt ? (
            <span>
              {formatDateDDMMYY(row.lastOrderAt)}
              {row.daysSinceLastOrder !== null && (
                <span className="ml-1 text-[10px] text-slate-400">
                  ({row.daysSinceLastOrder}d)
                </span>
              )}
            </span>
          ) : (
            <span className="text-slate-400">never</span>
          ),
      },
    ],
    [],
  )

  // ------------------------------------------------------------------ denied
  if (!allowed) {
    return (
      <div className="dashboard-page">
        <div className="mx-auto mt-10 max-w-md rounded-xl border border-amber-500/30 bg-white p-8 text-center">
          <ShieldAlert className="mx-auto mb-3 h-10 w-10 text-amber-200" />
          <h2 className="mb-2 text-lg font-semibold text-[#024628]">Admin only</h2>
          <p className="text-sm text-slate-400">
            The website customer list is restricted to admins. You can still look a
            customer up by phone number while registering an order.
          </p>
        </div>
      </div>
    )
  }

  const pageCount = Math.max(Math.ceil(total / pageSize), 1)
  const from = total === 0 ? 0 : page * pageSize + 1
  const to = Math.min((page + 1) * pageSize, total)

  return (
    <div className="dashboard-page space-y-4">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Users className="h-5 w-5 text-indigo-500" />
          <h1 className="text-lg font-semibold text-[#024628]">Website customers</h1>
          <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[11px] font-medium text-slate-600">
            {total.toLocaleString('en-IN')} {repeatOnly ? 'repeat (2+ orders)' : 'total'}
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <label className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="Search name or phone"
              className="h-8 w-56 rounded-lg border border-[#E8E0D4] bg-white pl-8 pr-2 text-xs text-[#1D1D1F] outline-none focus:border-indigo-400"
            />
          </label>

          <button
            type="button"
            onClick={() => {
              setRepeatOnly((v) => !v)
              setPage(0)
            }}
            aria-pressed={repeatOnly}
            className={`inline-flex h-8 items-center gap-1.5 rounded-lg border px-3 text-xs font-semibold transition-colors ${
              repeatOnly
                ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-700'
                : 'border-[#E8E0D4] bg-white text-slate-400 hover:text-[#024628]'
            }`}
          >
            <Repeat className="h-3.5 w-3.5" />
            Repeat only
          </button>
        </div>
      </header>
      <PageDescription />

      {error && (
        <div
          className={`rounded-lg border p-4 text-sm ${
            error.forbidden
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-800'
              : 'border-rose-500/30 bg-rose-500/10 text-rose-800'
          }`}
        >
          <p className="font-semibold">
            {error.forbidden ? 'Admin only' : 'Could not load customers'}
          </p>
          <p className="mt-1">{error.message}</p>
          {/* The one failure mode worth naming outright, because it will be
              the first thing anyone hits before the migration is applied. */}
          {!error.forbidden && /function|does not exist|schema cache/i.test(error.message || '') && (
            <p className="mt-2 text-xs">
              SALE_ITEMS_AND_ADMIN_CUSTOMERS.sql has not been applied to this project
              yet — logistics.admin_customers() does not exist.
            </p>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex min-h-[200px] items-center justify-center">
          <div className="h-7 w-7 animate-spin rounded-full border-4 border-indigo-400 border-t-transparent" />
        </div>
      ) : (
        <>
          <DataTable
            columns={columns}
            data={rows}
            onSort={onSort}
            sortField={Object.keys(SORT_BY_COLUMN).find((k) => SORT_BY_COLUMN[k] === sort)}
            sortDirection={desc ? 'desc' : 'asc'}
            rowClassName={(row) => (row.orders >= 2 ? 'bg-emerald-500/[0.04]' : '')}
          />

          <footer className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400">
            <span>
              {total === 0 ? 'No customers match' : `Showing ${from}–${to} of ${total.toLocaleString('en-IN')}`}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                disabled={page === 0}
                onClick={() => setPage((p) => Math.max(p - 1, 0))}
                className="h-7 rounded-lg border border-[#E8E0D4] bg-white px-3 font-medium disabled:opacity-40"
              >
                Previous
              </button>
              <span>
                Page {page + 1} of {pageCount}
              </span>
              <button
                type="button"
                disabled={page + 1 >= pageCount}
                onClick={() => setPage((p) => p + 1)}
                className="h-7 rounded-lg border border-[#E8E0D4] bg-white px-3 font-medium disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </footer>
        </>
      )}
    </div>
  )
}
