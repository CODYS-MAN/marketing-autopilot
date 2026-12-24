import { describe, expect, it } from "vitest";
import type { Db } from "../db";
import { type TikTokApi, TikTokApiError } from "./api";
import { tiktokAccessToken } from "./tokens";

const now = new Date("2026-12-24T12:00:00Z");
const old = new Date(now.getTime() + 60_000).toISOString();

/** An account in the database, and a TikTok where every refresh token works once. */
function setup() {
  const row = { token: "a0", refresh: "r0", expires: old };
  const calls: string[] = [];
  const db = {
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { token_expires_at: row.expires }, error: null }) }) }) }),
    rpc: async (fn: string, a: Record<string, string>) => {
      if (fn === "get_account_token") return { data: row.token, error: null };
      if (fn === "get_account_refresh_token") return { data: row.refresh, error: null };
      Object.assign(row, { token: a.p_token, refresh: a.p_refresh_token, expires: a.p_expires_at });
      return { data: null, error: null };
    },
  } as unknown as Db;
  let valid = "r0";
  const api = {
    refresh: async (t: string) => {
      calls.push(t);
      await new Promise((r) => setTimeout(r, 5));
      if (t !== valid) throw new TikTokApiError("refresh token is invalid", "invalid_grant", 400);
      valid = `r${calls.length}`;
      return { access_token: `a${calls.length}`, refresh_token: valid, expires_in: 7200, refresh_expires_in: 1e7 };
    },
  } as unknown as TikTokApi;
  return { db, api, row, calls, dashboardRefreshed: () => { valid = "r9"; Object.assign(row, { token: "a9", refresh: "r9", expires: new Date(now.getTime() + 7_200_000).toISOString() }); } };
}
const account = { id: "x", owner_id: "u", handle: "h", token_expires_at: old };

describe("tiktokAccessToken", () => {
  it("refreshes once when several jobs need it at the same time", async () => {
    const t = setup();
    const got = await Promise.all([1, 2, 3].map(() => tiktokAccessToken(t.db, t.api, account, now)));
    expect(got).toEqual(["a1", "a1", "a1"]);
    expect(t.calls).toEqual(["r0"]);
  });
  it("uses the dashboard's new login if the dashboard refreshed at the same moment", async () => {
    const t = setup();
    const mine = tiktokAccessToken(t.db, t.api, account, now);
    setTimeout(t.dashboardRefreshed, 2);
    expect(await mine).toBe("a9");
  });
});
