// ============================================================================
// stockStartNote — the advisory line under the "Stock start (clock)" picker.
// ----------------------------------------------------------------------------
// The picker itself no longer restricts anything: every minute, hour, day,
// month and a three-year span are selectable, and past AND future times are
// both allowed. The database agrees — create_central_batch and
// edit_central_batch take p_created_at exactly as given (the only now() in
// either is `coalesce(p_created_at, now())`, i.e. the default when none is
// passed), and central_stock_batches has no CHECK on created_at.
//
// So this module does NOT validate. It returns a short observation, or null.
// Nothing here can block a submit, and the caller must not treat a note as an
// error: the whole point of the change is that an unusual start time is a
// legitimate thing for Raja to enter, not a mistake to be prevented.
//
// Two observations are worth making:
//
//   future   The clock has not started yet. Worth saying because the batch
//            will sit at full shelf life and read "not started" until then.
//
//   expired  The shelf life, measured from the chosen start, has already run
//            out — so the entry lands straight in the Expired bucket. Worth
//            saying because it looks like a vanished batch otherwise.
//
// The expiry arithmetic mirrors the server exactly. logistics.batch_expiry is
//     select p_created_at + (s.shelf_life_days || ' days')::interval
// so expiry = start + days × 24h, and nothing else. If that function ever
// changes, this note goes stale — it is a hint, and the server's expiry_at
// remains the only authority for a countdown.
//
// Dependency-free (no React, no supabase) so `node --test` can load it. The
// './stockVariants.js' extension is required: Vite resolves it without, plain
// Node ESM does not, and dropping it breaks the test run while leaving the dev
// server and the build green.
// ============================================================================

import { formatShelfLife } from './stockVariants.js'

const MINUTE_MS = 60 * 1000
const HOUR_MS = 60 * MINUTE_MS
const DAY_MS = 24 * HOUR_MS

/** A coarse "3 hours" / "2 days" / "45 minutes" for a positive gap in ms. */
export function humanGap(ms) {
  const abs = Math.abs(ms)
  if (abs < MINUTE_MS) return 'less than a minute'
  if (abs < HOUR_MS) {
    const n = Math.round(abs / MINUTE_MS)
    return `${n} minute${n === 1 ? '' : 's'}`
  }
  if (abs < DAY_MS) {
    const n = Math.round(abs / HOUR_MS)
    return `${n} hour${n === 1 ? '' : 's'}`
  }
  const n = Math.round(abs / DAY_MS)
  return `${n} day${n === 1 ? '' : 's'}`
}

/**
 * An advisory note for a chosen stock-start instant, or null when there is
 * nothing to say.
 *
 *   { kind: 'future' | 'expired', text }
 *
 * `shelfLifeDays` may be a number, a numeric string ("2.50" — PostgREST sends
 * the numeric column as a string), or null/'' when it is not known. Unknown
 * means no expired note, never a guessed one.
 */
export function stockStartNote({ when, shelfLifeDays = null, now = Date.now() } = {}) {
  if (!(when instanceof Date) || Number.isNaN(when.getTime())) return null
  const nowMs = now instanceof Date ? now.getTime() : now
  if (!Number.isFinite(nowMs)) return null

  const startMs = when.getTime()

  if (startMs > nowMs) {
    return {
      kind: 'future',
      text: `Starts ${humanGap(startMs - nowMs)} from now — the shelf-life clock begins then.`,
    }
  }

  // Number('') and Number(null) are both 0, which is finite, so emptiness has
  // to be rejected BEFORE the coercion or a missing shelf life reads as a
  // zero-day one and every past start looks expired.
  if (shelfLifeDays === null || shelfLifeDays === undefined || shelfLifeDays === '') return null
  const days = Number(shelfLifeDays)
  if (!Number.isFinite(days) || days <= 0) return null

  const expiryMs = startMs + days * DAY_MS
  if (expiryMs <= nowMs) {
    return {
      kind: 'expired',
      text: `Already expired — a shelf life of ${formatShelfLife(days)} from this start ran out ${humanGap(nowMs - expiryMs)} ago.`,
    }
  }

  return null
}
