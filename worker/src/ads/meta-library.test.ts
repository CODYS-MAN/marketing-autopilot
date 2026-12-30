import { describe, expect, it } from "vitest";
import { MetaAdLibrary, RATE_LIMIT_WAIT_MS, REACHED_COUNTRIES, toLibraryAd } from "./meta-library";

const TOKEN = "EAAsecret";
type Reply = { status?: number; body: unknown } | Error;

/** Answers each request with what `reply` says for its parameters. */
function library(reply: (q: URLSearchParams, n: number) => Reply) {
  const calls: URLSearchParams[] = [];
  const lib = new MetaAdLibrary({
    token: TOKEN,
    version: "v27.0",
    now: () => new Date("2026-12-26T10:00:00Z"),
    fetch: (async (url: URL) => {
      calls.push(url.searchParams);
      const r = reply(url.searchParams, calls.length);
      if (r instanceof Error) throw r;
      return new Response(JSON.stringify(r.body), { status: r.status ?? 200 });
    }) as typeof fetch,
  });
  return { lib, calls };
}
const graphError = (code: number, message = "nope") => ({ status: 400, body: { error: { code, message } } });
const none = { body: { data: [] } };

describe("Meta Ad Library", () => {
  it("reads an ad as the docs describe it", () => {
    const ad = toLibraryAd(
      {
        id: "1",
        page_id: "20",
        ad_creative_bodies: ["Hi ", "Hi", ""],
        ad_delivery_start_time: "2026-11-02",
        total_reach_by_location: [{ key: "EU", value: 30 }, { key: "UK", value: "12" }],
        eu_total_reach: 999,
        age_country_gender_reach_breakdown: [
          { country: "DE", age_gender_breakdowns: [{ age_range: "18-24", male: 5, female: 6 }, { age_range: "Unknown", unknown: 1 }] },
          { country: "GB", age_gender_breakdowns: [{ age_range: "18-24", female: 8 }, { age_range: "65+", female: 4 }] },
        ],
        publisher_platforms: ["FACEBOOK", "INSTAGRAM"],
        beneficiary_payers: [{ payer: "Old", beneficiary: "Old", current: false }, { payer: "New", beneficiary: "New", current: true }],
      },
      true,
    );
    expect(ad).toMatchObject({ bodies: ["Hi"], started_on: "2026-11-02", stops_on: null, reach_eu: 30, reach_uk: 12, reach_br: null, reach_by_country: { DE: 12, GB: 12 }, placements: ["facebook", "instagram"] });
    // The group "Unknown" counts for the country, but says nothing about ages.
    expect(ad.reach_by_age).toEqual({ "18-24": { men: 5, women: 14, unknown: 0 }, "65+": { men: 0, women: 4, unknown: 0 } });
    expect(ad.targeting.payers).toEqual([{ payer: "New", beneficiary: "New" }]);
    // What the API really answers for the UK.
    expect(toLibraryAd({ id: "3", total_reach_by_location: [{ key: "GB", value: 456 }] }, true)).toMatchObject({ reach_uk: 456, reach_eu: null });
    // Nothing known stays unknown, not zero.
    expect(toLibraryAd({ id: "2" }, false)).toMatchObject({ reach_eu: null, reach_uk: null, started_on: null, format: null, active: false });
  });

  it("tells running from past ads and formats apart, and follows the pages", async () => {
    const { lib, calls } = library((q) => {
      if (q.get("media_type")) return { body: { data: q.get("media_type") === "VIDEO" ? [{ id: "1" }] : [] } };
      if (q.get("ad_active_status") === "INACTIVE") return { body: { data: [{ id: "3" }] } };
      if (!q.get("after")) return { body: { data: [{ id: "1" }], paging: { cursors: { after: "c1" }, next: `https://graph.facebook.com/x?access_token=${TOKEN}` } } };
      return { body: { data: [{ id: "2" }], paging: { cursors: { after: "c2" } } } };
    });
    const r = await lib.listAds(["123456789012345678", "5"]);
    expect(r.ok && r.data.incomplete).toBeNull();
    expect(r.ok && r.data.ads.map((a) => [a.external_id, a.active, a.format])).toEqual([["3", false, null], ["1", true, "video"], ["2", true, null]]);
    expect(calls[0]!.get("search_page_ids")).toBe("[123456789012345678,5]");
    expect(calls.every((c) => !(c.get("fields") ?? "").includes("snapshot"))).toBe(true);
  });

  it("names the countries, because Meta answers ALL with nothing", async () => {
    const { lib, calls } = library(() => none);
    await lib.findAdvertisers("Quizlet");
    await lib.listAds(["1"]);
    expect(REACHED_COUNTRIES).toHaveLength(29);
    expect(calls.length).toBeGreaterThan(1);
    for (const c of calls) expect(JSON.parse(c.get("ad_reached_countries")!)).toEqual(REACHED_COUNTRIES);
  });

  it("stops at the cap and says so", async () => {
    const { lib } = library((q, n) =>
      q.get("media_type") ? none : q.get("ad_active_status") === "INACTIVE" ? none : { body: { data: Array.from({ length: 100 }, (_, i) => ({ id: `${n}-${i}` })), paging: { cursors: { after: `c${n}` }, next: "yes" } } },
    );
    const r = await lib.listAds(["1"]);
    expect(r.ok && r.data.ads).toHaveLength(1000);
    expect(r.ok && r.data.incomplete).toMatch(/first 1000 running ads/);
  });

  it("asks for less when Meta says the answer is too large", async () => {
    const { lib, calls } = library((q) => (q.get("media_type") ? none : Number(q.get("limit")) > 25 ? graphError(1, "Please reduce the amount of data you're asking for") : { body: { data: [{ id: "1" }] } }));
    expect((await lib.listAds(["1"])).ok).toBe(true);
    expect(calls.slice(0, 2).map((c) => c.get("limit"))).toEqual(["100", "25"]);
  });

  it("keeps the ads when only the formats fail", async () => {
    const { lib } = library((q) => (q.get("media_type") ? graphError(613) : { body: { data: [{ id: "1" }] } }));
    const r = await lib.listAds(["1"]);
    expect(r.ok && r.data.ads).toHaveLength(1);
    expect(r.ok && r.data.incomplete).toMatch(/formats/);
  });

  it("turns errors into what to do about them", async () => {
    const ask = (reply: Reply) => library(() => reply).lib.findAdvertisers("Opal");
    expect(await ask(graphError(613))).toMatchObject({ ok: false, reason: "rate_limited", retryAt: new Date(Date.parse("2026-12-26T10:00:00Z") + RATE_LIMIT_WAIT_MS) });
    expect(await ask(graphError(190))).toMatchObject({ reason: "needs_reauth" });
    expect(await ask(graphError(10))).toMatchObject({ reason: "needs_reauth" });
    expect(await ask({ status: 503, body: {} })).toMatchObject({ reason: "temporary" });
    await expect(ask(graphError(100))).rejects.toThrow(/code 100/);
  });

  it("never lets the token out", async () => {
    const net = await library(() => new Error(`fetch failed https://graph.facebook.com/?access_token=${TOKEN}`)).lib.listAds(["1"]);
    const api = await library(() => graphError(190, `Bad token ${TOKEN}`)).lib.listAds(["1"]);
    expect(JSON.stringify([net, api])).not.toContain(TOKEN);
    expect(net).toMatchObject({ reason: "temporary" });
  });

  it("collects Pages and the domains their ads show", async () => {
    const { lib, calls } = library(() => ({
      body: { data: [{ page_id: "1", page_name: "Opal", ad_creative_link_captions: ["opal.so", "apps.apple.com"] }, { page_id: "2", page_name: "Gems" }, { page_id: "1", page_name: "Opal", ad_creative_link_captions: ["OPAL.SO", "Learn more"] }] },
    }));
    const r = await lib.findAdvertisers("Opal, Inc");
    expect(r.ok && r.data).toEqual([{ id: "1", name: "Opal", ads: 2, domains: ["opal.so"] }, { id: "2", name: "Gems", ads: 1, domains: [] }]);
    expect(calls[0]!.get("search_terms")).toBe("Opal Inc");
  });
});
