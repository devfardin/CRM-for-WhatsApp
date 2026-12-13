-- ============================================================
-- 074_owner_create_member.sql
--
-- The owner can create a team account directly (name, email, password,
-- role). No invitation or approval step is needed, because the owner is
-- the one adding the person.
--
-- The app creates the auth user through the Admin API (email already
-- confirmed, so nothing is emailed), then calls this function with the
-- service role. It moves the brand-new user from their own empty
-- personal account into the owner's account, with the chosen role, and
-- marks them active.
--
-- Only the service role may call it.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE OR REPLACE FUNCTION public.attach_new_member(
  p_user_id UUID,
  p_account_id UUID,
  p_role account_role_enum
) RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_old_account_id UUID;
BEGIN
  IF p_role = 'owner' THEN
    RAISE EXCEPTION 'A new team member cannot be created as owner'
      USING ERRCODE = '22023';
  END IF;

  SELECT account_id INTO v_old_account_id
  FROM profiles
  WHERE user_id = p_user_id
  FOR UPDATE;

  IF v_old_account_id IS NULL THEN
    RAISE EXCEPTION 'Profile was not created for the new user' USING ERRCODE = '22023';
  END IF;

  -- Only a fresh personal account (owned by this user, with nobody else
  -- in it) may be moved. Anything else would orphan real data.
  IF NOT EXISTS (
    SELECT 1 FROM accounts
    WHERE id = v_old_account_id AND owner_user_id = p_user_id
  ) THEN
    RAISE EXCEPTION 'New user is not on a personal account' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM profiles
    WHERE account_id = v_old_account_id AND user_id <> p_user_id
  ) THEN
    RAISE EXCEPTION 'New user''s account has other members' USING ERRCODE = '23505';
  END IF;

  UPDATE profiles
  SET account_id = p_account_id,
      account_role = p_role,
      access_status = 'active'
  WHERE user_id = p_user_id;

  DELETE FROM accounts
  WHERE id = v_old_account_id
    AND owner_user_id = p_user_id;
END;
$$;

ALTER FUNCTION public.attach_new_member(UUID, UUID, account_role_enum) OWNER TO postgres;

REVOKE ALL ON FUNCTION public.attach_new_member(UUID, UUID, account_role_enum) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.attach_new_member(UUID, UUID, account_role_enum) TO service_role;
