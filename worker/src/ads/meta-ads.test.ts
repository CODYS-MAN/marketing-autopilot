import { adSetParams, type AdSetup, campaignParams } from "@ma/core";
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { HttpMetaAds, MetaAdsError } from "./meta-ads";

const setup: AdSetup = {
  account: { id: "42", name: "Main", timezone: "UTC" }, app: { application_id: "555", name: "F", store_url: "https://apps.apple.com/us/app/id6400000000" }, campaign: "C", currency: "USD", total_budget: 100,
  ad_sets: [{ name: "A", idea: "", budget: 100 }], start_time: "2027-01-04T00:00:00Z", end_time: "2027-01-09T00:00:00Z", country: "US", age_min: 18, age_max: 24, min_ios: "17.0", payer: null, ads: [], link: "",
};
const TOKEN = "secret-token";
const api = (respond: (url: URL, init: RequestInit) => { body: unknown; status?: number } | Error) => {
  const fetch = vi.fn(async (u: string | URL | Request, init?: RequestInit) => {
    const r = respond(new URL(String(u)), init ?? {});
    if (r instanceof Error) throw r;
    return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
  });
  return { fetch, api: new HttpMetaAds({ token: TOKEN, version: "v27.0", fetch: fetch as typeof globalThis.fetch }) };
};
const failure = async (p: Promise<unknown>) => (await p.then(() => null, (e: MetaAdsError) => ({ reason: e.reason, message: e.message })))!;

describe("Meta Marketing API", () => {
  it("creates with a retry key, the token only in a header, and PAUSED", async () => {
    const m = api(() => ({ body: { id: "9" } }));
    expect(await m.api.create("42", "campaigns", campaignParams(setup), "key-1")).toBe("9");
    const [url, init] = m.fetch.mock.calls[0]!;
    expect(String(url)).toBe("https://graph.facebook.com/v27.0/act_42/campaigns");
    expect(init!.headers).toMatchObject({ Authorization: `Bearer ${TOKEN}`, "X-Client-Idempotent-Key": "key-1" });
    const form = init!.body as URLSearchParams;
    expect(form.get("status")).toBe("PAUSED");
    expect(JSON.parse(form.get("promoted_object")!)).toEqual({ application_id: "555", object_store_url: setup.app.store_url });
    expect(form.toString()).not.toContain(TOKEN);
  });
  it("only asks when validating, without a key", async () => {
    const m = api(() => ({ body: { success: true } }));
    await m.api.validate("42", "adsets", adSetParams(setup, 0, "9"));
    const init = m.fetch.mock.calls[0]![1]!;
    expect((init.body as URLSearchParams).get("execution_options")).toBe('["validate_only"]');
    expect(init.headers).not.toHaveProperty("X-Client-Idempotent-Key");
  });
  it("searches Meta's interests", async () => {
    const m = api(() => ({ body: { data: [{ id: "6003", name: "Medical school", audience_size_lower_bound: 30, audience_size_upper_bound: 36 }, { id: "6004", name: "New", audience_size_lower_bound: -1 }, { id: "6005" }] } }));
    expect(await m.api.interests("Medical & school")).toEqual([{ id: "6003", name: "Medical school", low: 30, high: 36 }, { id: "6004", name: "New", low: null, high: null }]);
    const url = new URL(String(m.fetch.mock.calls[0]![0]));
    expect([url.pathname, url.searchParams.get("type"), url.searchParams.get("q")]).toEqual(["/v27.0/search", "adinterest", "Medical & school"]);
    expect(url.toString()).not.toContain(TOKEN);
  });
  it("refuses every other status before anything is sent", async () => {
    const m = api(() => ({ body: { id: "9" } }));
    const active = { ...campaignParams(setup), status: "ACTIVE" } as never;
    await expect(m.api.create("42", "campaigns", active, "k")).rejects.toThrow("Only paused");
    await expect(m.api.validate("42", "campaigns", active)).rejects.toThrow("Only paused");
    expect(m.fetch).not.toHaveBeenCalled();
  });
  it("has no way to switch on, change or delete anything", () => {
    const code = readFileSync(new URL("./meta-ads.ts", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).not.toMatch(/ACTIVE|DELETE|"PUT"|"PATCH"/);
    expect(code.match(/call(<[^(]*>)?\("POST", `act_\$\{accountId\}\/\$\{what\}`/g)).toHaveLength(2);
    expect(code.match(/"POST"/g)!.length).toBe(4);
  });
  it("tells a clear no from no clear answer, and never repeats the token", async () => {
    const e = (error: object, status = 400) => failure(api(() => ({ body: { error }, status })).api.create("42", "campaigns", campaignParams(setup), "k"));
    expect(await e({ code: 100, message: "Invalid parameter", error_user_title: "No permission", error_user_msg: `Wrong app ${TOKEN}` })).toEqual({ reason: "refused", message: "No permission: Wrong app …" });
    expect((await e({ code: 190, message: "expired" })).reason).toBe("needs_reauth");
    expect((await e({ code: 17, message: "too many" })).reason).toBe("rate_limited");
    expect((await e({ code: 100, is_transient: true, message: "again" })).reason).toBe("temporary");
    expect((await e({ code: 2, message: "down" }, 500)).reason).toBe("temporary");
    expect(await failure(api(() => new Error(`fetch https://x?access_token=${TOKEN}`)).api.readCampaign("9"))).toEqual({ reason: "temporary", message: "Meta didn't answer." });
  });
  it("reads what the check needs, and says null for what it may not see", async () => {
    const m = api((url) => {
      if (url.pathname.endsWith("/promote_pages")) return { body: { error: { code: 200, message: "no" } }, status: 403 };
      if (url.pathname.endsWith("/advertisable_applications")) return { body: { data: [{ id: "555", name: "F", object_store_urls: { itunes: "https://itunes.apple.com/app/id6400000000" }, app_install_tracked: false }, { id: "6" }] } };
      return { body: { name: "Main", account_status: 1, currency: "PLN", timezone_name: "Europe/Warsaw", min_daily_budget: 400 } };
    });
    expect(await m.api.facts("42")).toMatchObject({ currency: "PLN", has_payment: null, min_daily_budget: 400, pages: null, apps: [{ id: "555", store_ids: ["6400000000"], install_tracked: false }, { id: "6", store_ids: [], install_tracked: null }] });
    expect(m.fetch.mock.calls.every(([u, i]) => i!.method === "GET" && !String(u).includes(TOKEN))).toBe(true);
  });
});
