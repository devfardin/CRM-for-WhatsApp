-- ============================================================
-- 071_registration_by_invitation_only.sql
--
-- Self-service sign-up is allowed only with a live invitation token.
-- The signup page sends the invite token in user metadata
-- (`invite_token`). This function runs as a Supabase Auth
-- "Before user created" hook and refuses the signup unless that token
-- matches a pending, unexpired, unaccepted `account_invitations` row.
--
-- Wire it up once in the dashboard (self-hosted: the same setting under
-- the Auth service's hook configuration):
--   Authentication → Hooks → Before user created
--   → Postgres function → public.hook_before_user_created
--
-- Notes
--   - The table stores only sha256(token), so the raw token is hashed
--     here the same way the app hashes it (lib/auth/invitations.ts).
--   - Users created through the Admin API (e.g. scripts/create-default-
--     user.mjs) are not self-service sign-ups and do not pass through
--     this hook.
--   - Enabling email confirmation is separate and is a dashboard
--     setting; see docs/auth-emails.md.
--
-- Idempotent — safe to run multiple times.
-- ============================================================

CREATE OR REPLACE FUNCTION public.hook_before_user_created(event jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_token TEXT;
  v_valid BOOLEAN;
BEGIN
  v_token := NULLIF(event #>> '{user,user_metadata,invite_token}', '');

  IF v_token IS NULL THEN
    RETURN jsonb_build_object(
      'error', jsonb_build_object(
        'http_code', 403,
        'message', 'Registration is by invitation only.'
      )
    );
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.account_invitations ai
    WHERE ai.token_hash = encode(sha256(convert_to(v_token, 'UTF8')), 'hex')
      AND ai.accepted_at IS NULL
      AND ai.expires_at > now()
  ) INTO v_valid;

  IF NOT v_valid THEN
    RETURN jsonb_build_object(
      'error', jsonb_build_object(
        'http_code', 403,
        'message', 'This invitation is invalid or has expired.'
      )
    );
  END IF;

  -- Empty object = allow the signup.
  RETURN '{}'::jsonb;
END;
$$;

ALTER FUNCTION public.hook_before_user_created(jsonb) OWNER TO postgres;

-- Only the Auth service may run the hook. Nobody else should be able to
-- call it as an RPC.
REVOKE ALL ON FUNCTION public.hook_before_user_created(jsonb) FROM PUBLIC, anon, authenticated;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'supabase_auth_admin') THEN
    GRANT USAGE ON SCHEMA public TO supabase_auth_admin;
    GRANT EXECUTE ON FUNCTION public.hook_before_user_created(jsonb) TO supabase_auth_admin;
    GRANT SELECT ON public.account_invitations TO supabase_auth_admin;
  END IF;
END
$$;
