import { Phone, MessageCircle, Package, Store, Truck } from 'lucide-react'
import { formatPaise } from '../lib/customerAccess'
import { timeAgo } from '../lib/timeAgo'

// ============================================================================
// ORDER CARD — READ-ONLY, deliberately.
// ----------------------------------------------------------------------------
// There is no confirm, cancel, edit or status control in this file and there
// must never be one. logistics.admin_recent_orders is a read-only view onto
// live customer orders; a mis-click here would change a real person's order,
// and the screens that legitimately do that live elsewhere behind their own
// confirmations. If an action is ever wanted here, it needs its own RPC, its
// own permission and its own confirm step — not a button added to this card.
// ============================================================================

const SOURCE_LABEL = { web: 'Website', app: 'App', offline: 'Offline', unknown: 'Unknown' }

function PaymentPill({ mode }) {
  const prepaid = mode === 'prepaid'
  return (
    <span className={`rounded-full px-2 py-0.5 text-sm font-semibold ${
      prepaid
        ? 'bg-emerald-500/15 text-emerald-700'
        : 'bg-amber-500/15 text-amber-700'
    }`}>
      {prepaid ? 'Prepaid' : mode === 'cod' ? 'COD' : 'Other'}
    </span>
  )
}

function OrderNoPill({ n }) {
  if (!n) return null
  const first = n === 1
  return (
    <span className={`rounded-full px-2 py-0.5 text-sm font-semibold ${
      first ? 'bg-emerald-500/15 text-emerald-700' : 'bg-slate-200 text-slate-600'
    }`}>
      {first ? '1st order' : `Repeat ×${n}`}
    </span>
  )
}

export default function OrderCard({ order, isNew = false, now }) {
  const cancelled = order.isCancelled
  const phoneDigits = String(order.phone || '').replace(/[^0-9]/g, '').slice(-10)

  return (
    <article
      className={[
        'rounded-xl border bg-white p-3 transition-colors',
        isNew ? 'border-emerald-600/40 bg-emerald-500/[0.06]' : 'border-[#E8E0D4]',
        cancelled ? 'opacity-60' : '',
      ].join(' ')}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-mono text-sm font-semibold text-[#1D1D1F]">{order.orderNumber}</span>
        {isNew && (
          <span className="rounded-full bg-emerald-600 px-2 py-0.5 text-sm font-semibold text-[#fbf3d4]">
            NEW
          </span>
        )}
        <span className="text-sm text-slate-400">{timeAgo(order.createdAt, now)}</span>
        <span className="ml-auto text-sm font-semibold text-[#1D1D1F]">
          {formatPaise(order.totalPaise)}
        </span>
      </div>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <span className="font-medium text-[#1D1D1F]">{order.customerName || 'Unknown'}</span>
        {order.phone && (
          <span className="inline-flex items-center gap-1.5 font-mono text-sm text-slate-300">
            {order.phone}
            <a href={`tel:${order.phone}`} title="Call" aria-label={`Call ${order.customerName}`}
              className="text-slate-400 hover:text-emerald-700">
              <Phone className="h-3.5 w-3.5" />
            </a>
            <a href={`https://wa.me/91${phoneDigits}`} target="_blank" rel="noreferrer"
              title="WhatsApp" aria-label={`WhatsApp ${order.customerName}`}
              className="text-slate-400 hover:text-emerald-700">
              <MessageCircle className="h-3.5 w-3.5" />
            </a>
          </span>
        )}
        <OrderNoPill n={order.customerOrderNo} />
      </div>

      <ul className="mt-2 space-y-0.5">
        {order.items.map((item, i) => (
          <li key={i} className="text-sm text-slate-300">
            <span className="font-medium text-[#1D1D1F]">{item.name || item.slug}</span>
            <span className="text-slate-400"> × {item.qty ?? item.quantity ?? 1}</span>
          </li>
        ))}
      </ul>

      <div className="mt-2 flex flex-wrap items-center gap-2">
        <PaymentPill mode={order.paymentMode} />
        <span className="inline-flex items-center gap-1 rounded-full bg-slate-200 px-2 py-0.5 text-sm font-semibold text-slate-600">
          {order.fulfillmentType === 'pickup'
            ? (<><Store className="h-3.5 w-3.5" /> Pickup</>)
            : (<><Truck className="h-3.5 w-3.5" /> {order.deliveryDate || 'Delivery'}{order.deliverySlot ? ` · ${order.deliverySlot}` : ''}</>)}
        </span>
        <span className="inline-flex items-center gap-1 text-sm text-slate-400">
          <Package className="h-3.5 w-3.5" />
          {SOURCE_LABEL[order.source] || order.source}
        </span>
        <span className={`ml-auto text-sm font-semibold ${cancelled ? 'text-rose-700' : 'text-slate-300'}`}>
          {cancelled ? 'Cancelled' : order.status}
        </span>
      </div>
    </article>
  )
}

/** The compact form used by the Fresh-orders strip. Same read-only rule. */
export function OrderChip({ order, now }) {
  return (
    <div className={`min-w-[220px] flex-1 rounded-xl border border-[#E8E0D4] bg-white p-3 ${order.isCancelled ? 'opacity-60' : ''}`}>
      <div className="flex items-center gap-2">
        <span className="font-mono text-sm font-semibold text-[#1D1D1F]">{order.orderNumber}</span>
        <span className="text-sm text-slate-400">{timeAgo(order.createdAt, now)}</span>
        <span className="ml-auto text-sm font-semibold text-[#1D1D1F]">{formatPaise(order.totalPaise)}</span>
      </div>
      <div className="mt-1 truncate text-sm text-[#1D1D1F]">{order.customerName || 'Unknown'}</div>
      <div className="mt-1 flex items-center gap-2">
        <PaymentPill mode={order.paymentMode} />
        <span className="text-sm text-slate-400">{order.itemCount} item{order.itemCount === 1 ? '' : 's'}</span>
      </div>
    </div>
  )
}
