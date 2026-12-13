// ============================================================
// /api/account/join-requests/[id]
//
//   PATCH — body { "action": "approve" | "reject" }. Owner only.
//
// The RPCs (approve_join_request / reject_join_request, migration 072)
// do the real authorisation: caller must be the account owner and the
// request must still be pending. This route forwards the call and maps
// SQLSTATEs onto HTTP statuses.
// ============================================================

import { NextResponse } from "next/server";
import type { PostgrestError } from "@supabase/supabase-js";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import {
  checkRateLimit,
  rateLimitResponse,
  RATE_LIMITS,
} from "@/lib/rate-limit";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

function rpcErrorToResponse(err: PostgrestError): NextResponse {
  if (err.code === "42501") {
    return NextResponse.json({ error: err.message }, { status: 403 });
  }
  if (err.code === "22023") {
    return NextResponse.json({ error: err.message }, { status: 400 });
  }
  if (err.code === "23505") {
    return NextResponse.json({ error: err.message }, { status: 409 });
  }
  console.error("[join-requests PATCH] unexpected RPC error:", err);
  return NextResponse.json(
    { error: t("account.joinRequests.decideFailed") },
    { status: 500 },
  );
}

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  try {
    const ctx = await requireRole("owner");

    const limit = checkRateLimit(
      `admin:joinRequest:${ctx.userId}`,
      RATE_LIMITS.adminAction,
    );
    if (!limit.success) return rateLimitResponse(limit);

    const { id } = await params;
    const body = await request.json().catch(() => null);
    const action = body?.action;
    if (action !== "approve" && action !== "reject") {
      return NextResponse.json(
        { error: t("account.joinRequests.actionInvalid") },
        { status: 400 },
      );
    }

    const { error } =
      action === "approve"
        ? await ctx.supabase.rpc("approve_join_request", { p_request_id: id })
        : await ctx.supabase.rpc("reject_join_request", { p_request_id: id });

    if (error) return rpcErrorToResponse(error);
    return NextResponse.json({ ok: true });
  } catch (err) {
    return toErrorResponse(err);
  }
}
