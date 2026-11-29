// ============================================================================
// WHY THIS FILE IS SEPARATE AND DEPENDENCY-FREE
// ----------------------------------------------------------------------------
// A null profile has two causes that need opposite remedies, and the dashboard
// got it wrong in the direction that wastes the most time: it reported every
// null profile as an RLS misconfiguration and told the reader to run SQL.
//
// Almost always the real cause is an expired sign-in. The access token is gone,
// the profile query goes out unauthenticated, auth.uid() is null, the
// "users read own profile" policy on logistics.profiles (USING auth.uid() = id)
// matches zero rows, and .single() returns PGRST116 — which at the client is
// indistinguishable from "this account has no row".
//
// The classification is pulled out here, with no imports, so it can be tested
// under plain `node --test`. Importing the Supabase client would drag in
// `import.meta.env`, which only Vite provides.
// ============================================================================

export const SESSION_CHECKING = 'checking'
export const SESSION_EXPIRED = 'expired'
export const SESSION_VALID = 'valid'

/**
 * Is this getSession() result a usable session?
 *
 * getSession() refreshes a stale access token when the refresh token is still
 * good, so a session carrying a future expiry is genuinely live. No session —
 * or one whose expiry has already passed, meaning the refresh did not
 * succeed — is a lapsed sign-in, not a policy fault.
 *
 * @param {object|null} session  data.session from supabase.auth.getSession()
 * @param {object|null} error    the accompanying error, if any
 * @param {number} [nowMs]       injectable clock, for tests
 */
export function classifySession(session, error, nowMs = Date.now()) {
  if (error || !session) return SESSION_EXPIRED

  // expires_at is SECONDS since the epoch, not milliseconds. Treating it as ms
  // would put every expiry in 1970 and log out every signed-in user.
  if (!session.expires_at) {
    // A session shape we do not recognise tells us nothing about expiry. Fall
    // through to the configuration branch rather than bouncing someone who is
    // very likely signed in.
    return SESSION_VALID
  }

  return session.expires_at * 1000 <= nowMs ? SESSION_EXPIRED : SESSION_VALID
}
