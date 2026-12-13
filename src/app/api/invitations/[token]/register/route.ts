// ============================================================
// POST /api/invitations/[token]/register   (public, rate limited)
//
// Creates an account for someone holding a valid invitation link. No
// confirmation email is sent: the user is created already confirmed
// through the Admin API. The account is then pending until the owner
// approves it (see migration 072/073), and the person signs in with
// their own email and password after approval.
//
// Body: { full_name, email, password }
// ============================================================

import { NextResponse } from "next/server";

import { hashInviteToken } from "@/lib/auth/invitations";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import { rollbackNewUser } from "@/lib/auth/rollback-new-user";
import {
  checkRateLimit,
  getClientIp,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

const MIN_PASSWORD = 6;
const MAX_NAME = 120;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function POST(
  request: Request,
  { params }: { params: Promise<{ token: string }> },
) {
  const ip = getClientIp(request);
  const limit = checkRateLimit(`register:${ip}`, RATE_LIMITS.invitationRedeem);
  if (!limit.success) return rateLimitResponse(limit);

  const { token } = await params;
  if (!token || typeof token !== "string") {
    return NextResponse.json({ error: t("invitations.missingToken") }, { status: 400 });
  }

  const body = await request.json().catch(() => null);
  const fullName = typeof body?.full_name === "string" ? body.full_name.trim() : "";
  const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
  const password = typeof body?.password === "string" ? body.password : "";

  if (
    !fullName ||
    fullName.length > MAX_NAME ||
    !EMAIL_RE.test(email) ||
    password.length < MIN_PASSWORD
  ) {
    return NextResponse.json({ error: t("invitations.registerInvalidInput") }, { status: 400 });
  }

  const admin = supabaseAdmin();
  const tokenHash = hashInviteToken(token);

  // Fail fast on a dead link before creating anything.
  const { data: inv, error: invErr } = await admin
    .from("account_invitations")
    .select("id, accepted_at, expires_at")
    .eq("token_hash", tokenHash)
    .maybeSingle();
  if (invErr) {
    console.error("[register] invitation lookup failed:", invErr);
    return NextResponse.json({ error: t("invitations.registerFailed") }, { status: 500 });
  }
  if (!inv || inv.accepted_at || new Date(inv.expires_at) <= new Date()) {
    return NextResponse.json({ error: t("invitations.registerInviteInvalid") }, { status: 400 });
  }

  // Confirmed at creation, so no email goes out. invite_token is passed
  // too, so the sign-up hook (migration 071) accepts it if it runs here.
  const { data: created, error: createErr } = await admin.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
    user_metadata: { full_name: fullName, invite_token: token },
  });
  if (createErr || !created?.user) {
    const code = (createErr as { code?: string } | null)?.code;
    if (code === "email_exists" || /already (been )?registered|already exists/i.test(createErr?.message ?? "")) {
      return NextResponse.json({ error: t("invitations.registerEmailTaken") }, { status: 409 });
    }
    console.error("[register] createUser failed:", createErr);
    return NextResponse.json({ error: t("invitations.registerFailed") }, { status: 500 });
  }

  const userId = created.user.id;
  const { error: rpcErr } = await admin.rpc("register_invited_user", {
    p_token_hash: tokenHash,
    p_user_id: userId,
  });

  if (rpcErr) {
    // Roll back so no half-made account is left behind.
    await rollbackNewUser(admin, userId);

    if (rpcErr.code === "22023") {
      return NextResponse.json({ error: t("invitations.registerInviteInvalid") }, { status: 400 });
    }
    console.error("[register] register_invited_user failed:", rpcErr);
    return NextResponse.json({ error: t("invitations.registerFailed") }, { status: 500 });
  }

  return NextResponse.json({ ok: true });
}
