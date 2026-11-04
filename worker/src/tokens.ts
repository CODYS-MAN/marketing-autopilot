import type { Account } from "@ma/core";
import { audit, type Db } from "./db";
import { classifyGraphError, type IgGraph } from "./ig/graph";
import { log } from "./log";

/** IG long-lived tokens can be refreshed once they are ≥24 h old; they last 60 days. */
const REFRESH_IF_OLDER_THAN_MS = 24 * 3_600_000;

/** refresh_ig_tokens: refresh every connected IG account's long-lived token. */
export async function handleRefreshIgTokens(db: Db, graph: IgGraph, now: Date = new Date()): Promise<{ refreshed: number; failed: number }> {
  const { data, error } = await db
    .from("accounts")
    .select("*")
    .eq("platform", "instagram")
    .in("status", ["connected", "error"]);
  if (error) throw new Error(`load accounts: ${error.message}`);
  let refreshed = 0;
  let failed = 0;
  for (const account of (data ?? []) as Account[]) {
    const last = account.token_refreshed_at ? new Date(account.token_refreshed_at).getTime() : 0;
    if (now.getTime() - last < REFRESH_IF_OLDER_THAN_MS) continue;
    if (account.token_expires_at && new Date(account.token_expires_at) < now) {
      await db.from("accounts").update({ status: "needs_reauth", last_error: "Token expired; reconnect Instagram" }).eq("id", account.id);
      failed++;
      continue;
    }
    try {
      const { data: token, error: tokErr } = await db.rpc("get_account_token", { p_account_id: account.id });
      if (tokErr || !token) throw new Error(tokErr?.message ?? "no token stored");
      const r = await graph.refreshToken(token as string);
      const expiresAt = new Date(now.getTime() + r.expires_in * 1000).toISOString();
      const { error: storeErr } = await db.rpc("store_account_token", {
        p_account_id: account.id,
        p_token: r.access_token,
        p_expires_at: expiresAt,
      });
      if (storeErr) throw new Error(`store token: ${storeErr.message}`);
      refreshed++;
    } catch (e) {
      failed++;
      const kind = classifyGraphError(e).kind;
      const msg = (e as Error).message;
      log.warn("token refresh failed", { account: account.id, handle: account.handle, kind });
      await db
        .from("accounts")
        .update({ status: kind === "auth" ? "needs_reauth" : "error", last_error: `Token refresh failed: ${msg}` })
        .eq("id", account.id);
      await audit(db, { owner_id: account.owner_id, action: "token_refresh_failed", entity: "account", entity_id: account.id, data: { kind } });
    }
  }
  return { refreshed, failed };
}
