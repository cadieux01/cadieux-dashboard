import test from 'node:test'
import assert from 'node:assert/strict'

import {
  STOCK_VARIANTS,
  STOCK_VARIANT_KEYS,
  BREAD_VARIANT_KEYS,
  SHELF_LIFE_FALLBACK,
  stockVariantName,
  stockVariantShort,
  isBreadVariant,
  formatShelfLife,
  toShelfDays,
} from './stockVariants.js'

// The keys are what the database's CHECK constraints accept, verified against
// prod. A typo here is not a cosmetic bug: create_central_batch would reject
// the row and the admin would see a constraint error on a dropdown they were
// offered.
const DB_KEYS = [
  'multigrain',
  'plain',
  'burger-bun',
  'pizza-base',
  'multigrain-bun',
  'multigrain-pizza-base',
]

test('the catalogue is exactly the six keys the database accepts', () => {
  assert.equal(STOCK_VARIANT_KEYS.length, 6)
  assert.deepEqual([...STOCK_VARIANT_KEYS].sort(), [...DB_KEYS].sort())
  // no duplicates
  assert.equal(new Set(STOCK_VARIANT_KEYS).size, 6)
})

test('the dropdown order is the order the brief specified', () => {
  assert.deepEqual(STOCK_VARIANTS.map((v) => v.name), [
    'Multigrain Protein Bread',
    'Protein Rich Bread',
    'Protein Burger Bun',
    'Multigrain Protein Burger Bun',
    'Protein Pizza Base',
    'Multigrain Protein Pizza Base',
  ])
})

test("'plain' is LABELLED Protein Rich but the key never changes", () => {
  // The whole point: display renamed, key untouched. If the key ever drifts to
  // 'protein-rich' every existing row, RPC call and URL breaks.
  assert.equal(stockVariantName('plain'), 'Protein Rich Bread')
  assert.equal(stockVariantShort('plain'), 'Protein Rich')
  assert.ok(STOCK_VARIANT_KEYS.includes('plain'))
  assert.ok(!STOCK_VARIANT_KEYS.some((k) => k.includes('rich')))
  assert.ok(BREAD_VARIANT_KEYS.includes('plain'))
})

test('an unknown key falls back to itself rather than rendering undefined', () => {
  assert.equal(stockVariantName('sourdough'), 'sourdough')
  assert.equal(stockVariantShort('sourdough'), 'sourdough')
})

// ----------------------------------------------------------- requirement 4
// This is the regression guard for "the new items must never appear on the
// assignment / partner / agent screens". Those screens iterate the bread set;
// if someone later widens it to "keep things consistent", the UI starts
// offering variants that logistics.allotments' CHECK constraint rejects.

test('the bread set is exactly two and excludes all four new items', () => {
  assert.deepEqual(BREAD_VARIANT_KEYS, ['multigrain', 'plain'])
  for (const k of ['burger-bun', 'pizza-base', 'multigrain-bun', 'multigrain-pizza-base']) {
    assert.equal(isBreadVariant(k), false, `${k} must not be assignable`)
  }
  assert.equal(isBreadVariant('multigrain'), true)
  assert.equal(isBreadVariant('plain'), true)
})

test("'multigrain-bun' is not treated as bread by a prefix accident", () => {
  // Naive code does variant.startsWith('multigrain') — which is true for
  // multigrain-bun AND multigrain-pizza-base.
  assert.equal(isBreadVariant('multigrain-bun'), false)
  assert.equal(isBreadVariant('multigrain-pizza-base'), false)
})

// ----------------------------------------------------------- shelf life

test('a fractional day is shown in hours, never as "2.5 days"', () => {
  assert.equal(formatShelfLife(2.5), '60 hours')
  assert.equal(formatShelfLife(0.25), '6 hours')
  assert.equal(formatShelfLife(1.5), '36 hours')
  // 1/24 of a day is exactly one hour — singular.
  assert.equal(formatShelfLife(1 / 24), '1 hour')
})

test('whole days stay days, with correct singular/plural', () => {
  assert.equal(formatShelfLife(1), '1 day')
  assert.equal(formatShelfLife(4), '4 days')
  assert.equal(formatShelfLife(5), '5 days')
  assert.equal(formatShelfLife(6), '6 days')
})

test('a string from PostgREST formats the same as a number', () => {
  // numeric arrives as "2.50" / "5.00" over the wire.
  assert.equal(formatShelfLife('2.50'), '60 hours')
  assert.equal(formatShelfLife('5.00'), '5 days')
  assert.equal(formatShelfLife('4.00'), '4 days')
})

test('a value that is neither whole days nor whole hours is not rounded away', () => {
  // 2.51 days = 60.24 hours. Showing "60 hours" would be a quiet lie.
  assert.equal(formatShelfLife(2.51), '2.5 days')
})

test('a missing or unparseable shelf life renders as em-dash, not NaN', () => {
  assert.equal(formatShelfLife(null), '—')
  assert.equal(formatShelfLife(undefined), '—')
  assert.equal(formatShelfLife('abc'), '—')
})

test('toShelfDays turns the wire string into a real number', () => {
  assert.equal(toShelfDays('2.50'), 2.5)
  assert.strictEqual(toShelfDays('5.00'), 5)
  assert.equal(typeof toShelfDays('2.50'), 'number')
  // The bug this exists to prevent: string comparison and string maths.
  assert.notEqual('2.50', 2.5)
  assert.equal(toShelfDays('2.50') * 24, 60)
})

test('toShelfDays falls back rather than yielding NaN', () => {
  assert.equal(toShelfDays(null, 6), 6)
  assert.equal(toShelfDays('', 6), 6)        // Number('') is 0 — must not pass
  assert.equal(toShelfDays('abc', 6), 6)
  assert.equal(toShelfDays(undefined, 6), 6)
})

test('the fallbacks match the live shelf_life_settings rows', () => {
  // Read from prod 2 Dec 2026. If a product is added to the catalogue without
  // a shelf life, it would silently fall back to 0 days — every batch expired
  // on creation.
  assert.deepEqual(SHELF_LIFE_FALLBACK, {
    multigrain: 2.5,
    plain: 5,
    'burger-bun': 6,
    'multigrain-bun': 4,
    'pizza-base': 6,
    'multigrain-pizza-base': 4,
  })
  for (const k of STOCK_VARIANT_KEYS) {
    assert.ok(SHELF_LIFE_FALLBACK[k] > 0, `${k} needs a shelf-life fallback`)
  }
})
