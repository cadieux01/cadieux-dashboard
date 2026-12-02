import { useCallback, useEffect, useRef } from 'react'

import { buildYears } from '../lib/wheelYears'

// ============================================================================
// WheelDateTime — iOS Clock-style scroll-wheel date + time picker.
// ----------------------------------------------------------------------------
// SIX spinning columns, each with a small label above it:
//   Year · Month · Date   |   Hour · Minute · AM/PM   (12-hour clock)
// The centred row in each column is the selected value (shared highlight band
// + top/bottom fade).
//
// NO LIMITS. Every minute 00–59, every hour 1–12, AM and PM, every day of the
// month, all twelve months, and a Year wheel from last year to next year. Past
// AND future instants are both selectable. There is no `max`, no greyed or
// inert row, and no "can't be in the future" clamp anywhere in this file.
//
// That is deliberate, and the database agrees: create_central_batch and
// edit_central_batch take p_created_at exactly as given — the only now() in
// either is `coalesce(p_created_at, now())`, the default used when no instant
// is passed — and central_stock_batches has no CHECK on created_at. So a bound
// here would have been a UI-only restriction on something the server is happy
// to store. If a future or already-expired start is worth remarking on, the
// caller passes a `note` (see lib/stockStartNote.js); it is an observation
// under the wheels, never a block.
//
// Controlled: `value` is a JS Date; `onChange(Date)` fires whenever a wheel
// settles. Auto-fills to "now" when value is missing/invalid (the parent seeds
// it with new Date()). No native <input type=date/time> → no OS popup, so the
// dough cursor never has to yield to a native control.
//
// Input methods: touch drag / flick, mouse-wheel / trackpad, keyboard
// (↑/↓/Home/End), and tap a row to select it. Days auto-clamp to the month, so
// 31 Jan → Feb lands on the 28th/29th rather than spilling into March.
//
// PHONE LAYOUT. Six columns across a 390px screen would be ~45px each and the
// "AM/PM" heading would not fit. The wheels are therefore two groups — date and
// time — stacked on a phone and side by side from `sm` up. Each group carries
// its own highlight band and fade, because one band absolutely positioned over
// both rows would sit in the gap between them.
// ============================================================================

const ITEM_H = 36 // px per row
const PAD = ITEM_H * 2 // top/bottom spacer so the first/last row can centre
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const pad2 = (n) => String(n).padStart(2, '0')
const daysInMonth = (year, monthIdx) => new Date(year, monthIdx + 1, 0).getDate()

function Column({ items, index, onIndex, ariaLabel }) {
  const scrollerRef = useRef(null)
  const snapTimer = useRef(null)
  const isUserScrolling = useRef(false)
  // Every row is selectable. There is no cap: the previous version carried a
  // `maxIndex` that greyed out and blocked rows past an upper bound, and the
  // whole point of this change is that no such bound exists.
  const last = items.length - 1

  const scrollToIndex = useCallback((i, smooth) => {
    const el = scrollerRef.current
    if (!el) return
    el.scrollTo({ top: i * ITEM_H, behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  // Re-align when the value changes from outside (e.g. day clamped by month),
  // but never fight an in-progress user scroll.
  useEffect(() => {
    if (isUserScrolling.current) return
    scrollToIndex(index, false)
  }, [index, scrollToIndex])

  const handleScroll = () => {
    isUserScrolling.current = true
    if (snapTimer.current) clearTimeout(snapTimer.current)
    snapTimer.current = setTimeout(() => {
      const el = scrollerRef.current
      if (!el) return
      let i = Math.round(el.scrollTop / ITEM_H)
      // Clamped to the list's own ends only — a scroller cannot land outside
      // its own rows. This is not a date bound.
      i = Math.max(0, Math.min(last, i))
      el.scrollTo({ top: i * ITEM_H, behavior: 'smooth' })
      isUserScrolling.current = false
      if (i !== index) onIndex(i)
    }, 110)
  }

  const handleKey = (e) => {
    let i = index
    if (e.key === 'ArrowUp') i = index - 1
    else if (e.key === 'ArrowDown') i = index + 1
    else if (e.key === 'Home') i = 0
    else if (e.key === 'End') i = last
    else return
    e.preventDefault()
    i = Math.max(0, Math.min(last, i))
    scrollToIndex(i, true)
    if (i !== index) onIndex(i)
  }

  return (
    <div
      ref={scrollerRef}
      onScroll={handleScroll}
      onKeyDown={handleKey}
      tabIndex={0}
      role="spinbutton"
      aria-label={ariaLabel}
      aria-valuetext={String(items[index]?.label ?? '')}
      className="hide-scrollbar flex-1 select-none overflow-y-scroll rounded-lg bg-white/40 focus:outline-none focus:ring-2 focus:ring-[#024628]/30"
      style={{
        height: ITEM_H * 5,
        scrollSnapType: 'y mandatory',
        WebkitOverflowScrolling: 'touch',
        touchAction: 'pan-y',
      }}
    >
      <div style={{ height: PAD }} />
      {items.map((it, i) => (
        <div
          key={it.key}
          onClick={() => { scrollToIndex(i, true); if (i !== index) onIndex(i) }}
          className={`flex cursor-pointer items-center justify-center font-display font-bold tabular-nums transition-colors ${
            i === index ? 'text-[20px] text-[#024628]' : 'text-[15px] text-[#9AA89E]'
          }`}
          style={{ height: ITEM_H, scrollSnapAlign: 'center' }}
        >
          {it.label}
        </div>
      ))}
      <div style={{ height: PAD }} />
    </div>
  )
}

// One group of wheels (date, or time) with its own centre band and fade.
function WheelGroup({ cols }) {
  return (
    <div className="flex-1">
      {/* Per-column labels, on the token rather than a literal.

          These were #5C6D62, which index.css documented as "the lightest
          that PASSES" — true on white (5.50), false on this tinted strip
          (4.63). An earlier commit pinned them to a one-off #4E5D54; they
          now use text-slate-400, which IS #4A594F — 6.25:1 on this strip,
          and never below the 5.39:1 the token's own note records as its
          worst case app-wide. One ink, one name, no literal. */}
      <div className="mb-1 flex gap-1.5">
        {cols.map((c) => (
          <span key={c.key} className="flex-1 text-center text-sm font-semibold uppercase tracking-wide text-slate-400">
            {c.heading}
          </span>
        ))}
      </div>
      <div className="relative">
        {/* centre highlight band */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-x-0 top-1/2 z-0 -translate-y-1/2 rounded-lg border-y-2 border-[#024628]/30 bg-[#024628]/5"
          style={{ height: ITEM_H }}
        />
        {/* top/bottom fade */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-20"
          style={{
            background:
              'linear-gradient(to bottom, #F0EBE3 0%, rgba(240,235,227,0) 38%, rgba(240,235,227,0) 62%, #F0EBE3 100%)',
          }}
        />
        <div className="relative z-10 flex gap-1.5">
          {cols.map((c) => (
            <Column key={c.key} items={c.items} index={c.index} onIndex={c.onIndex} ariaLabel={c.aria} />
          ))}
        </div>
      </div>
    </div>
  )
}

export default function WheelDateTime({ value, onChange, label, hint, note }) {
  const d = value instanceof Date && !Number.isNaN(value.getTime()) ? value : new Date()

  const year = d.getFullYear()
  const monthIdx = d.getMonth()
  const day = d.getDate()
  const hour24 = d.getHours()
  const minute = d.getMinutes()

  const isPM = hour24 >= 12
  const hour12 = hour24 % 12 === 0 ? 12 : hour24 % 12

  const dim = daysInMonth(year, monthIdx)

  // Last year → next year, plus the value's own year when it falls outside
  // that span, so editing an older batch can still show its real year rather
  // than scrolling to a row that does not exist. See lib/wheelYears.js.
  const years = buildYears(year)

  const yearItems = years.map((y) => ({ key: y, label: String(y) }))
  const monthItems = MONTHS.map((m, i) => ({ key: i, label: m }))
  const dayItems = Array.from({ length: dim }, (_, i) => ({ key: i + 1, label: pad2(i + 1) }))
  const hourItems = Array.from({ length: 12 }, (_, i) => ({ key: i + 1, label: pad2(i + 1) }))
  const minuteItems = Array.from({ length: 60 }, (_, i) => ({ key: i, label: pad2(i) }))
  const ampmItems = [{ key: 'AM', label: 'AM' }, { key: 'PM', label: 'PM' }]

  // Build a new Date from the parts, clamping the day to the chosen month and
  // folding 12-hour + AM/PM back into a 24-hour value. No upper or lower
  // bound: whatever the wheels say is what the parent gets.
  const emit = (yr, mo, dy, h12, mm, pm) => {
    const safeDay = Math.min(dy, daysInMonth(yr, mo))
    const h24 = (h12 % 12) + (pm ? 12 : 0)
    onChange(new Date(yr, mo, safeDay, h24, mm, 0, 0))
  }

  const DATE_COLS = [
    { key: 'year', heading: 'Year', items: yearItems, index: Math.max(0, years.indexOf(year)),
      onIndex: (i) => emit(years[i], monthIdx, day, hour12, minute, isPM), aria: 'Year' },
    { key: 'month', heading: 'Month', items: monthItems, index: monthIdx,
      onIndex: (i) => emit(year, i, day, hour12, minute, isPM), aria: 'Month' },
    { key: 'date', heading: 'Date', items: dayItems, index: day - 1,
      onIndex: (i) => emit(year, monthIdx, i + 1, hour12, minute, isPM), aria: 'Date' },
  ]

  const TIME_COLS = [
    { key: 'hour', heading: 'Hour', items: hourItems, index: hour12 - 1,
      onIndex: (i) => emit(year, monthIdx, day, i + 1, minute, isPM), aria: 'Hour' },
    { key: 'minute', heading: 'Min', items: minuteItems, index: minute,
      onIndex: (i) => emit(year, monthIdx, day, hour12, i, isPM), aria: 'Minute' },
    { key: 'ampm', heading: 'AM/PM', items: ampmItems, index: isPM ? 1 : 0,
      onIndex: (i) => emit(year, monthIdx, day, hour12, minute, i === 1), aria: 'AM or PM' },
  ]

  return (
    <div>
      {label && <p className="mb-1 block text-sm text-slate-400">{label}</p>}
      <div className="rounded-xl border border-[#E8E0D4] bg-[#F0EBE3] px-2 pb-2 pt-1.5">
        {/* Date wheels above time wheels on a phone, side by side from `sm`. */}
        <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
          <WheelGroup cols={DATE_COLS} />
          <WheelGroup cols={TIME_COLS} />
        </div>
      </div>
      <p className="mt-1 text-center text-sm text-slate-400">scroll the wheels · any date or time · defaults to now</p>
      {/* An advisory line, never a validation error — amber, not rose, and the
          submit button stays enabled either way. */}
      {note && <p className="mt-0.5 text-center text-sm font-medium text-amber-700">{note}</p>}
      {hint && <p className="mt-0.5 text-center text-sm text-slate-400">{hint}</p>}
    </div>
  )
}
