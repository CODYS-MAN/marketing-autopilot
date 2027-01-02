import type { AdLibraryProvider, LibraryAd } from "@ma/core";

/**
 * Made-up ads for trying the screens before Meta has confirmed anybody's identity (ADS_SAMPLE_DATA=1).
 * The dashboard marks them "Sample", and the first real refresh deletes them.
 */
const TEXTS = [
  { body: "Study smarter in 5 minutes a day. Try it free for 7 days.", title: "Start your free trial", format: "video", started: 95, active: true, reach: { DE: 41200, FR: 22100, GB: 18400 } },
  { body: "Your phone distracts you 58 times a day. Take it back.", title: "Get your focus back", format: "image", started: 40, active: true, reach: { PL: 8300, DE: 5100 } },
  { body: "50% off the yearly plan until Sunday.", title: "Save 50% today", format: "image", started: 200, active: false, ran: 9, reach: { ES: 12900, IT: 7400 } },
  { body: "Students remember more when they review a little every day.", title: "See how it works", format: "video", started: 12, active: true, reach: {} },
] as const;

const idOf = (s: string) => String(100_000_000 + [...s].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 899_999_999, 7));
const daysAgo = (n: number, now: Date) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);

const sampleAges = (n: number): LibraryAd["reach_by_age"] =>
  n ? { "18-24": { men: Math.round(n * 0.2), women: Math.round(n * 0.35), unknown: 0 }, "25-34": { men: Math.round(n * 0.12), women: Math.round(n * 0.18), unknown: 0 }, "35-44": { men: Math.round(n * 0.07), women: Math.round(n * 0.08), unknown: 0 } } : {};

export function sampleAdLibrary(now: () => Date = () => new Date()): AdLibraryProvider {
  return {
    id: "sample",
    platform: "meta",
    findAdvertisers: async (name) => ({
      ok: true,
      data: [
        { id: idOf(name), name, ads: TEXTS.length, domains: [] },
        { id: idOf(`${name}2`), name: `${name} Deals`, ads: 1, domains: [] },
      ],
    }),
    // Trying the search needs Meta: made-up "top ads" would only mislead.
    searchVideos: async () => ({ ok: true, data: [] }),
    runningAds: async () => ({ ok: true, data: [] }),
    videosOf: async () => ({ ok: true, data: [] }),
    videoFrames: async () => ({ ok: true, data: { frames: new Map(), removed: [], left: [] } }),
    listAds: async (pageIds) => ({
      ok: true,
      data: {
        incomplete: null,
        ads: pageIds.flatMap((page_id) =>
          TEXTS.map((t, i): LibraryAd => {
            const reach: Record<string, number> = { ...t.reach };
            const uk = reach.GB ?? null;
            const eu = Object.entries(reach).filter(([c]) => c !== "GB").reduce((n, [, r]) => n + r, 0);
            return {
              external_id: `sample-${page_id}-${i}`,
              platform: "meta",
              page_id,
              page_name: "Sample Page",
              bodies: [t.body],
              link_titles: [t.title],
              link_descriptions: [],
              link_captions: ["example.com"],
              format: t.format,
              placements: i % 2 ? ["instagram"] : ["facebook", "instagram"],
              languages: ["en"],
              started_on: daysAgo(t.started, now()),
              stops_on: "ran" in t ? daysAgo(t.started - t.ran, now()) : null,
              active: t.active,
              reach_eu: eu || null,
              reach_uk: uk,
              reach_br: null,
              reach_by_country: reach,
              reach_by_age: sampleAges(eu + (uk ?? 0)),
              targeting: { ages: ["18", "65+"], gender: "All" },
            };
          }),
        ),
      },
    }),
  };
}
