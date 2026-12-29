import { describe, expect, it } from "vitest";
import {
  adCountries, daysRunning, facebookPageId, mergeAdvertisers, metaAdUrl, normalName, openChoices, parseCompetitorList, patternsOf, pickPage, shortName, tiktokLibraryCountries, tiktokLibraryUrl, totalReach, websiteHost,
} from "./index";

describe("the pasted list", () => {
  it("reads names, websites and links, one per line or separated by commas", () => {
    const r = parseCompetitorList(`Opal, https://www.duolingo.com/learn
      - quizlet.com
      2. Freedom
      https://www.facebook.com/ads/library/?active_status=all&view_all_page_id=123456789012345678
      https://www.tiktok.com/@brainscape_app?lang=en
      https://apps.apple.com/us/app/one-sec-screen-time/id1532875441
      https://www.facebook.com/OpalApp`);
    expect(r.map((c) => c.name)).toEqual(["Opal", "Duolingo", "Quizlet", "Freedom", "Facebook Page 123456789012345678", "Brainscape App", "One Sec Screen Time", "OpalApp"]);
    expect(r[1]).toMatchObject({ website: "duolingo.com", input: "https://www.duolingo.com/learn" });
    expect(r[4]).toMatchObject({ facebookPageId: "123456789012345678", website: null });
    expect(r[5]).toMatchObject({ tiktokName: "brainscape_app", website: null });
    expect(r[6]!.website).toBeNull();
  });
  it("keeps company suffixes, drops repeats and survives rubbish", () => {
    expect(parseCompetitorList("Acme, Inc.\nacme.com\nACME.com, www.acme.com").map((c) => c.name)).toEqual(["Acme Inc", "Acme"]);
    expect(parseCompetitorList(" \n,,;\n")).toEqual([]);
    expect(parseCompetitorList("https://tiktok.com/%E0%A4%A")).toHaveLength(1);
    expect(parseCompetitorList(`"Focus Friend"`)[0]!.name).toBe("Focus Friend");
  });
  it("tells websites from other text", () => {
    expect(websiteHost("HTTPS://WWW.Shop.example.co.uk/a?b")).toBe("shop.example.co.uk");
    for (const t of ["Opal", "two words.com x", "", "http://", "1.5", "javascript:alert(1)"]) expect(websiteHost(t)).toBeNull();
  });
  it("finds Page IDs only where they are", () => {
    expect(facebookPageId("https://www.facebook.com/profile.php?id=100064000000000")).toBe("100064000000000");
    expect(facebookPageId("https://www.facebook.com/p/Some-Name-100064000000000/")).toBe("100064000000000");
    expect(facebookPageId("https://evil.com/?view_all_page_id=12345678")).toBeNull();
    expect(facebookPageId("https://www.facebook.com/ads/library/?view_all_page_id=1 or 1=1")).toBeNull();
  });
});

describe("matching a Facebook Page", () => {
  const page = (id: string, name: string, domains: string[] = [], ads = 1) => ({ id, name, domains, ads });
  const who = { name: "Opal", website: "opal.so" };
  it("takes a Page only when both its name and its website fit", () => {
    expect(pickPage([page("1", "Opal", ["www.opal.so"]), page("2", "Opal Jewellery", ["gems.com"])], who)).toMatchObject({ kind: "match", page: { id: "1" } });
  });
  it("asks when only the name fits, or when two Pages fit", () => {
    expect(pickPage([page("1", "Opal")], who).kind).toBe("choose");
    expect(pickPage([page("1", "Opal", ["opal.so"])], { name: "Opal", website: null }).kind).toBe("choose");
    expect(pickPage([page("1", "Opal", ["opal.so"]), page("2", "OPAL", ["get.opal.so"])], who).kind).toBe("choose");
  });
  it("offers likely Pages first and ignores strangers", () => {
    const r = pickPage([page("9", "Pizza Place", [], 50), page("2", "Opal Fans", [], 9), page("1", "Get Opal", ["opal.so"], 2)], who);
    // The one whose ads link to the website comes before the one with more ads.
    expect(r.kind === "choose" && r.pages.map((p) => p.id)).toEqual(["1", "2"]);
    expect(pickPage([page("9", "Pizza Place")], who)).toEqual({ kind: "none" });
  });
  it("knows a brand by its short name when it was saved under its App Store name", () => {
    const long = { name: "Opal: Screen Time Control (Opal OS)", website: "opal.so" };
    expect(pickPage([page("1", "Opal・#1 Screen Time App")], long)).toMatchObject({ kind: "choose", pages: [{ id: "1" }] });
    expect(pickPage([page("1", "Opal", ["opal.so"])], long).kind).toBe("match");
    expect(["Forest - Focus Timer", "Quizlet", "one-sec", "Freedom | App Blocker", ": odd"].map(shortName)).toEqual(["Forest", "Quizlet", "one-sec", "Freedom", ": odd"]);
  });
  it("compares names without suffixes, accents and spaces, in any script", () => {
    expect(normalName("Café Zoé, Inc.")).toBe("cafezoe");
    expect(normalName("Дуолинго")).toBe("дуолинго");
    expect(normalName("Duolingo")).not.toBe(normalName("Duolingo English Test"));
  });
  it("merges the same Page from two searches", () => {
    expect(mergeAdvertisers([[page("1", "Opal", ["a.co"], 2)], [page("1", "Opal", ["b.co"], 5)]])).toEqual([page("1", "Opal", ["a.co", "b.co"], 5)]);
  });
  it("knows what a person still has to choose", () => {
    expect(openChoices([{ kind: "website", status: "candidate" }, { kind: "facebook_page", status: "candidate" }, { kind: "facebook_page", status: "confirmed" }])).toEqual(["website"]);
  });
});

describe("numbers about an ad", () => {
  const ad = { started_on: "2026-12-01", stops_on: null as string | null, active: true, last_seen_at: "2026-12-26T04:00:00Z" };
  it("counts the days it ran", () => {
    expect(daysRunning(ad)).toBe(26);
    expect(daysRunning({ ...ad, started_on: "2026-12-26" })).toBe(1);
    expect(daysRunning({ ...ad, active: false, stops_on: "2026-12-10" })).toBe(10);
  });
  it("says it doesn't know rather than guess", () => {
    expect(daysRunning({ ...ad, started_on: null })).toBeNull();
    expect(daysRunning({ ...ad, active: false })).toBeNull();
    // Stopped before its planned end: the real end is unknown.
    expect(daysRunning({ ...ad, active: false, stops_on: "2027-02-01" })).toBeNull();
    expect(daysRunning({ ...ad, started_on: "2027-01-05" })).toBeNull();
  });
  it("adds up reach, and keeps unknown apart from zero", () => {
    expect(totalReach({ reach_eu: 10, reach_uk: null, reach_br: 5 })).toBe(15);
    expect(totalReach({ reach_eu: 0, reach_uk: null, reach_br: null })).toBe(0);
    expect(totalReach({ reach_eu: null, reach_uk: null, reach_br: null })).toBeNull();
  });
  it("orders countries, and offers only those TikTok's library has", () => {
    expect(adCountries({ reach_by_country: { PL: 5, DE: 90, FR: null } })).toEqual(["DE", "PL", "FR"]);
    expect(tiktokLibraryCountries(["US", "PL", "DE"])).toEqual(["PL", "DE", "GB", "FR"]);
  });
  it("keeps only patterns that point to real ads", () => {
    const ads = [{ id: "x" }, { id: "y" }];
    expect(patternsOf([{ point: " Free trial ", ads: [2, 2, 9] }, { point: "Made up", ads: [7] }, { point: "", ads: [1] }], ads)).toEqual([{ point: "Free trial", ad_ids: ["y"] }]);
  });
  it("builds public links", () => {
    expect(metaAdUrl("12")).toBe("https://www.facebook.com/ads/library/?id=12");
    const u = new URL(tiktokLibraryUrl("Brain & Co", "PL", new Date("2026-12-26T00:00:00Z")));
    expect(u.searchParams.get("adv_name")).toBe("Brain & Co");
    expect(Number(u.searchParams.get("end_time")) - Number(u.searchParams.get("start_time"))).toBe(365 * 86_400_000);
  });
});
