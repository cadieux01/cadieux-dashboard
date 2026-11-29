// Run with: npm test
// Pins the two things that were actually wrong before this map existed: a
// route with no description at all, and two different pages sharing a title.

import test from 'node:test'
import assert from 'node:assert/strict'

import { PAGE_META, matchPageMeta } from './pageMeta.js'

test('every entry has a title and a real two-sentence description', () => {
  for (const [route, meta] of Object.entries(PAGE_META)) {
    assert.ok(meta.title && meta.title.trim().length > 0, `${route} has no title`)
    assert.ok(meta.description && meta.description.trim().length > 0, `${route} has no description`)
    // Two lines means two sentences, not one clause with a full stop on the end.
    const sentences = meta.description.split(/\.\s+|\.$/).filter(s => s.trim().length > 0)
    assert.ok(sentences.length >= 2, `${route} description is only one sentence: ${meta.description}`)
    // Long enough to say something, short enough for a sticky header.
    assert.ok(meta.description.length >= 40, `${route} description is too thin`)
    assert.ok(meta.description.length <= 220, `${route} description will overflow the header`)
  }
})

test('the two role-specific stock pages no longer share a title', () => {
  // This was the actual trap: /admin/stock (admin, production stock in) and
  // /admin/units (partner, what has been allotted) were BOTH "Stock".
  assert.equal(PAGE_META['/admin/stock'].title, 'Central Stock')
  assert.equal(PAGE_META['/admin/units'].title, 'My Stock')
  assert.notEqual(PAGE_META['/admin/stock'].title, PAGE_META['/admin/units'].title)
})

test('no two routes share a title unless they are the same page', () => {
  const byTitle = new Map()
  for (const [route, meta] of Object.entries(PAGE_META)) {
    if (!byTitle.has(meta.title)) byTitle.set(meta.title, [])
    byTitle.get(meta.title).push(route)
  }
  const shared = [...byTitle.entries()].filter(([, routes]) => routes.length > 1)
  // /admin/profile and /partner/profile are the same component, so they are
  // allowed to share. Anything else sharing a title is the Stock bug again.
  for (const [titleText, routes] of shared) {
    assert.deepEqual(
      routes.slice().sort(),
      ['/admin/profile', '/partner/profile'],
      `title "${titleText}" is shared by ${routes.join(', ')}`,
    )
  }
})

test('dynamic routes resolve through their :param segments', () => {
  assert.equal(matchPageMeta('/admin/partner/abc-123')?.title, 'Partner profile')
  assert.equal(matchPageMeta('/admin/agent/xyz')?.title, 'Agent profile')
  assert.equal(matchPageMeta('/admin/overview/variant/multigrain')?.title, 'Variant detail')
})

test('an exact route is never shadowed by a pattern of the same shape', () => {
  // /admin/overview/sold and /admin/partner/:id are both 4 segments deep.
  assert.equal(matchPageMeta('/admin/overview/sold')?.title, 'Sold')
  assert.equal(matchPageMeta('/admin/overview/partners')?.title, 'Partners')
})

test('a trailing slash is not a different page', () => {
  assert.equal(matchPageMeta('/admin/records/')?.title, 'Records')
})

test('an unlisted route returns null so the header renders nothing', () => {
  // Redirect-only routes and anything new without copy.
  assert.equal(matchPageMeta('/admin/sales-exec'), null)
  assert.equal(matchPageMeta('/admin/allot'), null)
  assert.equal(matchPageMeta('/login'), null)
  assert.equal(matchPageMeta(''), null)
  assert.equal(matchPageMeta(undefined), null)
})
