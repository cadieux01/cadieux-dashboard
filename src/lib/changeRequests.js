/**
 * Profile change-request workflow helpers.
 *
 * Partners and sales execs cannot edit their own name / phone / password
 * directly. They file a row in `logistics.profile_change_requests` with
 * status='pending'; an admin (any request) or a sales exec (partner
 * requests only) later approves or rejects it. RLS on the table enforces
 * who can read/update which rows — these helpers just shape the queries.
 *
 * SECURITY: password requests never store the plaintext the user typed.
 * `requested_value` for a password request is the literal placeholder
 * PASSWORD_PLACEHOLDER; the real new password is supplied by the approver
 * at approval time and applied via the manage-partner Edge Function.
 */

import { supabase } from './supabase'
import { logAuditEvent } from './audit'

export const PASSWORD_PLACEHOLDER = 'Password change requested'

export const REQUEST_TYPE_LABELS = {
  name: 'Name',
  phone: 'Phone Number',
  password: 'Password',
  email: 'Login Email',
}

/**
 * File a new change request (status defaults to 'pending' in the DB).
 *
 * @param {Object} params
 * @param {Object} params.profile          the requester's profile row
 * @param {'name'|'phone'|'password'} params.requestType
 * @param {string|null} params.currentValue
 * @param {string|null} params.requestedValue
 */
export async function submitChangeRequest({ profile, requestType, currentValue, requestedValue }) {
  const { data, error } = await supabase
    .from('profile_change_requests')
    .insert({
      requester_id: profile.id,
      requester_name: profile.full_name || '',
      requester_role: profile.role,
      request_type: requestType,
      current_value: currentValue ?? null,
      requested_value: requestedValue ?? null,
    })
    .select('*')
    .single()
  if (error) throw error
  return data
}

/**
 * True when `name` (case-insensitive, trimmed) is already used by another
 * profile. Backed by the SECURITY DEFINER `name_is_taken` RPC so the caller
 * never reads the profiles table directly. `excludeId` lets a user keep their
 * own current name. Fails CLOSED (treats the name as taken) on RPC error so a
 * transient failure never lets a duplicate slip through.
 *
 * @param {string} name
 * @param {string|null} [excludeId]  profile id to ignore (the user themself)
 */
export async function isNameTaken(name, excludeId = null) {
  const trimmed = (name || '').trim()
  if (!trimmed) return false
  const { data, error } = await supabase.rpc('name_is_taken', {
    p_name: trimmed,
    p_exclude: excludeId,
  })
  if (error) {
    console.error('[changeRequests] name_is_taken failed:', error)
    return true
  }
  return data === true
}

/** The requester's own history, newest first. Soft-deleted rows hidden. */
export async function fetchMyRequests(userId) {
  const { data, error } = await supabase
    .from('profile_change_requests')
    .select('*')
    .eq('requester_id', userId)
    .neq('status', 'deleted')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

/**
 * Every request the caller is allowed to see, newest first. RLS scopes
 * the result automatically: admins see all rows; sales execs see only
 * rows where requester_role = 'partner'. Soft-deleted rows (status='deleted',
 * set by an admin via deleteChangeRequest) are hidden from the queue.
 */
export async function fetchManagedRequests() {
  const { data, error } = await supabase
    .from('profile_change_requests')
    .select('*')
    .neq('status', 'deleted')
    .order('created_at', { ascending: false })
  if (error) throw error
  return data || []
}

/**
 * Soft-delete a profile change request → status 'deleted'. Admin-only from
 * the UI (ChangeRequests hides the button for sales). Never a hard DELETE —
 * the row stays queryable for audit purposes. Audit-before-delete: the full
 * pre-image is captured so we still know what was requested and by whom.
 *
 * @param {Object} params
 * @param {string} params.requestId
 * @param {string} params.actorId  admin doing the delete
 */
export async function deleteChangeRequest({ requestId, actorId }) {
  const { data: pre, error: preErr } = await supabase
    .from('profile_change_requests')
    .select('*')
    .eq('id', requestId)
    .single()
  if (preErr) throw preErr

  await logAuditEvent({
    actionType: 'DELETE',
    entityType: 'profile_change_request',
    entityId: pre.id,
    category: 'user',
    description: `Deleted ${pre.request_type} change request for ${pre.requester_name} (${pre.requester_role}, was ${pre.status})`,
    oldValues: pre,
    newValues: { status: 'deleted', deleted_by: actorId },
  })

  const { data, error } = await supabase
    .from('profile_change_requests')
    .update({ status: 'deleted' })
    .eq('id', requestId)
    .neq('status', 'deleted')
    .select()
    .single()
  if (error) {
    if (error.code === 'PGRST116') {
      throw new Error('Request was already deleted.')
    }
    throw error
  }
  return data
}

/**
 * Count of pending requests the caller can act on. RLS scopes it: admin
 * gets the global pending count; sales gets only pending partner requests.
 */
export async function fetchPendingCount() {
  const { count, error } = await supabase
    .from('profile_change_requests')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending')
  if (error) throw error
  return count || 0
}
