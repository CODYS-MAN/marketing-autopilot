"use server";
import { type AdsCompetitor, type AdsIdentity, facebookPageId, type IdentityKind, MAX_COMPETITORS_AT_ONCE, normalName, parseCompetitorList, websiteHost } from "@ma/core";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { enqueueAds, isOwner } from "@/lib/ads";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };
type Ctx = Awaited<ReturnType<typeof requireBrand>>;

async function run(fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  try {
    const ok = await fn(await requireBrand());
    refresh();
    return { ok };
  } catch (e) {
    return { error: e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message };
  }
}

const Id = z.string().uuid();
const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};

async function audit(ctx: Ctx, action: string, id: string | null, data: Record<string, unknown> = {}) {
  await ctx.supabase.from("audit_log").insert({ action, entity: "ads_competitor", entity_id: id, data });
}

// ---------------------------------------------------------------------------------------------
// Settings and suggestions
// ---------------------------------------------------------------------------------------------

/** Saves the website and starts the search. */
export async function findCompetitors(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const text = z.string().trim().max(300).parse(form.get("website") ?? "");
    const website = text ? websiteHost(text) : null;
    if (text && !website) throw new Error("Enter the website as a domain, e.g. flashblock.app");
    if (!website && !ctx.brand.product_facts.trim()) throw new Error("Enter your website, or describe the product in the brand kit first.");
    fail((await ctx.supabase.from("ads_settings").upsert({ brand_id: ctx.brand.id, website, finding_competitors: true }, { onConflict: "brand_id" })).error);
    await enqueueAds(ctx, "ads_find_competitors");
    return "Searching. This takes a few minutes.";
  });
}

export async function disconnectMeta(form: FormData): Promise<void> {
  const kind = z.enum(["meta_ad_library", "meta_ads"]).parse(form.get("kind"));
  const ctx = await requireBrand();
  if (!(await isOwner(ctx))) return;
  fail((await ctx.supabase.from("ads_connections").delete().eq("brand_id", ctx.brand.id).eq("kind", kind)).error);
  await ctx.supabase.from("audit_log").insert({ action: "ads_meta_disconnected", entity: "ads_connection", data: { kind } });
  refresh();
}

// ---------------------------------------------------------------------------------------------
// The list
// ---------------------------------------------------------------------------------------------

async function addIdentity(ctx: Ctx, competitorId: string, kind: IdentityKind, external_id: string, name = "") {
  const { error } = await ctx.supabase
    .from("ads_competitor_identities")
    .upsert({ brand_id: ctx.brand.id, competitor_id: competitorId, kind, external_id, name, evidence: "Added by you.", status: "confirmed", confirmed_by: ctx.user.id }, { onConflict: "competitor_id,kind,external_id" });
  fail(error);
}

export async function addCompetitors(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const list = parseCompetitorList(z.string().max(10_000, "That list is too long").parse(form.get("list") ?? ""));
    if (list.length === 0) throw new Error("Enter at least one name or website.");
    if (list.length > MAX_COMPETITORS_AT_ONCE) throw new Error(`Add up to ${MAX_COMPETITORS_AT_ONCE} at a time.`);
    const { data, error } = await ctx.supabase.from("ads_competitors").select("id, name, input, status, ads_competitor_identities(kind, external_id, status)").eq("brand_id", ctx.brand.id)
      .returns<(Pick<AdsCompetitor, "id" | "name" | "input" | "status"> & { ads_competitor_identities: Pick<AdsIdentity, "kind" | "external_id" | "status">[] })[]>();
    fail(error);
    const existing = data ?? [];
    let added = 0;
    const known: string[] = [];
    for (const c of list) {
      const external = c.website ?? c.facebookPageId;
      const old = existing.find((e) => normalName(e.name) === normalName(c.name) || (!!external && (websiteHost(e.input) === external || e.ads_competitor_identities.some((i) => i.external_id === external && i.status === "confirmed"))));
      let id = old?.id;
      if (old?.status === "confirmed") {
        known.push(old.name);
      } else if (old) {
        // Suggested or removed earlier: that's a yes now.
        fail((await ctx.supabase.from("ads_competitors").update({ status: "confirmed", lookup: "running", lookup_error: null }).eq("id", old.id)).error);
        added++;
      } else {
        const row = await ctx.supabase.from("ads_competitors").insert({ brand_id: ctx.brand.id, name: c.name, input: c.input, lookup: "running" }).select("id").single<{ id: string }>();
        fail(row.error);
        id = row.data!.id;
        added++;
      }
      if (!id) continue;
      if (c.website) await addIdentity(ctx, id, "website", c.website);
      if (c.facebookPageId) await addIdentity(ctx, id, "facebook_page", c.facebookPageId);
      if (c.tiktokName) await addIdentity(ctx, id, "tiktok_advertiser", c.tiktokName);
      if (old?.status !== "confirmed") await enqueueAds(ctx, "ads_look_up_competitor", id);
      else if (c.facebookPageId) await enqueueAds(ctx, "ads_sync_library", id);
    }
    await audit(ctx, "ads_competitors_added", null, { count: added });
    return [added ? `Added ${added}.` : "", known.length ? `Already in the list: ${known.join(", ")}.` : ""].filter(Boolean).join(" ");
  });
}

export async function confirmCompetitor(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  const { data } = await ctx.supabase.from("ads_competitors").update({ status: "confirmed", lookup: "running", lookup_error: null }).eq("id", id).eq("brand_id", ctx.brand.id).neq("status", "confirmed").select("input").maybeSingle<{ input: string }>();
  if (data) {
    const site = websiteHost(data.input);
    if (site) await addIdentity(ctx, id, "website", site);
    await enqueueAds(ctx, "ads_look_up_competitor", id);
    await audit(ctx, "ads_competitor_confirmed", id);
  }
  refresh();
}

/** Kept in the background, so it isn't suggested again and can be brought back. */
export async function removeCompetitor(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  fail((await ctx.supabase.from("ads_competitors").update({ status: "removed" }).eq("id", id).eq("brand_id", ctx.brand.id)).error);
  await audit(ctx, "ads_competitor_removed", id);
  if (form.get("from") === "competitor") redirect("/ads");
  refresh();
}

// ---------------------------------------------------------------------------------------------
// Who is it?
// ---------------------------------------------------------------------------------------------

export async function lookUpAgain(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  fail((await ctx.supabase.from("ads_competitors").update({ lookup: "running", lookup_error: null }).eq("id", id).eq("brand_id", ctx.brand.id)).error);
  await enqueueAds(ctx, "ads_look_up_competitor", id);
  refresh();
}

const FromCandidate = z.object({ competitor_id: z.string().uuid(), kind: z.enum(["website", "facebook_page", "tiktok_advertiser"]), id: z.string().uuid().nullable() });

/** Picks one candidate (or none of them) and sets the others aside. */
export async function chooseIdentity(form: FormData): Promise<void> {
  const c = FromCandidate.parse({ competitor_id: form.get("competitor_id"), kind: form.get("kind"), id: form.get("id") });
  const ctx = await requireBrand();
  const table = () => ctx.supabase.from("ads_competitor_identities");
  if (c.id) fail((await table().update({ status: "confirmed", confirmed_by: ctx.user.id }).eq("id", c.id).eq("competitor_id", c.competitor_id).eq("kind", c.kind)).error);
  fail((await table().update({ status: "rejected" }).eq("competitor_id", c.competitor_id).eq("kind", c.kind).eq("status", "candidate")).error);
  await afterIdentityChange(ctx, c.competitor_id, c.kind);
  refresh();
}

export async function removeIdentity(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  const { data } = await ctx.supabase.from("ads_competitor_identities").update({ status: "rejected" }).eq("id", id).eq("brand_id", ctx.brand.id).select("competitor_id, kind").maybeSingle<Pick<AdsIdentity, "competitor_id" | "kind">>();
  // The refresh also deletes the ads of a Page that no longer counts.
  if (data?.kind === "facebook_page") await enqueueAds(ctx, "ads_sync_library", data.competitor_id);
  refresh();
}

export async function saveIdentity(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("competitor_id"));
    const kind = FromCandidate.shape.kind.parse(form.get("kind"));
    const text = z.string().trim().min(1, "Enter a value").max(300).parse(form.get("value") ?? "");
    const tiktok = /tiktok\.com\/@([^/?#]+)/i.exec(text)?.[1] ?? text.replace(/^@/, "");
    const value = kind === "website" ? websiteHost(text) : kind === "facebook_page" ? facebookPageId(text) : tiktok;
    if (!value) {
      throw new Error(kind === "website" ? "Enter a domain, e.g. example.com" : "Enter the Page ID, or the address of the Page in the Ad Library (it contains view_all_page_id=…).");
    }
    await addIdentity(ctx, id, kind, value);
    // A company can have several Facebook Pages, but one website and one TikTok name.
    const replaced = kind === "facebook_page" ? ["candidate"] : ["candidate", "confirmed"];
    fail((await ctx.supabase.from("ads_competitor_identities").update({ status: "rejected" }).eq("competitor_id", id).eq("kind", kind).neq("external_id", value).in("status", replaced)).error);
    await afterIdentityChange(ctx, id, kind);
    return "Saved";
  });
}

async function afterIdentityChange(ctx: Ctx, competitorId: string, kind: IdentityKind) {
  const { data } = await ctx.supabase.from("ads_competitor_identities").select("id").eq("competitor_id", competitorId).eq("kind", "facebook_page").eq("status", "confirmed").limit(1);
  const page = !!data?.length;
  if (kind === "facebook_page" && page) await enqueueAds(ctx, "ads_sync_library", competitorId);
  // The website helps to recognise the Page.
  if (kind === "website" && !page) await enqueueAds(ctx, "ads_look_up_competitor", competitorId, { page_only: true });
}

// ---------------------------------------------------------------------------------------------
// Ads
// ---------------------------------------------------------------------------------------------

export async function refreshAds(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => ((await enqueueAds(ctx, "ads_sync_library", Id.parse(form.get("id")))) ? "Refreshing…" : "Already refreshing, or waiting for Meta."));
}

const link = z
  .string()
  .trim()
  .max(2000)
  .refine((s) => !s || /^https?:\/\/[^\s]+$/i.test(s), "Enter links with https://");
const Details = z.object({ cta: z.string().trim().max(100), landing_url: link, hook: z.string().trim().max(300, "Keep the first seconds under 300 characters") });

export async function addAd(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const v = Details.extend({
      competitor_id: z.string().uuid(),
      platform: z.enum(["tiktok", "meta"]),
      text: z.string().trim().max(5000),
      link_url: link,
      format: z.enum(["image", "video", "text", "carousel"]),
      started_on: z.union([z.literal(""), z.string().date("Enter a valid date")]),
      country: z.string().trim().toUpperCase().regex(/^([A-Z]{2})?$/, "Enter the country as two letters, e.g. DE"),
    }).parse(Object.fromEntries(["competitor_id", "platform", "text", "link_url", "format", "started_on", "country", "cta", "landing_url", "hook"].map((k) => [k, form.get(k) ?? ""])));
    if (!v.text && !v.link_url) throw new Error("Enter the ad's text or a link to it.");
    if (v.started_on > new Date().toISOString().slice(0, 10)) throw new Error("The start date is in the future.");
    const { data: c } = await ctx.supabase.from("ads_competitors").select("name").eq("id", v.competitor_id).eq("brand_id", ctx.brand.id).maybeSingle<{ name: string }>();
    if (!c) throw new Error("This competitor no longer exists.");
    const { error } = await ctx.supabase.from("ads_library_ads").insert({
      brand_id: ctx.brand.id,
      competitor_id: v.competitor_id,
      provider: "manual",
      platform: v.platform,
      page_name: c.name,
      bodies: v.text ? [v.text] : [],
      placements: v.platform === "tiktok" ? ["tiktok"] : [],
      format: v.format,
      started_on: v.started_on || null,
      active: form.get("active") === "on",
      reach_by_country: v.country ? { [v.country]: null } : {},
      cta: v.cta,
      landing_url: v.landing_url,
      hook: v.hook,
      link_url: v.link_url,
    });
    fail(error);
    await enqueueAds(ctx, "ads_summarize", v.competitor_id);
    return "Added";
  });
}

export async function saveAdDetails(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const v = Details.parse({ cta: form.get("cta") ?? "", landing_url: form.get("landing_url") ?? "", hook: form.get("hook") ?? "" });
    fail((await ctx.supabase.from("ads_library_ads").update(v).eq("id", id).eq("brand_id", ctx.brand.id)).error);
    return "Saved";
  });
}

export async function deleteAd(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  const { data } = await ctx.supabase.from("ads_library_ads").delete().eq("id", id).eq("brand_id", ctx.brand.id).eq("provider", "manual").select("competitor_id").maybeSingle<{ competitor_id: string }>();
  if (data) await enqueueAds(ctx, "ads_summarize", data.competitor_id);
  refresh();
}
