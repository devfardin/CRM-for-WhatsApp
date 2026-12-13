-- ============================================================
-- 075_require_invitation_for_new_users.sql
--
-- Nobody gets an account without an invitation from the workspace.
--
-- This is a database rule on auth.users, so it holds even when the
-- dashboard setting "Allow new users to sign up" is on, and even when
-- the Before-User-Created hook (071) is not configured:
--
--   * Every new auth user must carry `invite_token` in user metadata
--     that matches a live invitation (exists, not used, not expired).
--     The app's own paths (invite registration, owner-created members)
--     always send one.
--   * Direct sign-ups through Supabase's public endpoint carry no valid
--     token, so they are refused.
--   * Bootstrap: while no workspace exists yet, the first user may be
--     created without a token (fresh install, first owner).
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE OR REPLACE FUNCTION public.require_invitation_for_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token TEXT;
BEGIN
  -- First owner of a fresh install: nothing to be invited to yet.
  IF NOT EXISTS (SELECT 1 FROM public.accounts) THEN
    RETURN NEW;
  END IF;

  v_token := NULLIF(NEW.raw_user_meta_data->>'invite_token', '');
  IF v_token IS NULL THEN
    RAISE EXCEPTION 'Registration is by invitation only'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.account_invitations ai
    WHERE ai.token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex')
      AND ai.accepted_at IS NULL
      AND ai.expires_at > now()
  ) THEN
    RAISE EXCEPTION 'This invitation is invalid or has expired'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION public.require_invitation_for_new_user() OWNER TO postgres;

DROP TRIGGER IF EXISTS require_invitation_for_new_user ON auth.users;
CREATE TRIGGER require_invitation_for_new_user
  BEFORE INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.require_invitation_for_new_user();
