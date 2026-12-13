// ============================================================
// Supabase Auth's built-in email sender is rate limited (on hosted
// projects without custom SMTP it is only a few emails per hour
// project-wide). When signup confirmation or password-reset emails
// exceed that, GoTrue responds with HTTP 429 and the error code
// `over_email_send_rate_limit`, and the raw message
// "email rate limit exceeded" would otherwise be shown to the user.
// Pages use this helper to show a translated message instead.
// ============================================================

export interface AuthErrorLike {
  code?: string;
  status?: number;
  message?: string;
}

export function isEmailRateLimitError(err: AuthErrorLike | null | undefined): boolean {
  if (!err) return false;
  if (err.code === "over_email_send_rate_limit") return true;
  if (err.status === 429) return true;
  return /email rate limit/i.test(err.message ?? "");
}
