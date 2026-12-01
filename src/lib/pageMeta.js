// ============================================================================
// PAGE TITLES AND DESCRIPTIONS — one entry per rendered route.
// ----------------------------------------------------------------------------
// Why this is a single file rather than a string in each page:
//
//   * Before this existed, 13 pages had a one-line subtitle and 8 had nothing
//     at all, because every page hand-rolled its own header markup. Nobody
//     could see the set, so nobody noticed the gaps.
//   * Two different pages for two different roles were BOTH titled "Stock" —
//     /admin/stock (admin: production stock coming in) and /admin/units
//     (partner: what has been allotted to you). They are now "Central Stock"
//     and "My Stock". That was a genuine trap, not a cosmetic nit.
//
// Where a page already carried team-written copy, that wording is the first
// sentence here and the second line was added to it. The wording was approved
// as a set before being wired in.
//
// KNOWN NAMING MISMATCH, DELIBERATELY NOT TOUCHED: /admin/overview renders
// Sales.jsx and /admin/sales renders Leads.jsx. The route-to-file mapping is
// crossed over. Renaming the files or the routes is a much larger change than
// it appears — the routes are bookmarked, and Leads.jsx is 3000+ lines with
// its own internal links — so it is recorded here and left alone.
//
// Redirect-only routes (/admin/partners, /admin/sales-exec, /admin/allot,
// /admin/allotment, /admin/central-stock, /admin/change-requests,
// /admin/partner-requests) have no entry: they never render a page.
// ============================================================================

/** @type {Record<string, { title: string, description: string }>} */
export const PAGE_META = {
  '/admin/overview': {
    title: 'Overview',
    description:
      'How the whole operation is tracking right now. Units assigned, sold and attributed, by variant and by partner.',
  },
  '/admin/overview/partners': {
    title: 'Partners',
    description:
      "Every partner's standing side by side. Who is holding stock, who is selling it, and who has gone quiet.",
  },
  '/admin/overview/assigned': {
    title: 'Assigned',
    description:
      'Stock that has left central and sits with a partner. Assigned but not yet sold, by variant and assignment date.',
  },
  '/admin/overview/sold': {
    title: 'Sold',
    description:
      'Confirmed sales across every partner and agent. Units, revenue and variant split over the period you pick.',
  },
  '/admin/overview/attributed': {
    title: 'Attributed',
    description:
      'Sales credited to the agent who earned them. Attribution per agent, with the partner the sale ran through.',
  },
  '/admin/overview/variant/:variantName': {
    title: 'Variant detail',
    description:
      'One variant’s full picture, end to end. Produced, assigned, sold and expired, with the partners holding it.',
  },
  '/admin/partner/:id': {
    title: 'Partner profile',
    description:
      'Everything on one partner in one place. Holdings, sales history, credit owed and payment proof.',
  },
  '/admin/agent/:id': {
    title: 'Agent profile',
    description:
      "One agent's record and the partners they work. Units attributed, conversion over time, and current assignments.",
  },
  '/admin/sales': {
    title: 'Assignment',
    description:
      'Assign stock to partners and track active assignments. Dispatch units, pull them back, and see what each partner holds now.',
  },
  '/admin/cta': {
    title: 'CTA',
    description:
      'Shelf life tracking — call to action on unsold stock. Which units are closest to expiry and who needs chasing today.',
  },
  '/admin/team': {
    title: 'Team',
    description:
      'Partner and agent accounts in one roster. Add, deactivate and reset credentials; switch between the two views.',
  },
  '/admin/onboarding': {
    title: 'User Onboarding',
    description:
      'Create new partner or agent accounts (phone + password login). Set the role at creation; the account is active as soon as it is saved.',
  },
  '/admin/requests': {
    title: 'Requests',
    description:
      'Partner stock supply, profile change approvals, and end-customer requests. Everything waiting on your decision, in one queue per tab.',
  },
  '/admin/profile': {
    title: 'My Profile',
    description:
      'Request changes to your name, phone, or password. Changes take effect after approval, not immediately.',
  },
  // Renamed from "Stock". Admin-only: production stock coming IN.
  '/admin/stock': {
    title: 'Central Stock',
    description:
      'Manage production stock and assign central units to your agents. Entries carry a live shelf-life countdown, oldest first (FIFO).',
  },
  // Renamed from "Stock". What has been allotted TO the signed-in holder.
  '/admin/units': {
    title: 'My Stock',
    description:
      'Stock allotted to you by the admin — accept or reject incoming allotments. Anything you accept moves onto your own ledger.',
  },
  '/admin/records': {
    title: 'Records',
    description:
      'Your past performance and your partners’ history. Units sold by variant, retracted, and how long each sale took.',
  },
  '/admin/payments': {
    title: 'Payments',
    description:
      'Partner credit & payment verification. What each partner owes the company, and the proof needed to confirm it.',
  },
  '/admin/unsold': {
    title: 'Unsold',
    description:
      'Wasted & expired stock across the whole operation. Who let how much expire, by variant and over time.',
  },
  '/admin/reconcile': {
    title: 'Reconcile',
    description:
      'Read-only drift view — where the agent ledger and partner-side credits disagree. Nothing here writes; use it to find what to correct elsewhere.',
  },
  '/admin/materials': {
    title: 'Materials',
    description:
      'What the kitchen buys and consumes. Quantity on hand is calculated from the movement ledger and is read-only here.',
  },
  '/admin/vendors': {
    title: 'Vendors',
    description:
      'Who supplies the kitchen. Reference data for Materials — contact details and the purchase history behind each one.',
  },
  '/admin/sell-for-partner': {
    title: 'Sell for Partner',
    description:
      "Record a sale from the partner's in-hand units. Draws down real assigned stock, bounded by the partner's aggregate, so no phantom rows can be created.",
  },
  '/admin/audit-logs': {
    title: 'Audit Logs',
    description:
      'Every recorded action across the system, oldest hidden beneath the newest. Who did what, when, and to which record.',
  },
  '/admin/chat': {
    title: 'WhatsApp chat',
    description:
      'Read and reply to customers here. Conversations waiting for you appear first.',
  },
  '/admin/register-order': {
    title: 'Register an order',
    description:
      'Record a direct order across all six products. Quantities and MRP are read live from the website catalogue, never hardcoded.',
  },
  '/admin/live-orders': {
    title: 'Live orders',
    description:
      'Orders from cadieux.in as they arrive, newest first and refreshed every 20 seconds. Read-only: nothing here confirms, cancels or edits an order.',
  },
  '/admin/website-customers': {
    title: 'Website customers',
    description:
      'Everyone who has ordered on cadieux.in. Orders, items, revenue and repeat status — cancellations excluded throughout.',
  },
  '/partner/dashboard': {
    title: 'Sales',
    description:
      'What you are holding and what you have sold. Record sales, see your variant split, and watch your shelf life.',
  },
  '/partner/requests': {
    title: 'Request Stock',
    description:
      'Ask the admin for more units. Track each request until it is approved, rejected, or allotted to you.',
  },
  // Same component as /admin/profile, so the same copy.
  '/partner/profile': {
    title: 'My Profile',
    description:
      'Request changes to your name, phone, or password. Changes take effect after approval, not immediately.',
  },
}

/**
 * Resolve a pathname to its page meta, honouring `:param` segments.
 *
 * Exact matches win over patterns, so a literal route can never be shadowed by
 * a pattern that happens to have the same shape. Returns null when the route
 * has no entry — a redirect, or a page added without copy — and the caller
 * then renders nothing rather than an empty header.
 */
export function matchPageMeta(pathname) {
  if (!pathname) return null
  // Trailing slash is not a different page.
  const clean = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  if (PAGE_META[clean]) return PAGE_META[clean]

  const parts = clean.split('/')
  for (const [pattern, meta] of Object.entries(PAGE_META)) {
    if (!pattern.includes(':')) continue
    const pp = pattern.split('/')
    if (pp.length !== parts.length) continue
    const ok = pp.every((seg, i) => (seg.startsWith(':') ? parts[i] !== '' : seg === parts[i]))
    if (ok) return meta
  }
  return null
}
