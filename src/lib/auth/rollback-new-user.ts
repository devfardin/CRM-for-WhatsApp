// ============================================================
// Undo a just-created user when a later step failed.
//
// `accounts.owner_user_id` references auth.users with ON DELETE RESTRICT,
// so deleting the auth user while its personal account still exists is
// refused by the database. The signup trigger creates that account, so
// remove it first (its profile cascades), then delete the auth user.
// Only call this for a user created in this request.
// ============================================================

import type { SupabaseClient } from "@supabase/supabase-js";

export async function rollbackNewUser(
  admin: SupabaseClient,
  userId: string,
): Promise<boolean> {
  const { error: accountErr } = await admin
    .from("accounts")
    .delete()
    .eq("owner_user_id", userId);
  if (accountErr) {
    console.error("[rollback] deleting personal account failed:", accountErr);
    return false;
  }

  const { error: userErr } = await admin.auth.admin.deleteUser(userId);
  if (userErr) {
    console.error("[rollback] deleteUser failed:", userErr);
    return false;
  }
  return true;
}
