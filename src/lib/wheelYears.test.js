import test from 'node:test'
import assert from 'node:assert/strict'

import { buildYears, YEAR_SPAN } from './wheelYears.js'

const NOW = new Date('2026-12-03T10:00:00').getTime()

test('the wheel spans last year through next year', () => {
  assert.deepEqual(buildYears(2026, NOW), [2025, 2026, 2027])
  assert.equal(YEAR_SPAN, 1)
})

test("a value from outside the span is still representable", () => {
  // The bug this guards: a 2024 batch edited today would have index -1 on a
  // 2025–2027 wheel, and the column would scroll to a nonsense row and then
  // rewrite the batch's year on the next settle.
  assert.deepEqual(buildYears(2024, NOW), [2024, 2025, 2026, 2027])
  assert.deepEqual(buildYears(2031, NOW), [2025, 2026, 2027, 2031])
})

test('every value year has an index on its own wheel', () => {
  for (const y of [1999, 2024, 2025, 2026, 2027, 2040]) {
    assert.ok(buildYears(y, NOW).indexOf(y) >= 0, `${y} is missing from its own wheel`)
  }
})

test('a year inside the span is not duplicated', () => {
  const years = buildYears(2025, NOW)
  assert.deepEqual(years, [2025, 2026, 2027])
  assert.equal(new Set(years).size, years.length)
})

test('the list is always sorted ascending', () => {
  for (const y of [2020, 2026, 2099]) {
    const years = buildYears(y, NOW)
    assert.deepEqual(years, [...years].sort((a, b) => a - b))
  }
})

test('a missing or non-integer value year degrades to the plain span', () => {
  for (const v of [null, undefined, NaN, 2026.5, '2026']) {
    assert.deepEqual(buildYears(v, NOW), [2025, 2026, 2027], `valueYear=${String(v)}`)
  }
})

test('the span follows the clock, and a Date works as well as a timestamp', () => {
  assert.deepEqual(buildYears(2030, new Date('2030-01-01T00:00:00')), [2029, 2030, 2031])
  assert.deepEqual(buildYears(2026, new Date(NOW)), buildYears(2026, NOW))
})
