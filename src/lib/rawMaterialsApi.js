import { supabase } from './supabase'

// ============================================================================
// rawMaterialsApi.js — every database call for the Materials and Vendors
// screens. Split from rawMaterials.js so that file stays import-free and
// therefore assertable by `node --test`; see its header.
//
// `supabase` is pinned to the `logistics` schema and runs as `authenticated`,
// so these are direct .from() calls with no API layer in between. The DB is
// the enforcement point: refusals are thrown and shown verbatim.
// ============================================================================

// ── reads ───────────────────────────────────────────────────────────────────

// Every material, with quantity on hand, newest-first by code.
//
// The view carries neither `notes` nor the vendor's name, so both are merged
// from their own tables. A failure of either merge is NOT fatal: the material
// list is the answer this screen exists to give, and losing a notes column is
// not a reason to blank the page. The failure is logged and the field reads
// as empty. A failure of the VIEW read, by contrast, is thrown — see the
// comment on the empty state in Materials.jsx for why that distinction is the
// whole point.
export async function fetchMaterials() {
  const { data, error } = await supabase
    .from('raw_material_stock')
    .select('*')
    .order('code', { ascending: true })
  if (error) throw error
  const rows = data || []

  let notesById = {}
  const { data: base, error: baseErr } = await supabase
    .from('raw_materials')
    .select('id, notes')
  if (baseErr) console.warn('raw_materials notes lookup failed:', baseErr.message)
  else notesById = Object.fromEntries((base || []).map((r) => [r.id, r.notes]))

  let vendorsById = {}
  const { data: vends, error: vErr } = await supabase
    .from('vendors')
    .select('id, name, is_active')
  if (vErr) console.warn('vendor name lookup failed:', vErr.message)
  else vendorsById = Object.fromEntries((vends || []).map((v) => [v.id, v]))

  return rows.map((r) => ({
    ...r,
    notes: notesById[r.material_id] ?? null,
    vendor_name: r.vendor_id ? vendorsById[r.vendor_id]?.name ?? null : null,
  }))
}

// Inactive vendors are included deliberately. A material still shows the
// vendor it actually points at, rather than falling back to "No vendor" and
// quietly clearing the link on the next save.
export async function fetchVendors() {
  const { data, error } = await supabase
    .from('vendors')
    .select('*')
    .order('name', { ascending: true })
  if (error) throw error
  return data || []
}

// The last few movements for one material, newest first by when the operator
// says it happened. Read-only; there is no edit or delete path to offer.
export async function fetchRecentMovements(materialId, limit = 5) {
  const { data, error } = await supabase
    .from('stock_movements')
    .select('id, direction, reason, qty, entered_at, entered_by, note')
    .eq('material_id', materialId)
    .order('entered_at', { ascending: false })
    .limit(limit)
  if (error) throw error
  return data || []
}

// ── writes ──────────────────────────────────────────────────────────────────

export async function createMaterial(values) {
  const { data, error } = await supabase
    .from('raw_materials')
    .insert(values)
    .select('id')
  if (error) throw error
  return data?.[0] ?? null
}

// `updated_at` is set here because no trigger maintains it on these tables —
// the migration gives it a default for the insert only.
export async function updateMaterial(id, patch) {
  const { error } = await supabase
    .from('raw_materials')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
  if (error) throw error
}

// Soft delete. There is no delete path anywhere in these screens: the FK from
// stock_movements and production_batch_materials is ON DELETE RESTRICT, and
// the row is the only record of what a past batch was made from.
export async function setMaterialActive(id, isActive) {
  await updateMaterial(id, { is_active: isActive })
}

export async function createVendor(values) {
  const { data, error } = await supabase.from('vendors').insert(values).select('id')
  if (error) throw error
  return data?.[0] ?? null
}

export async function updateVendor(id, patch) {
  const { error } = await supabase
    .from('vendors')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', id)
  if (error) throw error
}

export async function setVendorActive(id, isActive) {
  await updateVendor(id, { is_active: isActive })
}

// INSERT ONLY. There is deliberately no updateMovement or deleteMovement in
// this module — prod refuses both with a trigger, so offering either would be
// offering an action that cannot succeed.
export async function recordMovement(values) {
  const { error } = await supabase.from('stock_movements').insert(values)
  if (error) throw error
}
