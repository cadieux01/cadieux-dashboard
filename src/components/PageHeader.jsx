import { useLocation } from 'react-router-dom'
import { matchPageMeta } from '../lib/pageMeta'

// ============================================================================
// PAGE HEADER — the title + two-line description every route now carries.
// ----------------------------------------------------------------------------
// Copy lives in lib/pageMeta.js, keyed by route, so the whole set can be read
// and reviewed in one place. A page normally renders <PageHeader /> with no
// props at all and the right words appear. Pass `title`/`description` only to
// override, and children for the action controls that sit on the right.
//
// The subtitle used to be `hidden truncate sm:block` wherever it existed:
// invisible on mobile, and clamped to ONE line with an ellipsis on desktop.
// A two-line description cannot survive `truncate`, so both are gone — it now
// shows at every width and is allowed to wrap. The width cap in
// .dashboard-subtitle is what keeps it to roughly two lines.
// ============================================================================

export default function PageHeader({ title, description, children, className = '' }) {
  const { pathname } = useLocation()
  const meta = matchPageMeta(pathname)

  const heading = title ?? meta?.title
  const copy = description ?? meta?.description

  // No copy and no override means an unlisted route. Render nothing rather
  // than an empty sticky bar.
  if (!heading) return null

  return (
    <div className={`dashboard-page-header ${className}`.trim()}>
      <div className="min-w-0">
        <h1 className="dashboard-title">{heading}</h1>
        {copy ? <p className="dashboard-subtitle">{copy}</p> : null}
      </div>
      {children ? <div className="flex shrink-0 items-center gap-2">{children}</div> : null}
    </div>
  )
}

// ============================================================================
// PageDescription — just the two-line description, no sticky bar.
// ----------------------------------------------------------------------------
// Most screens do NOT use the standard .dashboard-page-header. They build a
// bespoke heading row: a title beside a refresh button, a KPI panel alongside,
// a kicker above, tab buttons below. Swapping those for <PageHeader /> would be
// a layout refactor of each one, so instead they keep their own heading and
// drop this in where the description belongs. Same copy, same source of truth,
// no layout change.
// ============================================================================
export function PageDescription({ className = '' }) {
  const { pathname } = useLocation()
  const copy = matchPageMeta(pathname)?.description
  if (!copy) return null
  return <p className={`dashboard-subtitle ${className}`.trim()}>{copy}</p>
}
