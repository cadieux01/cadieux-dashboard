import test from 'node:test'
import assert from 'node:assert/strict'

import {
  EXPIRING_SOON_FRACTION,
  resolveExpiry,
  hoursUntil,
  shelfInfo,
  timeLabel,
  sellDay,
} from './shelfLife.js'

// A bare date is read as LOCAL midnight, so the fixtures are built from a
// local-midnight anchor. The suite must agree with the module in whatever
// timezone it runs in, not only in IST.
const START_DATE = '2026-12-01'
const START_MS = new Date('2026-12-01T00:00:00').getTime()
const HOUR = 3600_000
const DAY = 24 * HOUR

// The live values, for reference. They are NOT imported from the module —
// that is the point of this change; the module holds no shelf lives.
const PROD = { multigrain: 2.5, plain: 5 }

test('the module exports no shelf-life constants at all', async () => {
  const mod = await import('./shelfLife.js')
  assert.equal(mod.SHELF_LIFE, undefined, 'SHELF_LIFE must be gone')
  assert.equal(mod.shelfDays, undefined, 'shelfDays took a variant and a constant')
  assert.equal(mod.getAssignmentStatus, undefined, 'variant-keyed status is gone')
  assert.equal(mod.timeRemaining, undefined, 'variant-keyed remaining is gone')
  // Nothing exported may be a map keyed by a variant name.
  for (const [name, value] of Object.entries(mod)) {
    if (value && typeof value === 'object') {
      assert.ok(!('multigrain' in value), `${name} is still keyed by variant`)
      assert.ok(!('plain' in value), `${name} is still keyed by variant`)
    }
  }
})

// ------------------------------------------------------------ resolveExpiry

test("the server's expiry_at always wins over a derived one", () => {
  // Give it BOTH, and disagreeing: the server's value must come back.
  const serverExpiry = new Date(START_MS + 9 * DAY).toISOString()
  const r = resolveExpiry({ expiryAt: serverExpiry, startedAt: START_DATE, shelfLifeDays: 2.5 })
  assert.equal(r.source, 'batch')
  assert.equal(r.expiryMs, Date.parse(serverExpiry))
  assert.notEqual(r.expiryMs, START_MS + 2.5 * DAY)
})

test('with no batch, expiry is derived from the shelf life read off the server', () => {
  const r = resolveExpiry({ startedAt: START_DATE, shelfLifeDays: PROD.multigrain })
  assert.equal(r.source, 'shelf_life_settings')
  assert.equal(r.expiryMs, START_MS + 60 * HOUR)   // 2.5 days = 60 hours
})

test('a shelf life arriving as a NUMERIC STRING derives the same instant', () => {
  const asNumber = resolveExpiry({ startedAt: START_DATE, shelfLifeDays: 2.5 })
  const asString = resolveExpiry({ startedAt: START_DATE, shelfLifeDays: '2.50' })
  assert.equal(asString.expiryMs, asNumber.expiryMs)
})

test('expiry is UNKNOWN rather than guessed when neither source is available', () => {
  // This is the whole safety property: the constants are gone, so there is
  // nothing left to fall back on, and the code must say so.
  assert.deepEqual(resolveExpiry({ startedAt: START_DATE }), { expiryMs: null, source: 'unknown' })
  assert.deepEqual(resolveExpiry({ shelfLifeDays: 2.5 }), { expiryMs: null, source: 'unknown' })
  assert.deepEqual(resolveExpiry({}), { expiryMs: null, source: 'unknown' })
  assert.deepEqual(resolveExpiry(), { expiryMs: null, source: 'unknown' })
  // A zero or negative shelf life is not a shelf life.
  assert.equal(resolveExpiry({ startedAt: START_DATE, shelfLifeDays: 0 }).expiryMs, null)
  assert.equal(resolveExpiry({ startedAt: START_DATE, shelfLifeDays: -1 }).expiryMs, null)
  // Number('') is 0 — it must not read as a shelf life either.
  assert.equal(resolveExpiry({ startedAt: START_DATE, shelfLifeDays: '' }).expiryMs, null)
})

// ------------------------------------------------------------ shelfInfo

test('an unknown row reports known:false and nulls, not zeros', () => {
  const info = shelfInfo({ startedAt: null, shelfLifeDays: null, now: START_MS })
  assert.equal(info.known, false)
  assert.equal(info.status, null)
  assert.equal(info.hoursRemaining, null)
  assert.equal(info.total, null)
  assert.equal(info.daysLeft, null)
  assert.equal(info.pctUsed, null)
  // A zero would render as "0 days left" — a confident, wrong answer.
  assert.notEqual(info.daysLeft, 0)
})

test('multigrain runs a 60-hour clock, not 72', () => {
  // The bug this change exists to kill: the old constant said 3 days.
  const now = START_MS + 60 * HOUR - HOUR     // one hour before expiry
  const info = shelfInfo({ startedAt: START_DATE, shelfLifeDays: PROD.multigrain, now })
  assert.equal(info.known, true)
  assert.ok(Math.abs(info.hoursRemaining - 1) < 1e-9)
  assert.ok(Math.abs(info.total - 2.5) < 1e-9)
  // Under the old 3-day constant this instant had 13 hours left and read
  // 'active'; it is in fact nearly over.
  assert.equal(info.status, 'expiring_soon')
})

test('plain runs a 5-day clock, not 6', () => {
  const now = START_MS + 5 * DAY + HOUR       // one hour PAST expiry
  const info = shelfInfo({ startedAt: START_DATE, shelfLifeDays: PROD.plain, now })
  assert.equal(info.status, 'expired')
  assert.ok(info.hoursRemaining < 0)
  // The old constant would have called this active with a day to go.
  assert.ok(Math.abs(info.total - 5) < 1e-9)
})

test('total comes from the batch span, so an admin edit is reflected', () => {
  // The server recomputed expiry_at to 4 days after the start. The client is
  // told the shelf life is still 2.5 — stale. The span must win.
  const info = shelfInfo({
    startedAt: START_DATE,
    expiryAt: new Date(START_MS + 4 * DAY).toISOString(),
    shelfLifeDays: 2.5,
    now: START_MS + DAY,
  })
  assert.equal(info.source, 'batch')
  assert.ok(Math.abs(info.total - 4) < 1e-9, `total was ${info.total}`)
  assert.equal(info.daysLeft, 3)
})

test('status crosses to expiring_soon at exactly the fraction boundary', () => {
  const total = PROD.plain                   // 120 hours
  const warn = total * 24 * EXPIRING_SOON_FRACTION   // 40 hours
  const justBefore = shelfInfo({ startedAt: START_DATE, shelfLifeDays: total,
    now: START_MS + (total * 24 - warn - 1) * HOUR })
  const justAfter = shelfInfo({ startedAt: START_DATE, shelfLifeDays: total,
    now: START_MS + (total * 24 - warn + 1) * HOUR })
  assert.equal(justBefore.status, 'active')
  assert.equal(justAfter.status, 'expiring_soon')
})

test('a fresh row is active, and pctUsed tracks the real span', () => {
  const info = shelfInfo({ startedAt: START_DATE, shelfLifeDays: PROD.plain, now: START_MS + DAY })
  assert.equal(info.status, 'active')
  assert.ok(Math.abs(info.pctUsed - 20) < 1e-9, `pctUsed was ${info.pctUsed}`)
  assert.equal(info.day, 2)
  assert.equal(info.lastDay, false)
})

test('a 2.5-day life has a short final day, and lastDay fires on it', () => {
  // ceil(2.5) = 3, so day 3 exists and is 12 hours long.
  const onDay3 = shelfInfo({ startedAt: START_DATE, shelfLifeDays: 2.5, now: START_MS + 50 * HOUR })
  assert.equal(onDay3.day, 3)
  assert.equal(onDay3.lastDay, true)
  assert.equal(onDay3.status, 'expiring_soon')
  // Once past, lastDay stops being true — expired is not "on its last day".
  const past = shelfInfo({ startedAt: START_DATE, shelfLifeDays: 2.5, now: START_MS + 61 * HOUR })
  assert.equal(past.status, 'expired')
  assert.equal(past.lastDay, false)
})

test('day and pctUsed are clamped, never out of range', () => {
  const longPast = shelfInfo({ startedAt: START_DATE, shelfLifeDays: 2.5, now: START_MS + 40 * DAY })
  assert.equal(longPast.pctUsed, 100)
  assert.equal(longPast.day, 3)
  assert.equal(longPast.daysLeft, 0)
  const beforeStart = shelfInfo({ startedAt: START_DATE, shelfLifeDays: 2.5, now: START_MS - 5 * DAY })
  assert.equal(beforeStart.pctUsed, 0)
  assert.equal(beforeStart.day, 1)
})

test('a Date instance works as well as a timestamp for `now`', () => {
  const a = shelfInfo({ startedAt: START_DATE, shelfLifeDays: 2.5, now: START_MS + DAY })
  const b = shelfInfo({ startedAt: START_DATE, shelfLifeDays: 2.5, now: new Date(START_MS + DAY) })
  assert.deepEqual(a, b)
})

// ------------------------------------------------------------ small helpers

test('hoursUntil is null for an unknown expiry, signed otherwise', () => {
  assert.equal(hoursUntil(null), null)
  assert.equal(hoursUntil(undefined), null)
  assert.equal(hoursUntil(START_MS + 5 * HOUR, START_MS), 5)
  assert.equal(hoursUntil(START_MS - 5 * HOUR, START_MS), -5)
})

test('timeLabel renders an em-dash for unknown, never NaN', () => {
  assert.equal(timeLabel(null), '—')
  assert.equal(timeLabel(undefined), '—')
  assert.equal(timeLabel(NaN), '—')
  assert.equal(timeLabel(0.5), '<1h left')
  assert.equal(timeLabel(-0.5), 'Just expired')
  assert.equal(timeLabel(5), '5h left')
  assert.equal(timeLabel(-5), '5h past')
  assert.equal(timeLabel(60), '3d left')
  assert.equal(timeLabel(-60), '3d past')
})

test('sellDay is 1-based from the assignment date', () => {
  assert.equal(sellDay('2026-12-01', '2026-12-01'), 1)
  assert.equal(sellDay('2026-12-01', '2026-12-03'), 3)
  // A sale dated before assignment cannot be day 0 or negative.
  assert.equal(sellDay('2026-12-05', '2026-12-01'), 1)
  assert.equal(sellDay(null, '2026-12-01'), 1)
  assert.equal(sellDay('2026-12-01', null), 1)
})
