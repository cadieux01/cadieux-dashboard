import { useState, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { supabase } from '../lib/supabase'
import { isValidPhone, normalizePhone, buildLoginEmail } from '../lib/phone'
import { matchDemoAccount, setDemoSession } from '../lib/demoData'
import { startAdminReset, verifyAdminReset } from '../lib/adminReset'

// One message for every login failure so we never reveal whether a given
// name/phone exists or which field was wrong.
const GENERIC_LOGIN_ERROR = 'Invalid name/phone or password.'

export default function Login() {
  const [identifier, setIdentifier] = useState('')
  const [password, setPassword] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  // "Forgot password?" (super-admin SMS-OTP recovery). Kept in this file so
  // the whole auth entry point stays in one place. The server restricts who
  // actually receives a code to active super-admins only.
  const [mode, setMode] = useState('login') // 'login' | 'reset'
  const [resetStep, setResetStep] = useState('phone') // 'phone' | 'code' | 'done'
  const [resetPhone, setResetPhone] = useState('')
  const [resetCode, setResetCode] = useState('')
  const [resetPassword, setResetPassword] = useState('')
  const [resetMsg, setResetMsg] = useState('')
  const [resetError, setResetError] = useState('')
  const [resetLoading, setResetLoading] = useState(false)

  const { signIn, user, profile } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()

  const from = location.state?.from?.pathname || '/overview'

  // If already authenticated, skip the login form entirely.
  useEffect(() => {
    if (!user) return
    const role = profile?.role
    if (role === 'admin') navigate('/admin/overview', { replace: true })
    else if (role === 'sales') navigate('/admin/sales', { replace: true })
    else if (role === 'partner') navigate('/partner/dashboard', { replace: true })
    else if (role) navigate(from, { replace: true })
  }, [user, profile, navigate, from])

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)

    // Demo accounts (demo-admin / demo-sales / demo-partner, password demo123)
    // never authenticate against Supabase. We set local demo flags and do a
    // full reload so AuthContext re-initialises from localStorage.
    const demoAccount = matchDemoAccount(identifier, password)
    if (demoAccount) {
      setDemoSession(demoAccount)
      const target =
        demoAccount.role === 'partner'
          ? '/dashboard/partner/dashboard'
          : '/dashboard/admin/overview'
      window.location.href = target
      return
    }

    try {
      // Sales execs and partners log in with a phone number; admin (and any
      // legacy email account) log in with an email. If the input contains an
      // "@" we treat it as an email. Otherwise, if it's a valid 10-digit
      // mobile, we synthesise the `<phone>@cadieux.<role>` email the Edge
      // Function uses at create time — trying sales first, then partner.
      const trimmed = identifier.trim()
      let candidateEmails = []

      if (trimmed.includes('@')) {
        candidateEmails = [trimmed.toLowerCase()]
      } else if (isValidPhone(trimmed)) {
        const phone = normalizePhone(trimmed)
        candidateEmails = [buildLoginEmail(phone, 'sales'), buildLoginEmail(phone, 'partner')]
      } else if (trimmed.length >= 2) {
        // Name lookup. Unauthenticated users can't read profiles directly (RLS
        // blocks the anon role), so we call a SECURITY DEFINER RPC that resolves
        // the name to a phone + role without exposing the rest of the row.
        const { data: matches, error: lookupErr } = await supabase.rpc(
          'lookup_phone_by_name',
          { search_name: trimmed },
        )
        console.log('[login] name lookup', { search_name: trimmed, matches, lookupErr })
        // Generic failures only: never reveal whether a given name exists.
        // A lookup error, no match, an ambiguous match, or a name with no
        // phone on file all collapse to the same "invalid credentials" reply.
        if (lookupErr || !matches || matches.length !== 1) {
          setError(GENERIC_LOGIN_ERROR)
          setLoading(false)
          return
        }
        const match = matches[0]
        const phone = normalizePhone(match.phone || '')
        if (!isValidPhone(phone)) {
          setError(GENERIC_LOGIN_ERROR)
          setLoading(false)
          return
        }
        const role = match.role === 'sales' ? 'sales' : 'partner'
        candidateEmails = [buildLoginEmail(phone, role)]
      } else {
        setError('Enter your name, a 10-digit phone number, or an email.')
        setLoading(false)
        return
      }

      // Try each candidate email until one authenticates.
      let data = null
      let error = null
      for (const email of candidateEmails) {
        const res = await signIn(email, password)
        if (!res.error && res.data?.user) {
          data = res.data
          error = null
          break
        }
        error = res.error
      }

      if (error || !data) {
        // Wrong password (or wrong phone/name that still produced a candidate
        // email) — keep it generic so we never disclose which part was wrong.
        setError(GENERIC_LOGIN_ERROR)
        setLoading(false)
        return
      }

      // After successful login, check if profile exists
      const userId = data?.user?.id

      if (userId) {
        // Fetch profile to determine role — no delay needed; signIn() awaits
        // Supabase storing the session before returning, so the profile read
        // is safe to issue immediately.
        const { data: profileData, error: profileError } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', userId)
          .single()

        if (profileError) {
          console.error('Profile fetch error:', profileError)
          // If profile doesn't exist or RLS blocks access, show error
          if (profileError.code === 'PGRST116') {
            setError('Profile not found. Please contact administrator to create your profile.')
          } else if (profileError.message.includes('permission') || profileError.message.includes('policy')) {
            setError('Access denied. RLS policies may be blocking profile access.')
          } else {
            setError(`Failed to load profile: ${profileError.message}`)
          }
          setLoading(false)
          return
        }

        if (profileData?.role === 'admin') {
          navigate('/admin/overview', { replace: true })
        } else if (profileData?.role === 'sales') {
          navigate('/admin/sales', { replace: true })
        } else if (profileData?.role === 'partner') {
          navigate('/partner/dashboard', { replace: true })
        } else {
          setError('Invalid user role. Please contact administrator.')
          setLoading(false)
        }
      }
    } catch (err) {
      setError('An unexpected error occurred')
    } finally {
      setLoading(false)
    }
  }

  const backToLogin = () => {
    setMode('login')
    setResetStep('phone')
    setResetCode('')
    setResetPassword('')
    setResetMsg('')
    setResetError('')
  }

  const handleResetStart = async (e) => {
    e.preventDefault()
    setResetError('')
    setResetMsg('')
    if (!isValidPhone(resetPhone)) {
      setResetError('Enter a valid 10-digit phone number.')
      return
    }
    setResetLoading(true)
    try {
      const res = await startAdminReset(normalizePhone(resetPhone))
      // Response is intentionally generic — it never reveals whether the
      // number belongs to an admin. We advance to the code step regardless.
      setResetMsg(res?.message || "If this number is registered, you'll receive a code.")
      setResetStep('code')
    } catch (err) {
      setResetError(err?.message || 'Something went wrong. Please try again.')
    } finally {
      setResetLoading(false)
    }
  }

  const handleResetVerify = async (e) => {
    e.preventDefault()
    setResetError('')
    setResetMsg('')
    if (!/^\d{6}$/.test(resetCode.trim())) {
      setResetError('Enter the 6-digit code.')
      return
    }
    if (
      resetPassword.length < 10 ||
      !/[A-Za-z]/.test(resetPassword) ||
      !/\d/.test(resetPassword)
    ) {
      setResetError('Password must be at least 10 characters and include a letter and a number.')
      return
    }
    setResetLoading(true)
    try {
      await verifyAdminReset(normalizePhone(resetPhone), resetCode.trim(), resetPassword)
      setResetStep('done')
    } catch (err) {
      setResetError(err?.message || 'Invalid or expired code.')
    } finally {
      setResetLoading(false)
    }
  }

  // Check if Supabase is configured
  const supabaseConfigured = import.meta.env.VITE_SUPABASE_URL &&
    !import.meta.env.VITE_SUPABASE_URL.includes('placeholder')

  return (
    <div className="min-h-screen bg-[#024628] flex items-center justify-center p-4">
      {/* Background Pattern */}
      <div className="absolute inset-0 overflow-hidden">
        <div className="absolute -top-1/2 -right-1/2 w-full h-full bg-gradient-to-bl from-[#FBF3D4]/10 via-transparent to-transparent rounded-full blur-3xl"></div>
        <div className="absolute -bottom-1/2 -left-1/2 w-full h-full bg-gradient-to-tr from-[#035c36]/40 via-transparent to-transparent rounded-full blur-3xl"></div>
      </div>

      <div className="relative w-full max-w-md">
        {/* Logo */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-16 h-16 bg-[#FBF3D4] rounded-2xl shadow-lg shadow-black/20 mb-4 ring-1 ring-[#FBF3D4]/30">
            <span className="text-2xl font-extrabold text-[#024628]">C</span>
          </div>
          <h1 className="text-3xl font-extrabold text-[#FBF3D4] tracking-[0.18em]">CADIEUX</h1>
          <p className="text-[rgba(251,243,212,0.7)] mt-2">Core Element — Operations</p>
          <p className="text-[rgba(251,243,212,0.7)] mt-1 text-sm">Sign in with your phone number and password.</p>
          <p className="text-[rgba(251,243,212,0.7)] text-sm">Which screens you see depends on your role.</p>
        </div>

        {/* Login Card */}
        <div className="bg-white border border-[#E8E0D4] rounded-2xl p-8 shadow-xl">
          <div className="mb-6">
            <h2 className="text-xl font-semibold text-[#1A2B1F]">
              {mode === 'reset' ? 'Reset password' : 'Sign in'}
            </h2>
          </div>

          {!supabaseConfigured && (
            <div className="mb-6 p-4 bg-amber-500/10 border border-amber-500/30 rounded-lg">
              <div className="flex items-center gap-3">
                <svg className="w-5 h-5 text-amber-700 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
                </svg>
                <div>
                  <p className="text-amber-700 text-sm font-medium">Supabase missing</p>
                  <p className="text-amber-700 text-sm mt-1">Add `.env` keys.</p>
                </div>
              </div>
            </div>
          )}

          {mode === 'login' && error && (
            <div className="mb-6 p-4 bg-rose-500/10 border border-rose-500/30 rounded-lg">
              <div className="flex items-center gap-3">
                <svg className="w-5 h-5 text-rose-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 8v4m0 4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
                <p className="text-rose-600 text-sm">{error}</p>
              </div>
            </div>
          )}

          {mode === 'login' && (
          <>
          <form onSubmit={handleSubmit} className="space-y-5">
            <div>
              <label htmlFor="identifier" className="block text-sm font-medium text-slate-300 mb-2">
                Name or Phone Number
              </label>
              <input
                id="identifier"
                type="text"
                autoComplete="username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
                className="w-full px-4 py-3 bg-white border border-[#D1C9BC] rounded-lg text-[#1A2B1F] placeholder-[#8A9890] focus:outline-none focus:ring-2 focus:ring-[#024628] focus:border-transparent transition-all"
                placeholder="Enter name or number"
              />
            </div>

            <div>
              <label htmlFor="password" className="block text-sm font-medium text-slate-300 mb-2">
                Password
              </label>
              <div className="relative">
                <input
                  id="password"
                  type={showPassword ? 'text' : 'password'}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  required
                  className="w-full px-4 py-3 pr-12 bg-white border border-[#D1C9BC] rounded-lg text-[#1A2B1F] placeholder-[#8A9890] focus:outline-none focus:ring-2 focus:ring-[#024628] focus:border-transparent transition-all"
                  placeholder="••••••••"
                />
                <button
                  type="button"
                  onClick={() => setShowPassword((s) => !s)}
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                  className={`absolute right-3 top-1/2 -translate-y-1/2 transition-colors ${
                    showPassword ? 'text-[#024628]' : 'text-[#8A9890] hover:text-slate-400'
                  }`}
                >
                  {showPassword ? (
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
                    </svg>
                  ) : (
                    <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
                    </svg>
                  )}
                </button>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading}
              className="w-full py-3 px-4 bg-[#024628] hover:bg-[#035c36] text-[#FBF3D4] font-semibold rounded-lg shadow-lg shadow-[#024628]/30 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
            >
              {loading ? (
                <>
                  <div className="w-5 h-5 border-2 border-[#FBF3D4] border-t-transparent rounded-full animate-spin"></div>
                  Signing in...
                </>
              ) : (
                'Sign in'
              )}
            </button>
          </form>

          <div className="mt-4 text-center">
            <button
              type="button"
              onClick={() => { setMode('reset'); setError('') }}
              className="text-sm text-[#024628] hover:text-[#035c36] underline underline-offset-2"
            >
              Forgot password?
            </button>
          </div>

          <div className="mt-6 pt-6 border-t border-slate-800">
            <p className="text-sm text-slate-400 text-center">
              Authorized personnel only
            </p>
          </div>
          </>
          )}

          {mode === 'reset' && (
            <div className="space-y-5">
              {resetError && (
                <div className="p-4 bg-rose-500/10 border border-rose-500/30 rounded-lg">
                  <p className="text-rose-600 text-sm">{resetError}</p>
                </div>
              )}
              {resetMsg && resetStep !== 'done' && (
                <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg">
                  <p className="text-emerald-700 text-sm">{resetMsg}</p>
                </div>
              )}

              {resetStep === 'phone' && (
                <form onSubmit={handleResetStart} className="space-y-5">
                  <p className="text-sm text-slate-400">
                    Enter your registered admin phone number. If it matches an
                    account, we'll text you a 6-digit code.
                  </p>
                  <div>
                    <label htmlFor="resetPhone" className="block text-sm font-medium text-[#1A2B1F] mb-2">
                      Phone number
                    </label>
                    <input
                      id="resetPhone"
                      type="tel"
                      inputMode="numeric"
                      autoComplete="tel"
                      value={resetPhone}
                      onChange={(e) => setResetPhone(e.target.value)}
                      required
                      className="w-full px-4 py-3 bg-white border border-[#D1C9BC] rounded-lg text-[#1A2B1F] placeholder-[#8A9890] focus:outline-none focus:ring-2 focus:ring-[#024628] focus:border-transparent transition-all"
                      placeholder="10-digit mobile number"
                    />
                  </div>
                  <button
                    type="submit"
                    disabled={resetLoading}
                    className="w-full py-3 px-4 bg-[#024628] hover:bg-[#035c36] text-[#FBF3D4] font-semibold rounded-lg shadow-lg shadow-[#024628]/30 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {resetLoading ? (
                      <>
                        <div className="w-5 h-5 border-2 border-[#FBF3D4] border-t-transparent rounded-full animate-spin"></div>
                        Sending...
                      </>
                    ) : (
                      'Send code'
                    )}
                  </button>
                </form>
              )}

              {resetStep === 'code' && (
                <form onSubmit={handleResetVerify} className="space-y-5">
                  <div>
                    <label htmlFor="resetCode" className="block text-sm font-medium text-[#1A2B1F] mb-2">
                      6-digit code
                    </label>
                    <input
                      id="resetCode"
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={6}
                      value={resetCode}
                      onChange={(e) => setResetCode(e.target.value.replace(/\D/g, ''))}
                      required
                      className="w-full px-4 py-3 bg-white border border-[#D1C9BC] rounded-lg text-[#1A2B1F] tracking-[0.3em] text-center focus:outline-none focus:ring-2 focus:ring-[#024628] focus:border-transparent transition-all"
                      placeholder="••••••"
                    />
                  </div>
                  <div>
                    <label htmlFor="resetPassword" className="block text-sm font-medium text-[#1A2B1F] mb-2">
                      New password
                    </label>
                    <input
                      id="resetPassword"
                      type="password"
                      autoComplete="new-password"
                      value={resetPassword}
                      onChange={(e) => setResetPassword(e.target.value)}
                      required
                      className="w-full px-4 py-3 bg-white border border-[#D1C9BC] rounded-lg text-[#1A2B1F] placeholder-[#8A9890] focus:outline-none focus:ring-2 focus:ring-[#024628] focus:border-transparent transition-all"
                      placeholder="At least 10 characters"
                    />
                    <p className="mt-1 text-sm text-[#8A9890]">
                      Minimum 10 characters, with a letter and a number.
                    </p>
                  </div>
                  <button
                    type="submit"
                    disabled={resetLoading}
                    className="w-full py-3 px-4 bg-[#024628] hover:bg-[#035c36] text-[#FBF3D4] font-semibold rounded-lg shadow-lg shadow-[#024628]/30 transition-all duration-200 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                  >
                    {resetLoading ? (
                      <>
                        <div className="w-5 h-5 border-2 border-[#FBF3D4] border-t-transparent rounded-full animate-spin"></div>
                        Updating...
                      </>
                    ) : (
                      'Set new password'
                    )}
                  </button>
                </form>
              )}

              {resetStep === 'done' && (
                <div className="p-4 bg-emerald-500/10 border border-emerald-500/30 rounded-lg">
                  <p className="text-emerald-700 text-sm">
                    Password updated. You can now sign in with your new password.
                  </p>
                </div>
              )}

              <div className="text-center">
                <button
                  type="button"
                  onClick={backToLogin}
                  className="text-sm text-[#024628] hover:text-[#035c36] underline underline-offset-2"
                >
                  Back to sign in
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <p className="text-center text-[rgba(251,243,212,0.7)] text-sm mt-8">
          © {new Date().getFullYear()} Core Element
        </p>
      </div>
    </div>
  )
}
