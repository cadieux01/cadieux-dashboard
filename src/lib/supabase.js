import { createClient } from '@supabase/supabase-js'
import { getSessionSlot } from './sessionSlot'

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL || ''
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY || ''

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('⚠️ Missing Supabase environment variables. Please create a .env file with VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY')
}

// Multi-role login on one machine: each tab picks a slot from `?as=` and gets
// its own auth token slot. When the tab has no slot (plain `/dashboard/`) the
// storageKey is EXACTLY the supabase-js default (`sb-<ref>-auth-token`), so
// existing sessions are untouched by this change — nobody gets logged out on
// deploy. See src/lib/sessionSlot.js for the mechanism.
function deriveStorageKey() {
  const slot = getSessionSlot()
  // supabase-js derives the default from the project ref in the URL. We
  // reproduce that same shape so the unslotted case is byte-identical to
  // what the client would have written without any `storageKey` override.
  const ref = (() => {
    try { return new URL(supabaseUrl).hostname.split('.')[0] } catch { return 'placeholder' }
  })()
  const base = `sb-${ref}-auth-token`
  return slot ? `${base}-${slot}` : base
}

// Create client with fallback empty strings to prevent crashes
// db.schema routes all .from() calls to the logistics schema automatically
export const supabase = createClient(supabaseUrl || 'https://placeholder.supabase.co', supabaseAnonKey || 'placeholder-key', {
  db: { schema: 'logistics' },
  auth: {
    storageKey: deriveStorageKey(),
    // Keep the SDK's default browser behaviour explicitly so a future SDK
    // bump can't silently flip us onto a different storage backend.
    storage: typeof window !== 'undefined' ? window.localStorage : undefined,
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true,
  },
})

