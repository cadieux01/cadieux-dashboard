// ============================================================================
// Relative time, pure and dependency-free.
// ----------------------------------------------------------------------------
// Lives apart from the card that uses it for two reasons: a module that
// exports both components and helpers breaks React Fast Refresh, and a pure
// function with an injectable clock can be unit tested, which a component
// cannot without a renderer.
//
// The clock is a PARAMETER, never read inside. Reading Date.now() during a
// render makes the output of a render depend on when it happened, which is
// both a lint error and a real source of flicker; the caller ticks a `now`
// in state instead, so every card on a screen agrees about the time.
// ============================================================================

/** "just now" / "6m ago" / "3h ago" / "2d ago". `now` is required. */
export function timeAgo(iso, now) {
  if (!iso) return ''
  const at = Date.parse(iso)
  if (!Number.isFinite(at)) return ''
  const secs = Math.max(0, Math.floor((now - at) / 1000))
  if (secs < 45) return 'just now'
  const mins = Math.floor(secs / 60)
  if (mins < 60) return `${Math.max(mins, 1)}m ago`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours}h ago`
  return `${Math.floor(hours / 24)}d ago`
}
