-- PHASE 1 migration — widen status CHECK constraints on partner_requests + profile_change_requests
--
-- STATUS: ALREADY APPLIED TO PRODUCTION on 2026-08-20. Kept in-repo as a record
-- of the schema change; do NOT re-run against prod (safe if you do — it drops+
-- re-adds the same constraints — but there is no reason to).
--
-- Context: partnerWorkflow.rejectRequest writes status='rejected', but the live
-- CHECK constraint on logistics.partner_requests.status only allows
-- ('pending','accepted'). Every reject silently 500s in the UI. The Delete
-- button (Task B) writes status='deleted', which is also disallowed today.
-- profile_change_requests currently allows ('pending','approved','rejected') —
-- add 'deleted' there too so Task B can soft-delete profile change requests.
--
-- This file is safe to re-run (drops+re-adds). It does NOT touch existing rows.
-- Run in the Supabase SQL editor before deploying the app changes.

BEGIN;

-- partner_requests: add 'rejected' + 'deleted'
ALTER TABLE logistics.partner_requests
  DROP CONSTRAINT IF EXISTS partner_requests_status_check;

ALTER TABLE logistics.partner_requests
  ADD CONSTRAINT partner_requests_status_check
  CHECK (status = ANY (ARRAY['pending','accepted','rejected','deleted']));

-- profile_change_requests: add 'deleted'
ALTER TABLE logistics.profile_change_requests
  DROP CONSTRAINT IF EXISTS profile_change_requests_status_check;

ALTER TABLE logistics.profile_change_requests
  ADD CONSTRAINT profile_change_requests_status_check
  CHECK (status = ANY (ARRAY['pending','approved','rejected','deleted']));

COMMIT;
