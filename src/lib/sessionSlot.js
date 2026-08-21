/**
 * Per-tab session slot for multi-role login on one machine.
 *
 * PROBLEM
 * -------
 * Supabase-js keys its localStorage session under one origin-wide key
 * (`sb-<ref>-auth-token`). Signing in as agent on the same origin therefore
 * overwrites an admin session (and vice versa). Same collision applies to a
 * handful of other browser-storage keys we own (idle tracker, PIN cache,
 * bridge-token cache, demo flags).
 *
 * SOLUTION
 * --------
 * A "slot" — one of 'admin' | 'agent' | 'partner' — is captured from the URL
 * (`?as=admin`) on first load of a tab and remembered in sessionStorage.
 * sessionStorage is per-tab and survives reload but dies on tab close, which
 * is exactly the granularity we want. Every storage key that could otherwise
 * collide across tabs is passed through `scopedKey(base)` which appends
 * `-<slot>` when a slot is set.
 *
 * BACK-COMPAT
 * -----------
 * When no slot is set (i.e. plain `/dashboard/` without `?as=`), `scopedKey`
 * returns the base key UNCHANGED. Anyone currently signed in continues to
 * read/write the same keys they used before this change, so this deploy
 * cannot log anybody out.
 *
 * FIRST-CALL SIDE EFFECT
 * ----------------------
 * The module-scope `slot` is initialised once, immediately when this file is
 * first imported. Because supabase.js imports this module before calling
 * createClient, the storageKey is decided before Supabase touches storage.
 * Later calls to `getSessionSlot()` just return the captured value.
 */

const VALID_SLOTS = ['admin', 'agent', 'partner']
const SLOT_STORAGE_KEY = 'cdx_session_slot'

function captureSlot() {
  if (typeof window === 'undefined') return null
  try {
    // URL param wins so a fresh tab opened via bookmark always sets its slot.
    const params = new URLSearchParams(window.location.search)
    const fromUrl = (params.get('as') || '').toLowerCase()
    if (VALID_SLOTS.includes(fromUrl)) {
      try { sessionStorage.setItem(SLOT_STORAGE_KEY, fromUrl) } catch { /* ignore */ }
      return fromUrl
    }
    // Otherwise fall back to a slot this tab has already been assigned so
    // reloads and in-tab navigation keep the same session.
    const fromStorage = (sessionStorage.getItem(SLOT_STORAGE_KEY) || '').toLowerCase()
    if (VALID_SLOTS.includes(fromStorage)) return fromStorage
  } catch {
    /* sessionStorage / URL unavailable — treat as unslotted */
  }
  return null
}

const slot = captureSlot()

/** Returns the slot for this tab, or null if the tab was opened without one. */
export function getSessionSlot() {
  return slot
}

/**
 * Append `-<slot>` to the given base key when a slot is set. When no slot is
 * set the base key is returned unchanged — this is the guarantee that
 * pre-existing sessions/preferences carry over across this deploy.
 */
export function scopedKey(baseKey) {
  if (!slot) return baseKey
  return `${baseKey}-${slot}`
}
