// ============================================================
// POST /api/account/members/create — owner only.
//
// Creates a team account directly: name, email, password, role. The
// person is active straight away (the owner is adding them), with no
// email sent and no approval step.
//
// Flow (every account needs an invitation, migration 075):
//   1. create a one-time invitation for this account,
//   2. create the auth user with that token (already confirmed),
//   3. move the new user's profile onto the owner's account with the
//      chosen role and mark it active, then delete their empty personal
//      account,
//   4. mark the invitation used.
// If any step fails, everything created so far is removed.
//
// Body: { full_name, email, password, role: "admin" | "agent" | "viewer" }
// ============================================================

import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { generateInviteToken } from "@/lib/auth/invitations";
import { isAccountRole } from "@/lib/auth/roles";
import { rollbackNewUser } from "@/lib/auth/rollback-new-user";
import { supabaseAdmin } from "@/lib/flows/admin-client";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

const MIN_PASSWORD = 6;
const MAX_NAME = 120;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const CREATABLE_ROLES = ["admin", "agent", "viewer"] as const;

export async function POST(request: Request) {
  try {
    const ctx = await requireRole("owner");

    const limit = checkRateLimit(
      `admin:createMember:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const body = await request.json().catch(() => null);
    const fullName = typeof body?.full_name === "string" ? body.full_name.trim() : "";
    const email = typeof body?.email === "string" ? body.email.trim().toLowerCase() : "";
    const password = typeof body?.password === "string" ? body.password : "";
    const role = body?.role;

    if (
      !fullName ||
      fullName.length > MAX_NAME ||
      !EMAIL_RE.test(email) ||
      password.length < MIN_PASSWORD ||
      !isAccountRole(role) ||
      !(CREATABLE_ROLES as readonly string[]).includes(role)
    ) {
      return NextResponse.json({ error: t("account.createMember.invalidInput") }, { status: 400 });
    }

    const admin = supabaseAdmin();
    const failed = (step: string, err: unknown) => {
      const detail = err instanceof Error ? err.message : (err as { message?: string } | null)?.message ?? String(err);
      console.error(`[create member] ${step} failed:`, err);
      // Owner-only route, so the step and reason help pinpoint the problem.
      return NextResponse.json(
        { error: t("account.createMember.failed"), step, detail },
        { status: 500 },
      );
    };

    // 1. One-time invitation for this account.
    const { token, hash } = generateInviteToken();
    const { data: inv, error: invErr } = await admin
      .from("account_invitations")
      .insert({
        account_id: ctx.accountId,
        token_hash: hash,
        role,
        created_by_user_id: ctx.userId,
        label: `Team account: ${email}`,
        expires_at: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
      })
      .select("id")
      .single();
    if (invErr || !inv) return failed("invitation", invErr);

    // 2. The auth user, already confirmed, carrying the token.
    const { data: created, error: createErr } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: fullName, invite_token: token },
    });
    if (createErr || !created?.user) {
      await admin.from("account_invitations").delete().eq("id", inv.id);
      const code = (createErr as { code?: string } | null)?.code;
      if (code === "email_exists" || /already (been )?registered|already exists/i.test(createErr?.message ?? "")) {
        return NextResponse.json({ error: t("account.createMember.emailTaken") }, { status: 409 });
      }
      return failed("createUser", createErr);
    }
    const userId = created.user.id;

    // 3. Move them onto the owner's account. Update the profile first:
    //    deleting the personal account first would cascade-delete it.
    const { error: moveErr } = await admin
      .from("profiles")
      .update({ account_id: ctx.accountId, account_role: role, access_status: "active" })
      .eq("user_id", userId);

    let stepErr: unknown = moveErr;
    if (!moveErr) {
      const { error: delErr } = await admin
        .from("accounts")
        .delete()
        .eq("owner_user_id", userId)
        .neq("id", ctx.accountId);
      stepErr = delErr;
    }

    // Verify: the person must now be on the owner's account.
    if (!stepErr) {
      const { data: prof, error: profErr } = await admin
        .from("profiles")
        .select("account_id, account_role")
        .eq("user_id", userId)
        .maybeSingle();
      if (profErr) stepErr = profErr;
      else if (prof?.account_id !== ctx.accountId || prof?.account_role !== role) {
        stepErr = new Error("the new member is not on the owner's account after the move");
      }
    }

    if (stepErr) {
      await admin.from("account_invitations").delete().eq("id", inv.id);
      await rollbackNewUser(admin, userId);
      return failed("move", stepErr);
    }

    // 4. Use up the invitation.
    await admin
      .from("account_invitations")
      .update({ accepted_at: new Date().toISOString(), accepted_by_user_id: userId })
      .eq("id", inv.id);

    return NextResponse.json({ ok: true, user_id: userId });
  } catch (err) {
    return toErrorResponse(err);
  }
}
