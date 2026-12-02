import { supabase } from './supabase'
import { logAuditEvent } from './audit'
import {
  STOCK_VARIANT_KEYS,
  BREAD_VARIANT_KEYS,
  SHELF_LIFE_FALLBACK,
  stockVariantShort,
  formatShelfLife,
  toShelfDays,
} from './stockVariants'

// ============================================================================
// CENTRAL STOCK BATCHES (Stage 2) — admin data layer
// ----------------------------------------------------------------------------
// shelf_life_settings   admin-editable shelf life (days) per variant.
// central_stock_batches central production batches. created_at = clock start;
//                       expiry_at = created_at + shelf life (DB trigger).
// central_stock_batches_v  the same rows + live derived status / is_expired /
//                       seconds_left, FIFO-ordered (oldest first).
//
// All mutations go through SECURITY DEFINER admin-only RPCs:
//   create_central_batch(variant, quantity, created_at?)
//   edit_central_batch(batch_id, quantity?, created_at?)
//   update_shelf_life(variant, days numeric)   -- numeric: 2.5 days is legal
//
// This stage does NOT touch stock_pool / allotments — the two systems coexist
// until Stage 3 reconciles them.
//
// SIX VARIANTS, not two. central_stock_batches and shelf_life_settings both
// accept the full catalogue (see stockVariants.js for the verified constraint
// definitions); the assignment tables accept bread only. VARIANT_KEYS below
// stays the BREAD pair because that is what its existing importers mean by it.
// ============================================================================

// Kept as the bread pair for backward compatibility — existing importers use
// it for assignment-side lists. Central-stock surfaces import
// STOCK_VARIANT_KEYS directly.
const VARIANT_KEYS = BREAD_VARIANT_KEYS

function variantLabel(key) {
  return stockVariantShort(key)
}

// --- Shelf life ------------------------------------------------------------

// Shelf life in days per variant, for all six — e.g.
//   { multigrain: 2.5, plain: 5, 'burger-bun': 6, ... }
//
// Two things this function exists to get right:
//
//  1. shelf_life_days is NUMERIC, and PostgREST serialises numeric as a
//     STRING. The row arrives as { shelf_life_days: "2.50" }. Returned raw it
//     renders as "2.50", fails `=== 2.5`, and makes every `days * 24` depend
//     on implicit coercion. toShelfDays() is the single coercion point.
//
//  2. A variant with no row falls back to the value read from prod, NOT to 0.
//     Zero days would mark every batch of that product expired the instant it
//     was created, which looks like a data problem rather than a config gap.
export async function getShelfLife() {
  const { data, error } = await supabase
    .from('shelf_life_settings')
    .select('variant, shelf_life_days')
  if (error) throw error
  const out = { ...SHELF_LIFE_FALLBACK }
  for (const row of data || []) {
    if (out[row.variant] === undefined) continue
    out[row.variant] = toShelfDays(row.shelf_life_days, out[row.variant])
  }
  return out
}

// `days` may be fractional — update_shelf_life takes p_days numeric, and
// multigrain lives at 2.5 (60 hours). The audit description renders it the way
// the UI does, so the trail reads "60 hours" rather than "2.5 day(s)".
export async function updateShelfLife({ variant, days }) {
  const numericDays = toShelfDays(days)
  if (numericDays === null || numericDays <= 0) {
    throw new Error('Shelf life must be a positive number of days.')
  }
  const { data, error } = await supabase.rpc('update_shelf_life', {
    p_variant: variant,
    p_days: numericDays,
  })
  if (error) throw error
  await logAuditEvent({
    actionType: 'UPDATE',
    entityType: 'shelf_life',
    entityId: null,
    category: 'partner',
    description: `Set ${variantLabel(variant)} shelf life to ${formatShelfLife(numericDays)}`,
    newValues: { variant, shelf_life_days: numericDays },
  })
  return data
}

// --- Batches ---------------------------------------------------------------

// Active batches only — archived rows are hidden from the normal Stock list
// and from every lifecycle tab. Archived rows are surfaced via
// listArchivedBatches() and never fall through here.
export async function listBatches() {
  const { data, error } = await supabase
    .from('central_stock_batches_v')
    .select('*')
    .is('archived_at', null)
  if (error) throw error
  return (data || []).map((b) => ({ ...b, variant_label: variantLabel(b.variant) }))
}

// Archived rows only. Sorted newest-archived-first for the audit-style view.
// Enriches each row with `archived_by_name` from profiles (best-effort — a
// permission or lookup failure falls back to the raw id in the UI).
export async function listArchivedBatches() {
  const { data, error } = await supabase
    .from('central_stock_batches_v')
    .select('*')
    .not('archived_at', 'is', null)
    .order('archived_at', { ascending: false })
  if (error) throw error

  const ids = [...new Set((data || []).map((b) => b.archived_by).filter(Boolean))]
  let profileMap = {}
  if (ids.length > 0) {
    const { data: profs, error: pErr } = await supabase
      .from('profiles')
      .select('id, full_name')
      .in('id', ids)
    if (!pErr) {
      profileMap = Object.fromEntries((profs || []).map((p) => [p.id, p.full_name]))
    }
  }

  return (data || []).map((b) => ({
    ...b,
    variant_label: variantLabel(b.variant),
    archived_by_name: b.archived_by ? (profileMap[b.archived_by] || null) : null,
  }))
}

// Batches whose created_at falls in [fromISO, toISO] — used by Print. By
// default archived rows are EXCLUDED; pass includeArchived:true to include
// them (checkbox in the Print modal).
export async function listBatchesInRange({ fromISO, toISO, includeArchived = false }) {
  let q = supabase
    .from('central_stock_batches_v')
    .select('*')
    .order('created_at', { ascending: false })
  if (fromISO) q = q.gte('created_at', fromISO)
  if (toISO)   q = q.lte('created_at', toISO)
  if (!includeArchived) q = q.is('archived_at', null)
  const { data, error } = await q
  if (error) throw error
  return (data || []).map((b) => ({ ...b, variant_label: variantLabel(b.variant) }))
}

export async function createBatch({ variant, quantity, createdAt = null }) {
  const { data, error } = await supabase.rpc('create_central_batch', {
    p_variant: variant,
    p_quantity: quantity,
    p_created_at: createdAt,
  })
  if (error) throw error
  await logAuditEvent({
    actionType: 'CREATE',
    entityType: 'stock_batch',
    entityId: data?.id || null,
    category: 'partner',
    description: `Created batch of ${quantity} × ${variantLabel(variant)}`,
    newValues: { variant, quantity, created_at: data?.created_at },
  })
  return data
}

// quantity / createdAt may each be null to leave that field unchanged.
export async function editBatch({ batchId, quantity = null, createdAt = null }) {
  const { data, error } = await supabase.rpc('edit_central_batch', {
    p_batch_id: batchId,
    p_quantity: quantity,
    p_created_at: createdAt,
  })
  if (error) throw error
  await logAuditEvent({
    actionType: 'UPDATE',
    entityType: 'stock_batch',
    entityId: batchId,
    category: 'partner',
    description: `Edited batch #${data?.batch_number ?? ''}`,
    newValues: { quantity: data?.quantity, created_at: data?.created_at },
  })
  return data
}

// --- Batch freshness helpers (shared by the agent Units / Allotment tabs) ---

// Look up a few freshness fields for a set of batch ids straight from the base
// table (sales can read it via RLS). We compute the countdown client-side from
// expiry_at + a ticking `now`, so this is fetched rarely, not per-second.
// Returns { [batchId]: { id, batch_number, variant, created_at, expiry_at } }.
export async function getBatchFreshnessMap(batchIds) {
  const unique = [...new Set((batchIds || []).filter(Boolean))]
  if (unique.length === 0) return {}
  const { data, error } = await supabase
    .from('central_stock_batches')
    .select('id, batch_number, variant, created_at, expiry_at')
    .in('id', unique)
  if (error) {
    console.warn('Batch freshness lookup failed:', error.message)
    return {}
  }
  return Object.fromEntries((data || []).map((b) => [b.id, b]))
}

// Milliseconds left until a batch expires, given a ticking `nowMs`. null when
// the batch has no expiry (e.g. pre-batch / NULL batch_id).
export function batchMsLeft(expiryAt, nowMs) {
  if (!expiryAt) return null
  return new Date(expiryAt).getTime() - nowMs
}

// Live countdown to expiry, ticking down to the SECOND:
//   "2d 3h 14m 22s" / "3h 14m 22s" / "14m 22s" / "22s" / "Expired".
// null when there is no expiry (NULL batch_id). Consumers tick a `now` state
// every 1s so the seconds visibly decrement.
export function fmtBatchLeft(ms) {
  if (ms == null) return null
  if (ms <= 0) return 'Expired'
  const s = Math.floor(ms / 1000)
  const d = Math.floor(s / 86400)
  const h = Math.floor((s % 86400) / 3600)
  const m = Math.floor((s % 3600) / 60)
  const sec = s % 60
  if (d > 0) return `${d}d ${h}h ${m}m ${sec}s`
  if (h > 0) return `${h}h ${m}m ${sec}s`
  if (m > 0) return `${m}m ${sec}s`
  return `${sec}s`
}

// --- Archive (admin-only, mistakes-only) ------------------------------------
//
// Archive is a SOFT DELETE for a stock entry that was created by mistake. It is
// NEVER used to close out a batch that has produced real activity — those go
// through the natural lifecycle (dispatched → sold → expired) and stay in
// history for reconciliation. Guard rails:
//
//   (a) quantity_remaining MUST equal quantity — nothing consumed yet.
//   (b) NO rows may reference this batch_id in ANY of the five tables that
//       carry batch_id today (verified against information_schema):
//         logistics.allotments, logistics.partner_assignments,
//         logistics.agent_inventory_ledger, logistics.sales,
//         logistics.unsold_units
//
// The DB does the physical bookkeeping — an AFTER UPDATE trigger
// (sync_stock_pool_after_batch_change) drops the archived units out of
// logistics.stock_pool automatically, and sync_stock_pool_for_variant +
// central_available already exclude archived_at IS NOT NULL. So the client
// ONLY writes archived_at / archived_by / archive_reason.
//
// Audit trail is REQUIRED — the audit row is written BEFORE the archive with
// strict:true so a failed audit ABORTS the whole operation.

const REFERENCE_TABLES = [
  'allotments',
  'partner_assignments',
  'agent_inventory_ledger',
  'sales',
  'unsold_units',
]

// Check the 5 batch_id-bearing tables. Returns { blocked, tables: [{table,
// count}], totalCount }. Any non-zero count blocks archive.
export async function checkBatchReferences(batchId) {
  if (!batchId) return { blocked: false, tables: [], totalCount: 0 }
  const results = await Promise.all(
    REFERENCE_TABLES.map(async (table) => {
      const { count, error } = await supabase
        .from(table)
        .select('*', { count: 'exact', head: true })
        .eq('batch_id', batchId)
      // Any RLS or column error here is treated as "unknown — block to be
      // safe" rather than silently allowing archive.
      if (error) return { table, count: null, error: error.message }
      return { table, count: count || 0 }
    }),
  )
  const withRefs = results.filter((r) => r.error || (r.count && r.count > 0))
  const totalCount = results.reduce((s, r) => s + (r.count || 0), 0)
  return {
    blocked: withRefs.length > 0,
    tables: withRefs,
    allTables: results,
    totalCount,
  }
}

async function currentUserId() {
  const { data: { user } } = await supabase.auth.getUser()
  return user?.id || null
}

// Fetch the exact pre-archive row snapshot for the audit trail. Reads from
// the base table (not the view) so we capture the real, persisted state.
async function fetchBatchSnapshot(batchId) {
  const { data, error } = await supabase
    .from('central_stock_batches')
    .select('*')
    .eq('id', batchId)
    .single()
  if (error) throw error
  return data
}

// Archive a stock entry created by mistake. See gate comment above.
//   { batchId, reason? } → returns the archived row.
// Order of operations is deliberate:
//   1. snapshot (for audit old_values)
//   2. gate: quantity_remaining === quantity
//   3. gate: no references in any of the 5 tables
//   4. audit write (strict — throws on failure, aborts archive)
//   5. UPDATE archived_at / archived_by / archive_reason
// The stock_pool trigger fires on step 5 and drops the units automatically.
export async function archiveBatch({ batchId, reason = null }) {
  if (!batchId) throw new Error('archiveBatch: batchId is required')

  const snapshot = await fetchBatchSnapshot(batchId)
  if (snapshot.archived_at) {
    throw new Error('This stock entry is already archived.')
  }
  if ((snapshot.quantity_remaining ?? 0) !== (snapshot.quantity ?? 0)) {
    throw new Error('This stock entry has already been assigned or sold and cannot be archived.')
  }

  const refs = await checkBatchReferences(batchId)
  if (refs.blocked) {
    const details = refs.tables
      .map((t) => (t.count != null ? `${t.table}=${t.count}` : `${t.table}=error`))
      .join(', ')
    const err = new Error('This stock entry has already been assigned or sold and cannot be archived.')
    err.details = details
    err.refs = refs
    throw err
  }

  const uid = await currentUserId()
  const trimmedReason = reason && String(reason).trim() ? String(reason).trim() : null

  // Audit BEFORE archive. Strict — if this fails, we abort the archive.
  await logAuditEvent({
    actionType: 'UPDATE',
    entityType: 'stock_batch',
    entityId: batchId,
    category: 'partner',
    description:
      `Archived stock #${snapshot.batch_number} ` +
      `(${snapshot.quantity} × ${variantLabel(snapshot.variant)})` +
      (trimmedReason ? ` — ${trimmedReason}` : ''),
    oldValues: snapshot,
    newValues: {
      archived_at: 'now()',
      archived_by: uid,
      archive_reason: trimmedReason,
    },
    strict: true,
  })

  // Physical archive. The AFTER-UPDATE trigger drops the units from stock_pool.
  const { data, error } = await supabase
    .from('central_stock_batches')
    .update({
      archived_at: new Date().toISOString(),
      archived_by: uid,
      archive_reason: trimmedReason,
    })
    .eq('id', batchId)
    .is('archived_at', null) // second-writer guard
    .select()
    .single()
  if (error) throw error
  return data
}

// Reverse of archive. Same trigger fires — units return to stock_pool.
export async function unarchiveBatch({ batchId }) {
  if (!batchId) throw new Error('unarchiveBatch: batchId is required')

  const snapshot = await fetchBatchSnapshot(batchId)
  if (!snapshot.archived_at) {
    throw new Error('This stock entry is not archived.')
  }

  await logAuditEvent({
    actionType: 'UPDATE',
    entityType: 'stock_batch',
    entityId: batchId,
    category: 'partner',
    description:
      `Unarchived stock #${snapshot.batch_number} ` +
      `(${snapshot.quantity} × ${variantLabel(snapshot.variant)})`,
    oldValues: snapshot,
    newValues: { archived_at: null, archived_by: null, archive_reason: null },
    strict: true,
  })

  const { data, error } = await supabase
    .from('central_stock_batches')
    .update({ archived_at: null, archived_by: null, archive_reason: null })
    .eq('id', batchId)
    .not('archived_at', 'is', null)
    .select()
    .single()
  if (error) throw error
  return data
}

export { VARIANT_KEYS, STOCK_VARIANT_KEYS, REFERENCE_TABLES }
