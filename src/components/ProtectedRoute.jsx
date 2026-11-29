import React from 'react'
import { Navigate, useLocation } from 'react-router-dom'
import { isDemoMode } from '../lib/demoData'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import {
  classifySession,
  SESSION_CHECKING,
  SESSION_EXPIRED,
} from '../lib/sessionDiagnosis'

// ============================================================================
// WHY A SESSION PROBE LIVES HERE
// ----------------------------------------------------------------------------
// A null profile has two completely different causes and they need two
// completely different remedies:
//
//   1. NO VALID SESSION (the common one). The access token has expired and
//      could not be refreshed, so the profile query goes out unauthenticated.
//      auth.uid() is null, logistics.profiles' "users read own profile" policy
//      (USING auth.uid() = id) matches zero rows, and .single() comes back
//      PGRST116 — indistinguishable, at the client, from "no row exists".
//      The fix is to sign in again. Nothing is misconfigured.
//
//   2. A SESSION EXISTS AND THE ROW STILL ISN'T THERE. Only then is this a
//      configuration problem, and it is about logistics.profiles — the schema
//      the shared client pins. There is no public.profiles in this database.
//
// This screen used to report every null profile as case 2, and told the reader
// to run a FIX_PROFILE_RLS.sql that does not exist in this repository and to
// UPDATE public.profiles, which is not a table. Both are gone.
// ============================================================================

/**
 * Is there a usable session RIGHT NOW?
 *
 * The decision itself lives in lib/sessionDiagnosis.js, where it is unit
 * tested. This hook only does the asking. It probes while `active`, so the
 * normal render path costs nothing.
 */
function useSessionProbe(active) {
  const [state, setState] = React.useState(SESSION_CHECKING)

  React.useEffect(() => {
    if (!active) {
      setState(SESSION_CHECKING)
      return
    }
    let alive = true
    const probe = async () => {
      try {
        const { data, error } = await supabase.auth.getSession()
        if (!alive) return
        setState(classifySession(data?.session ?? null, error))
      } catch {
        // A thrown probe tells us nothing about the policy, only that we
        // cannot confirm a session. Re-authenticating is the safe advice.
        if (alive) setState(SESSION_EXPIRED)
      }
    }
    probe()
    return () => {
      alive = false
    }
  }, [active])

  return state
}

export default function ProtectedRoute({ children, requiredRole = null, allowedRoles = null }) {
  const { user, profile, role, loading } = useAuth()
  const location = useLocation()

  // EVERY hook runs before the first early return, so the hook order is the
  // same on every render. It used to sit below the `supabaseConfigured` bail-out,
  // which is a rules-of-hooks violation: the moment that condition changes
  // between renders, React reads the wrong slot.

  // Wait for auth to finish loading
  // Also wait a bit if we just finished restoring a session (to allow profile to load)
  const [isRestoringSession, setIsRestoringSession] = React.useState(
    typeof window !== 'undefined' && window.__isRestoringSession
  )

  React.useEffect(() => {
    if (typeof window === 'undefined') return

    // Check periodically if restoration is in progress
    const interval = setInterval(() => {
      const currentlyRestoring = window.__isRestoringSession
      if (currentlyRestoring !== isRestoringSession) {
        setIsRestoringSession(currentlyRestoring)
      }
    }, 50)

    return () => clearInterval(interval)
  }, [isRestoringSession])

  // Probe only when we are actually about to explain a null profile.
  const profileMissing = Boolean(user) && !loading && profile === null
  const sessionState = useSessionProbe(profileMissing)

  // Check if Supabase is configured
  const supabaseConfigured = import.meta.env.VITE_SUPABASE_URL &&
    !import.meta.env.VITE_SUPABASE_URL.includes('placeholder')

  // Demo mode (src/lib/demoData.js) runs entirely on fixtures and never calls
  // supabase.auth, so an unconfigured Supabase is the EXPECTED state for it,
  // not a fault. Without this clause the redirect below fired on every demo
  // navigation while Login.jsx sent the demo role straight back here, and the
  // two bounced off each other until React gave up with "Maximum update depth
  // exceeded" — which is why demo mode appeared not to work at all.
  //
  // This cannot widen access anywhere real: the clause is reachable ONLY when
  // Supabase is unconfigured, and in that state lib/supabase.js has built the
  // client against https://placeholder.supabase.co with 'placeholder-key', so
  // there is no endpoint to reach. When Supabase IS configured this branch was
  // already dead and stays dead.
  if (!supabaseConfigured && !isDemoMode()) {
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  // If loading or restoring session, show loading spinner
  // Also show loading if user exists but profile doesn't match (might be transitioning)
  const profileMismatch = user && profile && profile.id !== user.id
  if (loading || isRestoringSession || profileMismatch) {
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="flex flex-col items-center gap-4">
          <div className="w-12 h-12 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
          <p className="text-slate-400 text-sm">Loading...</p>
        </div>
      </div>
    )
  }

  // If no user, redirect to login
  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />
  }

  // Profile is null after loading finished. Which of the two causes is it?
  if (profileMissing) {
    // Still asking. Keep the spinner rather than flashing the wrong message.
    if (sessionState === SESSION_CHECKING) {
      return (
        <div className="min-h-screen bg-slate-950 flex items-center justify-center">
          <div className="flex flex-col items-center gap-4">
            <div className="w-12 h-12 border-4 border-indigo-500 border-t-transparent rounded-full animate-spin"></div>
            <p className="text-slate-400 text-sm">Checking your session...</p>
          </div>
        </div>
      )
    }

    // ---- Case 1: the sign-in lapsed. Say so, and say nothing about RLS. ----
    if (sessionState === SESSION_EXPIRED) {
      return (
        <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
          <div className="bg-slate-900 border border-amber-500/30 rounded-xl p-8 max-w-md text-center">
            <div className="w-16 h-16 bg-amber-500/20 rounded-full flex items-center justify-center mx-auto mb-4">
              <svg className="w-8 h-8 text-amber-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4l3 3m6-3a9 9 0 11-18 0 9 9 0 0118 0z" />
              </svg>
            </div>
            <h2 className="text-xl font-semibold text-slate-100 mb-2">Session expired</h2>
            <p className="text-slate-400 mb-6">
              Your sign-in has expired, so the dashboard could not load your profile.
              Sign in again to carry on — nothing is wrong with your account.
            </p>
            <button
              onClick={() => { window.location.href = '/login' }}
              className="px-6 py-2 bg-indigo-600 hover:bg-indigo-500 text-white font-medium rounded-lg transition-colors"
            >
              Sign in
            </button>
          </div>
        </div>
      )
    }

    // ---- Case 2: signed in, and the row still did not come back. ----
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center p-4">
        <div className="bg-slate-900 border border-amber-500/30 rounded-xl p-8 max-w-lg text-center">
          <div className="w-16 h-16 bg-amber-500/20 rounded-full flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-amber-200" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-slate-100 mb-2">No profile for this account</h2>
          <p className="text-slate-400 mb-4">
            You are signed in, but the dashboard got no profile row back for this
            account. That is a configuration problem rather than something you can
            fix from here — ask an admin to check it.
          </p>
          <div className="text-left bg-slate-800/50 rounded-lg p-4 mb-6">
            <p className="text-sm text-slate-300 font-medium mb-2">Details for whoever looks into it</p>
            <ul className="text-sm text-slate-400 space-y-1">
              <li>
                Table: <span className="font-mono text-amber-200">logistics.profiles</span>
              </li>
              <li>
                Account: <span className="font-mono text-amber-200">{user?.email || 'unknown email'}</span>
              </li>
              <li>
                User id: <span className="font-mono text-amber-200">{user?.id || 'unknown'}</span>
              </li>
            </ul>
            <p className="text-sm text-slate-400 mt-3">
              The row is read by the signed-in user themselves, so it must exist with
              this id and be active.
            </p>
          </div>
          <button
            onClick={() => { window.location.href = '/login' }}
            className="px-6 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
          >
            Back to Login
          </button>
        </div>
      </div>
    )
  }

  // Check role-based access
  if (profile !== null) {
    let hasAccess = true

    if (requiredRole) {
      hasAccess = role === requiredRole
    } else if (allowedRoles && Array.isArray(allowedRoles)) {
      hasAccess = allowedRoles.includes(role)
    }

    if (!hasAccess) {
      const requiredText = allowedRoles 
        ? `Required roles: ${allowedRoles.join(' or ')}`
        : `Required role: ${requiredRole}`
      
    return (
      <div className="min-h-screen bg-slate-950 flex items-center justify-center">
        <div className="bg-slate-900 border border-rose-500/30 rounded-xl p-8 max-w-md text-center">
          <div className="w-16 h-16 bg-rose-500/20 rounded-full flex items-center justify-center mx-auto mb-4">
            <svg className="w-8 h-8 text-rose-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
          </div>
          <h2 className="text-xl font-semibold text-slate-100 mb-2">Access Denied</h2>
            <p className="text-slate-400 mb-6">
              You don't have the required privileges to access this page. {requiredText}
            </p>
          <button
            onClick={() => window.location.href = '/login'}
            className="px-6 py-2 bg-slate-800 hover:bg-slate-700 text-slate-100 rounded-lg transition-colors"
          >
            Back to Login
          </button>
        </div>
      </div>
    )
  }
  }

  // Allow access if user is authenticated and profile is loaded
  // RLS policies on the backend will enforce actual data access
  return children
}

