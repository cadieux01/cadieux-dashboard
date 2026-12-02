import test from 'node:test'
import assert from 'node:assert/strict'

import { stockStartNote, humanGap } from './stockStartNote.js'

const NOW = new Date('2026-12-03T10:00:00').getTime()
const HOUR = 3600_000
const DAY = 24 * HOUR

test('a future start is reported, not rejected', () => {
  const n = stockStartNote({ when: new Date(NOW + 3 * HOUR), shelfLifeDays: 2.5, now: NOW })
  assert.equal(n.kind, 'future')
  assert.match(n.text, /3 hours from now/)
  // It is a note, not an error — nothing in the shape says "invalid".
  assert.ok(!/invalid|can.t|cannot|error/i.test(n.text), n.text)
})

test('a future start wins over the expired check, however old the shelf life', () => {
  // A future start cannot also be expired; the future branch must come first.
  const n = stockStartNote({ when: new Date(NOW + DAY), shelfLifeDays: 0.001, now: NOW })
  assert.equal(n.kind, 'future')
})

test('a past start whose shelf life has run out is reported as expired', () => {
  // multigrain: 2.5 days. Started 4 days ago → expired 1.5 days ago.
  const n = stockStartNote({ when: new Date(NOW - 4 * DAY), shelfLifeDays: 2.5, now: NOW })
  assert.equal(n.kind, 'expired')
  assert.match(n.text, /shelf life of 60 hours/)   // 2.5 days reads as hours
  assert.match(n.text, /2 days ago/)            // 1.5 rounds to 2
})

test('an old start still inside its shelf life says nothing', () => {
  assert.equal(stockStartNote({ when: new Date(NOW - DAY), shelfLifeDays: 5, now: NOW }), null)
})

test('a start exactly at its expiry instant counts as expired', () => {
  const n = stockStartNote({ when: new Date(NOW - 5 * DAY), shelfLifeDays: 5, now: NOW })
  assert.equal(n.kind, 'expired')
})

test('an unknown shelf life produces NO expired note rather than a guessed one', () => {
  // Number('') and Number(null) are both 0 — a zero-day shelf life would make
  // every past start look expired. Emptiness must be rejected first.
  for (const v of [null, undefined, '', 'abc', 0, -1, NaN]) {
    assert.equal(
      stockStartNote({ when: new Date(NOW - 10 * DAY), shelfLifeDays: v, now: NOW }),
      null,
      `shelfLifeDays=${String(v)} must not produce a note`,
    )
  }
})

test('a shelf life arriving as a NUMERIC STRING behaves as the number', () => {
  const asNum = stockStartNote({ when: new Date(NOW - 4 * DAY), shelfLifeDays: 2.5, now: NOW })
  const asStr = stockStartNote({ when: new Date(NOW - 4 * DAY), shelfLifeDays: '2.50', now: NOW })
  assert.deepEqual(asStr, asNum)
})

test('a missing or invalid instant says nothing instead of throwing', () => {
  assert.equal(stockStartNote({ when: null, shelfLifeDays: 5, now: NOW }), null)
  assert.equal(stockStartNote({ when: new Date('nonsense'), shelfLifeDays: 5, now: NOW }), null)
  assert.equal(stockStartNote({ when: '2026-12-01', shelfLifeDays: 5, now: NOW }), null)
  assert.equal(stockStartNote({}), null)
  assert.equal(stockStartNote(), null)
})

test('the present instant is neither future nor expired', () => {
  assert.equal(stockStartNote({ when: new Date(NOW), shelfLifeDays: 5, now: NOW }), null)
})

test('a Date works as well as a timestamp for `now`', () => {
  const a = stockStartNote({ when: new Date(NOW + HOUR), shelfLifeDays: 5, now: NOW })
  const b = stockStartNote({ when: new Date(NOW + HOUR), shelfLifeDays: 5, now: new Date(NOW) })
  assert.deepEqual(a, b)
})

test('humanGap picks a sensible unit and pluralises', () => {
  assert.equal(humanGap(30_000), 'less than a minute')
  assert.equal(humanGap(60_000), '1 minute')
  assert.equal(humanGap(45 * 60_000), '45 minutes')
  assert.equal(humanGap(HOUR), '1 hour')
  assert.equal(humanGap(5 * HOUR), '5 hours')
  assert.equal(humanGap(DAY), '1 day')
  assert.equal(humanGap(3 * DAY), '3 days')
  // Sign is the caller's business; the gap itself is always spoken positively.
  assert.equal(humanGap(-3 * DAY), '3 days')
})
