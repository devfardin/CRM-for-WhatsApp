// ============================================================
// GET /api/account/join-requests — owner only.
//
// Invited people who have accepted an invitation but are not yet
// approved. The owner approves or rejects each one from Settings →
// Team members (see /api/account/join-requests/[id]).
// ============================================================

import { NextResponse } from "next/server";

import { requireRole, toErrorResponse } from "@/lib/auth/account";
import { getT } from "@/lib/i18n/translate";

const t = getT("Api");

export async function GET() {
  try {
    const ctx = await requireRole("owner");

    const { data, error } = await ctx.supabase
      .from("account_join_requests")
      .select("id, user_id, role, applicant_name, applicant_email, requested_at")
      .eq("account_id", ctx.accountId)
      .eq("status", "pending")
      .order("requested_at", { ascending: true });

    if (error) {
      console.error("[join-requests GET] fetch error:", error);
      // Missing table/column = migration 072 (or 073) not applied to this
      // database. Say so, instead of a generic failure.
      const schemaMissing =
        ["42P01", "42703", "PGRST204", "PGRST205"].includes(error.code ?? "") ||
        /does not exist|schema cache/i.test(error.message ?? "");
      return NextResponse.json(
        {
          error: schemaMissing
            ? t("account.joinRequests.migrationMissing")
            : t("account.joinRequests.loadFailed"),
          // Owner-only route: the raw database message helps pinpoint it.
          detail: error.message,
        },
        { status: 500 },
      );
    }

    return NextResponse.json({ requests: data ?? [] });
  } catch (err) {
    return toErrorResponse(err);
  }
}
