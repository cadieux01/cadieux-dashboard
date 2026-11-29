// ============================================================================
// Run with:  npm test     (node --test, no test framework installed)
// ----------------------------------------------------------------------------
// The regression these pin: a lapsed sign-in must NOT be reported as an RLS
// misconfiguration. The /dashboard screen used to tell everyone whose token
// had expired to go run SQL against a table that does not exist. Getting this
// classification right is the whole fix — everything downstream is copy.
// ============================================================================

import test from 'node:test'
import assert from 'node:assert/strict'

import {
  SESSION_EXPIRED,
  SESSION_VALID,
  classifySession,
} from './sessionDiagnosis.js'

const NOW = 1_764_400_000_000 // fixed clock, so these never rot
const SEC = 1000

test('no session at all is an expired sign-in, not a policy problem', () => {
  assert.equal(classifySession(null, null, NOW), SESSION_EXPIRED)
  assert.equal(classifySession(undefined, null, NOW), SESSION_EXPIRED)
})

test('a getSession error is an expired sign-in', () => {
  // We cannot confirm a session, so re-authenticating is the safe advice.
  assert.equal(
    classifySession(null, { message: 'refresh token not found' }, NOW),
    SESSION_EXPIRED,
  )
  // An error WINS over a session object that came back alongside it.
  assert.equal(
    classifySession({ expires_at: NOW / SEC + 3600 }, { message: 'boom' }, NOW),
    SESSION_EXPIRED,
  )
})

test('a session whose expiry has passed is expired', () => {
  // The refresh did not succeed, which is exactly the case that produced the
  // bogus "RLS policies blocking access" screen.
  assert.equal(classifySession({ expires_at: NOW / SEC - 1 }, null, NOW), SESSION_EXPIRED)
  assert.equal(classifySession({ expires_at: NOW / SEC }, null, NOW), SESSION_EXPIRED)
})

test('a session with a future expiry is live, so the fault is configuration', () => {
  assert.equal(classifySession({ expires_at: NOW / SEC + 1 }, null, NOW), SESSION_VALID)
  assert.equal(classifySession({ expires_at: NOW / SEC + 3600 }, null, NOW), SESSION_VALID)
})

test('expires_at is read as SECONDS, not milliseconds', () => {
  // Read as ms, a perfectly good expiry an hour out lands in 1970 and every
  // signed-in user gets bounced to the login screen.
  const oneHourOut = NOW / SEC + 3600
  assert.equal(classifySession({ expires_at: oneHourOut }, null, NOW), SESSION_VALID)
  // Sanity: the same NUMBER treated as ms would be long past.
  assert.ok(oneHourOut < NOW)
})

test('an unrecognised session shape does not log a signed-in user out', () => {
  // No expires_at tells us nothing about expiry. Falling through to the
  // configuration branch is the lesser harm: a wrong "session expired" screen
  // on a live session is a dead end with no recovery.
  assert.equal(classifySession({ access_token: 'abc' }, null, NOW), SESSION_VALID)
  assert.equal(classifySession({ expires_at: 0 }, null, NOW), SESSION_VALID)
})
