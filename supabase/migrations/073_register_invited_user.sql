-- ============================================================
-- 073_register_invited_user.sql
--
-- Invitation sign-up without any confirmation email.
--
-- The app creates the account on the server with the Admin API
-- (email already confirmed, so Supabase sends nothing), then calls this
-- RPC with the service role. In one transaction it:
--   1. checks the invitation is live (exists, unused, not expired),
--   2. records a pending join request for the new user,
--   3. marks the invitation used,
--   4. sets the new user's profile to 'pending'.
-- The owner then approves the request (approve_join_request, 072).
--
-- Only the service role may call it; it is never exposed to browsers.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE OR REPLACE FUNCTION public.register_invited_user(
  p_token_hash TEXT,
  p_user_id UUID
) RETURNS UUID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_inv account_invitations%ROWTYPE;
  v_profile profiles%ROWTYPE;
  v_account_owner UUID;
BEGIN
  SELECT * INTO v_inv
  FROM account_invitations
  WHERE token_hash = p_token_hash
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invitation not found' USING ERRCODE = '22023';
  END IF;
  IF v_inv.accepted_at IS NOT NULL THEN
    RAISE EXCEPTION 'Invitation has already been used' USING ERRCODE = '22023';
  END IF;
  IF v_inv.expires_at <= NOW() THEN
    RAISE EXCEPTION 'Invitation has expired' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_profile
  FROM profiles
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Profile was not created for the new user' USING ERRCODE = '22023';
  END IF;

  -- The new user must sit on their own, freshly created account.
  SELECT owner_user_id INTO v_account_owner
  FROM accounts
  WHERE id = v_profile.account_id;

  IF v_account_owner IS DISTINCT FROM p_user_id THEN
    RAISE EXCEPTION 'New user is not on a personal account' USING ERRCODE = '42501';
  END IF;

  INSERT INTO account_join_requests
    (account_id, user_id, invitation_id, role, applicant_name, applicant_email)
  VALUES
    (v_inv.account_id, p_user_id, v_inv.id, v_inv.role, v_profile.full_name, v_profile.email);

  UPDATE account_invitations
  SET accepted_at = NOW(),
      accepted_by_user_id = p_user_id
  WHERE id = v_inv.id;

  UPDATE profiles
  SET access_status = 'pending'
  WHERE user_id = p_user_id;

  RETURN v_inv.account_id;
END;
$$;

ALTER FUNCTION public.register_invited_user(TEXT, UUID) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.register_invited_user(TEXT, UUID) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.register_invited_user(TEXT, UUID) TO service_role;
