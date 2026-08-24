import { supabase } from './supabase'
import { logAuditEvent } from './audit'
import { VARIANTS } from './demoData'

// ============================================================================
// PRICE SETTINGS — admin-editable unit price per edition (variant).
// ----------------------------------------------------------------------------
// Table: logistics.price_settings
//   variant     text  PK  ('multigrain' | 'plain')
//   edition     text      display alias for `variant`
//   unit_price  numeric   ₹ per unit (server-side fallback via get_unit_price)
//   updated_at  timestamptz
//   updated_by  uuid → auth.users(id)
//
// RLS: any authenticated user can SELECT; only admin can UPDATE.
// Server-side fallback (used by record_partner_sale / record_agent_sale_for_partner
// when p_unit_price is NULL) = logistics.get_unit_price(variant) → 159 / 120.
//
// Every seller-facing screen reads once at mount and threads the cached value
// into the RPC as p_unit_price so that DISPLAYED price === CHARGED price for
// the length of that mount. Mid-session admin edits do NOT retroactively
// change what an already-open sell form charges.
// ============================================================================

const VARIANT_KEYS = ['multigrain', 'plain']

function variantLabel(key) {
  return VARIANTS[key]?.short || key
}

// Fetches every row and profile-joins the admin who last touched each.
// Returns:
//   {
//     multigrain: { unit_price:159, updated_at, updated_by, updated_by_name },
//     plain:      { unit_price:120, updated_at, updated_by, updated_by_name },
//   }
// Missing rows fall back to the server-side defaults (159/120) so a fresh
// install without seed data still renders without crashing.
export async function getPriceSettings() {
  const { data, error } = await supabase
    .from('price_settings')
    .select('variant, edition, unit_price, updated_at, updated_by')
  if (error) throw error

  const rows = data || []
  const editorIds = [...new Set(rows.map((r) => r.updated_by).filter(Boolean))]
  let names = {}
  if (editorIds.length > 0) {
    const { data: profs } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', editorIds)
    names = Object.fromEntries((profs || []).map((p) => [p.id, p.full_name]))
  }

  const defaults = { multigrain: 159, plain: 120 }
  const out = {}
  for (const v of VARIANT_KEYS) {
    const row = rows.find((r) => r.variant === v)
    out[v] = row
      ? {
          unit_price: Number(row.unit_price),
          updated_at: row.updated_at,
          updated_by: row.updated_by,
          updated_by_name: row.updated_by ? names[row.updated_by] || null : null,
        }
      : { unit_price: defaults[v], updated_at: null, updated_by: null, updated_by_name: null }
  }
  return out
}

// Convenience: pass a settings object (from getPriceSettings) and get back a
// flat { multigrain: number, plain: number } for arithmetic — matches the
// shape the old hardcoded VARIANTS.<v>.price call-sites used.
export function priceMapOf(settings) {
  return {
    multigrain: settings?.multigrain?.unit_price ?? 159,
    plain: settings?.plain?.unit_price ?? 120,
  }
}

// Admin edits unit_price for a variant. RLS enforces admin-only; a non-admin
// caller receives a permission error (surfaced to the caller). Stamps
// updated_by = auth.uid() and updated_at = now(). Audit log carries old + new.
export async function updatePriceSetting({ variant, unitPrice, previousPrice }) {
  if (!VARIANT_KEYS.includes(variant)) {
    throw new Error(`Unknown variant: ${variant}`)
  }
  const nextPrice = Number(unitPrice)
  if (!Number.isFinite(nextPrice) || nextPrice <= 0) {
    throw new Error('Enter a price greater than 0.')
  }

  const { data: { user } } = await supabase.auth.getUser()
  const { data, error } = await supabase
    .from('price_settings')
    .update({
      unit_price: nextPrice,
      updated_at: new Date().toISOString(),
      updated_by: user?.id || null,
    })
    .eq('variant', variant)
    .select()
    .single()
  if (error) throw error

  await logAuditEvent({
    actionType: 'UPDATE',
    entityType: 'price_settings',
    entityId: variant,
    category: 'partner',
    description: `Set ${variantLabel(variant)} unit price to ₹${nextPrice} (was ₹${previousPrice ?? '—'})`,
    oldValues: { variant, unit_price: previousPrice ?? null },
    newValues: { variant, unit_price: nextPrice },
  })
  return data
}
