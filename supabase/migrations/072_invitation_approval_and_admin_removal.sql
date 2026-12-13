-- ============================================================
-- 072_invitation_approval_and_admin_removal.sql
--
-- 1. Owner approval for invited users.
--    Redeeming an invitation no longer moves the person into the
--    workspace. It creates a pending join request, and the person stays
--    on their own empty account (profiles.access_status = 'pending')
--    until the owner approves it. The app blocks pending accounts from
--    the dashboard. Approval moves the profile into the workspace;
--    rejection returns it to the person's own empty account.
--
-- 2. Only the owner can remove an admin.
--    remove_account_member now refuses to remove an admin unless the
--    caller is the owner. Admins can still remove agents and viewers.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

-- ------------------------------------------------------------
-- profiles.access_status
-- ------------------------------------------------------------
ALTER TABLE profiles
  ADD COLUMN IF NOT EXISTS access_status TEXT NOT NULL DEFAULT 'active';

ALTER TABLE profiles DROP CONSTRAINT IF EXISTS profiles_access_status_check;
ALTER TABLE profiles
  ADD CONSTRAINT profiles_access_status_check
  CHECK (access_status IN ('active', 'pending'));

-- A user must not be able to approve themselves. Extend the 034 guard so
-- access_status is also locked against direct authenticated writes.
CREATE OR REPLACE FUNCTION public.enforce_profile_privilege_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF current_user <> 'authenticated' THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'INSERT' THEN
    RAISE EXCEPTION
      'profiles are created by the signup trigger; they cannot be inserted directly'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  IF NEW.account_role IS DISTINCT FROM OLD.account_role
     OR NEW.account_id IS DISTINCT FROM OLD.account_id
     OR NEW.access_status IS DISTINCT FROM OLD.access_status
  THEN
    RAISE EXCEPTION
      'account_role, account_id and access_status cannot be changed directly; use the account member/invitation RPCs'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION public.enforce_profile_privilege_columns() OWNER TO postgres;

-- ------------------------------------------------------------
-- account_join_requests
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS account_join_requests (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id    UUID NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  user_id       UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  invitation_id UUID REFERENCES account_invitations(id) ON DELETE SET NULL,
  role          account_role_enum NOT NULL CHECK (role <> 'owner'),
  -- Copied from the applicant's profile at request time, because RLS
  -- hides the applicant's own profile from the owner.
  applicant_name  TEXT,
  applicant_email TEXT,
  status        TEXT NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'approved', 'rejected')),
  requested_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  decided_at    TIMESTAMPTZ,
  decided_by    UUID REFERENCES auth.users(id) ON DELETE SET NULL
);

-- One open request per person, and per-account lookups of open requests.
CREATE UNIQUE INDEX IF NOT EXISTS uq_account_join_requests_pending_user
  ON account_join_requests(user_id) WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS idx_account_join_requests_account_pending
  ON account_join_requests(account_id) WHERE status = 'pending';

ALTER TABLE account_join_requests ENABLE ROW LEVEL SECURITY;

-- Only the owner reads the queue. Writes go through the RPCs below.
DROP POLICY IF EXISTS account_join_requests_select ON account_join_requests;
CREATE POLICY account_join_requests_select ON account_join_requests
  FOR SELECT USING (is_account_member(account_id, 'owner'));

REVOKE INSERT, UPDATE, DELETE ON account_join_requests FROM authenticated;


-- ------------------------------------------------------------
-- redeem_invitation: create a pending request instead of joining
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.redeem_invitation(
  p_token_hash TEXT
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_inv account_invitations%ROWTYPE;
  v_old_account_id UUID;
  v_old_account_owner UUID;
  v_has_other_members BOOLEAN;
  v_name TEXT;
  v_email TEXT;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been redeemed'
      USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT p.account_id, a.owner_user_id
  INTO v_old_account_id, v_old_account_owner
  FROM profiles p
  JOIN accounts a ON a.id = p.account_id
  WHERE p.user_id = v_caller_id
  FOR UPDATE OF p, a;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF v_old_account_owner <> v_caller_id THEN
    RAISE EXCEPTION 'You are already in a shared account; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM account_join_requests
    WHERE user_id = v_caller_id AND status = 'pending'
  ) THEN
    RAISE EXCEPTION 'You already have a pending request waiting for owner approval'
      USING ERRCODE = '23505';
  END IF;

  SELECT full_name, email INTO v_name, v_email
  FROM profiles WHERE user_id = v_caller_id;

  SELECT EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id
      AND user_id <> v_caller_id
  ) INTO v_has_other_members;

  IF v_has_other_members THEN
    RAISE EXCEPTION 'Your account has other members; remove them or transfer ownership before joining another account'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM account_join_requests WHERE account_id = v_old_account_id
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'Your account already contains data; sign up with a different email to join this one'
      USING ERRCODE = '23505';
  END IF;

  -- The invitation is used up here. If the owner rejects the request the
  -- invitation stays used, and the owner must send a new one.
  INSERT INTO account_join_requests
    (account_id, user_id, invitation_id, role, applicant_name, applicant_email)
  VALUES (v_inv.account_id, v_caller_id, v_inv.id, v_inv.role, v_name, v_email);

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = v_caller_id
  WHERE id = v_inv.id;

  UPDATE profiles
  SET access_status = 'pending'
  WHERE user_id = v_caller_id;

  RETURN v_inv.account_id;
END;
$$;

-- ------------------------------------------------------------
-- approve_join_request / reject_join_request (owner only)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.approve_join_request(
  p_request_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_req account_join_requests%ROWTYPE;
  v_old_account_id UUID;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM account_join_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = '22023';
  END IF;
  IF NOT is_account_member(v_req.account_id, 'owner') THEN
    RAISE EXCEPTION 'Only the account owner can review join requests'
      USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Request has already been decided' USING ERRCODE = '22023';
  END IF;

  SELECT account_id INTO v_old_account_id
  FROM profiles
  WHERE user_id = v_req.user_id
  FOR UPDATE;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Applicant has no profile' USING ERRCODE = '22023';
  END IF;

  -- Re-check before moving the person. The guards at request time should
  -- make these impossible, but deleting the old account must never
  -- cascade away data.
  IF EXISTS (
    SELECT 1 FROM contacts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM conversations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM broadcasts WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automations WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_logs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM automation_pending_executions WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flows WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM flow_runs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM pipelines WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM deals WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM message_templates WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM tags WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM custom_fields WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM contact_notes WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM whatsapp_config WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM api_keys WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM webhook_endpoints WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM quick_replies WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM notifications WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_configs WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_documents WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_knowledge_chunks WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM ai_usage_log WHERE account_id = v_old_account_id
    UNION ALL SELECT 1 FROM account_join_requests WHERE account_id = v_old_account_id
    LIMIT 1
  ) THEN
    RAISE EXCEPTION 'The applicant''s own account now contains data; ask them to sign up again'
      USING ERRCODE = '23505';
  END IF;
  IF EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id AND user_id <> v_req.user_id
  ) THEN
    RAISE EXCEPTION 'The applicant''s account now has other members'
      USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = v_req.account_id,
      account_role = v_req.role,
      access_status = 'active'
  WHERE user_id = v_req.user_id;

  DELETE FROM accounts
  WHERE id = v_old_account_id
    AND owner_user_id = v_req.user_id;

  UPDATE account_join_requests
  SET status = 'approved',
      decided_at = NOW(),
      decided_by = v_caller_id
  WHERE id = v_req.id;

  RETURN v_req.account_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.reject_join_request(
  p_request_id UUID
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_id UUID := auth.uid();
  v_req account_join_requests%ROWTYPE;
BEGIN
  IF v_caller_id IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_req
  FROM account_join_requests
  WHERE id = p_request_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = '22023';
  END IF;
  IF NOT is_account_member(v_req.account_id, 'owner') THEN
    RAISE EXCEPTION 'Only the account owner can review join requests'
      USING ERRCODE = '42501';
  END IF;
  IF v_req.status <> 'pending' THEN
    RAISE EXCEPTION 'Request has already been decided' USING ERRCODE = '22023';
  END IF;

  UPDATE account_join_requests
  SET status = 'rejected',
      decided_at = NOW(),
      decided_by = v_caller_id
  WHERE id = v_req.id;

  -- Give the applicant back their own (empty) account.
  UPDATE profiles
  SET access_status = 'active'
  WHERE user_id = v_req.user_id;
END;
$$;

REVOKE ALL ON FUNCTION public.approve_join_request(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.reject_join_request(UUID) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.approve_join_request(UUID) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reject_join_request(UUID) TO authenticated, service_role;

-- ------------------------------------------------------------
-- remove_account_member: only the owner may remove an admin
-- (body = 061 with one extra rule)
-- ------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.remove_account_member(
  p_user_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_caller_account_id UUID;
  v_caller_role account_role_enum;
  v_target_account_id UUID;
  v_target_role account_role_enum;
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Unauthorized' USING ERRCODE = '42501';
  END IF;

  PERFORM 1
  FROM profiles
  WHERE user_id IN (auth.uid(), p_user_id)
  ORDER BY user_id
  FOR UPDATE;

  SELECT account_id, account_role
  INTO v_caller_account_id, v_caller_role
  FROM profiles
  WHERE user_id = auth.uid();

  IF v_caller_account_id IS NULL THEN
    RAISE EXCEPTION 'Caller has no account' USING ERRCODE = '42501';
  END IF;

  IF v_caller_role NOT IN ('owner', 'admin') THEN
    RAISE EXCEPTION 'This action requires the admin role or higher'
      USING ERRCODE = '42501';
  END IF;

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'Cannot remove yourself; transfer ownership or leave the account instead'
      USING ERRCODE = '22023';
  END IF;

  SELECT account_id, account_role
  INTO v_target_account_id, v_target_role
  FROM profiles
  WHERE user_id = p_user_id;

  IF v_target_account_id IS NULL THEN
    RAISE EXCEPTION 'Target user not found' USING ERRCODE = '22023';
  END IF;

  IF v_target_account_id <> v_caller_account_id THEN
    RAISE EXCEPTION 'Target user is not a member of your account'
      USING ERRCODE = '42501';
  END IF;

  IF v_target_role = 'owner' THEN
    RAISE EXCEPTION 'Cannot remove the account owner; transfer ownership first'
      USING ERRCODE = '22023';
  END IF;

  IF v_target_role = 'admin' AND v_caller_role <> 'owner' THEN
    RAISE EXCEPTION 'Only the account owner can remove an admin'
      USING ERRCODE = '42501';
  END IF;

  RETURN detach_member_to_personal_account(p_user_id, v_target_account_id);
END;
$$;
