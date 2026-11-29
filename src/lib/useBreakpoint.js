import { useSyncExternalStore } from 'react'

// Tailwind's `sm` breakpoint. Kept as one constant so the JS branch and the
// utility classes it replaces can never drift apart.
const SM_UP = '(min-width: 640px)'

function subscribe(onChange) {
  const mql = window.matchMedia(SM_UP)
  mql.addEventListener('change', onChange)
  return () => mql.removeEventListener('change', onChange)
}

function getSnapshot() {
  return window.matchMedia(SM_UP).matches
}

// True at >= 640px. Deliberately useSyncExternalStore rather than
// useState + useEffect: the eslint config here errors on
// `react-hooks/set-state-in-effect`, and a subscribe/getSnapshot pair is the
// idiomatic way to read an external store like matchMedia anyway — it also
// avoids the first-paint flash where a useState default renders the wrong
// branch for one frame.
//
// WHY THIS EXISTS: the team screens used to render BOTH a mobile card list and
// a desktop table from the same array and hide one with `sm:hidden` /
// `hidden sm:block`. The hidden copy is still in the DOM, so it costs style
// and layout on every pointer move. Measured on /dashboard/admin/team at
// 1440x900 with 6 partners: 253 of 757 nodes (33%) were the invisible card
// list. Rendering one branch instead of both is what removes that cost — a
// `display:none` class does not.
export function useIsSmUp() {
  return useSyncExternalStore(subscribe, getSnapshot, () => true)
}
