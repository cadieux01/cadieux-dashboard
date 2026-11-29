// ============================================================================
// Run with:  npm test     (node --test, no test framework installed)
// ----------------------------------------------------------------------------
// NOTE: this branch has no `test` script yet. The sibling branch
// feat/sale-items-and-customers adds
//     "test": "node --test \"src/**/*.test.js\""
// to package.json, and this file is named and placed to be picked up by that
// glob. Until that branch merges, run it directly:
//     node --test src/lib/fetchAllRows.test.js
//
// These tests exist for ONE regression: PostgREST caps a response at 1000 rows
// and returns the truncated page with HTTP 200 and NO error, which is
// indistinguishable from a complete answer. A capped query does not look
// broken — it looks like a smaller business. On the website side that silently
// hid 368 customers.
//
// The case that matters is 'an exactly-full page is not mistaken for the end':
// the loop must ask for one more page after a full one, because a page of
// exactly pageSize rows carries no information about whether more exist.
//
// Deliberately imports only ./fetchAllRows.js, which imports nothing. Pulling
// in ./supabase.js would drag in `import.meta.env` (Vite-only) and these tests
// could not run under plain node.
// ============================================================================

import test from 'node:test'
import assert from 'node:assert/strict'
import { fetchAllRows, POSTGREST_MAX_ROWS } from './fetchAllRows.js'

const rows = (n, off = 0) => Array.from({ length: n }, (_, i) => ({ i: i + off }))

test('cap constant matches the PostgREST limit this project enforces', () => {
  assert.equal(POSTGREST_MAX_ROWS, 1000)
})

test('a short first page is returned as-is, with ONE request', async () => {
  const calls = []
  const out = await fetchAllRows((f, t) => { calls.push([f, t]); return Promise.resolve({ data: rows(7) }) })
  assert.equal(out.length, 7)
  assert.deepEqual(calls, [[0, 999]])
})

test('THE BUG THIS FIXES: an exactly-full page is not mistaken for the end', async () => {
  const calls = []
  const out = await fetchAllRows((f, t) => {
    calls.push([f, t])
    return Promise.resolve({ data: f === 0 ? rows(1000) : rows(368, 1000) })
  })
  // 1368 rows: the un-paged query would have returned 1000 and hidden 368.
  assert.equal(out.length, 1368)
  assert.deepEqual(calls, [[0, 999], [1000, 1999]])
  assert.equal(out[1367].i, 1367)
})

test('three pages concatenate in order', async () => {
  const out = await fetchAllRows((f) =>
    Promise.resolve({ data: f < 2000 ? rows(1000, f) : rows(5, 2000) }))
  assert.equal(out.length, 2005)
  assert.deepEqual(out.slice(0, 2).map(r => r.i), [0, 1])
  assert.equal(out[2004].i, 2004)
})

test('an exact multiple of the page size still asks once more', async () => {
  const calls = []
  const out = await fetchAllRows((f, t) => {
    calls.push([f, t]); return Promise.resolve({ data: f === 0 ? rows(1000) : [] })
  })
  assert.equal(out.length, 1000)
  assert.equal(calls.length, 2, 'must not assume a full page is the last page')
})

test('an error is thrown, never swallowed into a short list', async () => {
  await assert.rejects(
    () => fetchAllRows(() => Promise.resolve({ error: new Error('boom') })),
    /boom/,
  )
})

test('null data is treated as empty, not as a crash', async () => {
  assert.deepEqual(await fetchAllRows(() => Promise.resolve({ data: null })), [])
})
