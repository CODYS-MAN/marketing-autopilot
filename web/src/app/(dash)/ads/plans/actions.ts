"use server";
import { adAccountId, type AdDraft, type AdDraftObject, type AdPlan, type AudienceIdeasRow, audienceText, draftLocked, MAX_IDEAS, MAX_PICKED, parseAppStoreLink, PLAN_COUNTRIES, PLAN_CURRENCIES, type TopAdsRow } from "@ma/core";
import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { enqueuePlan, type PlanJob } from "@/lib/ads";
import { requireBrand } from "@/lib/auth";

export type ActionResult = { ok?: string; error?: string };
type Ctx = Awaited<ReturnType<typeof requireBrand>>;

const messageOf = (e: unknown) => (e instanceof z.ZodError ? e.issues.map((i) => i.message).join("; ") : (e as Error).message);

async function run(fn: (ctx: Ctx) => Promise<string>): Promise<ActionResult> {
  try {
    const ok = await fn(await requireBrand());
    refresh();
    return { ok };
  } catch (e) {
    return { error: messageOf(e) };
  }
}

const Id = z.uuid();
const fail = (error: { message: string } | null) => {
  if (error) throw new Error(error.message);
};

async function audit(ctx: Ctx, action: string, id: string, data: Record<string, unknown> = {}) {
  await ctx.supabase.from("audit_log").insert({ action, entity: "ad_plan", entity_id: id, data });
}

const whole = (what: string, min: number, max: number) => z.coerce.number({ error: `${what}: enter a number` }).int(`${what}: enter a whole number`).min(min, `${what}: at least ${min}`).max(max, `${what}: at most ${max}`);

const AGES = "The youngest age is higher than the oldest";

const Fields = z.object({
  market: z.string().refine((c) => PLAN_COUNTRIES.includes(c), "Choose a country"),
  audience: z.string().trim().min(1, "Describe who the ads are for").max(500, "Keep the audience under 500 characters"),
  age_min: whole("Youngest age", 18, 65),
  age_max: whole("Oldest age", 18, 65),
  daily_budget: z.coerce.number({ error: "Enter the budget as a number" }).positive("The budget must be more than 0").max(1_000_000, "That budget is too high").transform((n) => Math.round(n * 100) / 100),
  currency: z.string().refine((c) => PLAN_CURRENCIES.includes(c), "Choose a currency"),
  days: whole("Days", 2, 90),
  app_store_url: z.string().trim().max(500).transform((s, c) => {
    if (!s) return null;
    if (/^https:\/\/apps\.apple\.com\//.test(s) && parseAppStoreLink(s)) return s;
    c.addIssue({ code: "custom", message: "Paste the App Store link, e.g. https://apps.apple.com/us/app/name/id123456789" });
    return z.NEVER;
  }),
  ad_account_id: z.string().trim().max(1000).transform((s, c) => {
    const id = s ? adAccountId(s) : null;
    if (s && !id) c.addIssue({ code: "custom", message: "Enter the ad account ID, the number after act= in the address of Ads Manager" });
    return id;
  }),
  earlier_results: z.string().trim().max(2000, "Keep earlier results under 2,000 characters"),
  notes: z.string().trim().max(2000, "Keep the notes under 2,000 characters"),
});
const Input = Fields.refine((v) => v.age_min <= v.age_max, AGES);

const inputOf = (form: FormData) => Input.parse(Object.fromEntries(Object.keys(Fields.shape).map((k) => [k, form.get(k) ?? ""])));

async function lockedPlan(ctx: Ctx, id: string): Promise<{ locked: boolean; draft: Pick<AdDraft, "status" | "start_on"> | null }> {
  const [draft, objects] = await Promise.all([
    ctx.supabase.from("ad_drafts").select("status, start_on").eq("plan_id", id).maybeSingle<Pick<AdDraft, "status" | "start_on">>(),
    ctx.supabase.from("ad_draft_objects").select("state").eq("plan_id", id).returns<Pick<AdDraftObject, "state">[]>(),
  ]);
  fail(draft.error ?? objects.error);
  return { locked: draftLocked(draft.data, objects.data ?? []), draft: draft.data };
}
const refuseIfLocked = async (ctx: Ctx, id: string) => {
  const r = await lockedPlan(ctx, id);
  if (r.locked) throw new Error("This plan is already in Meta Ads. Start a new plan instead.");
  return r.draft;
};

/** Queues the work after the row says so: the worker clears that mark, so it has to be there first. */
async function start(ctx: Ctx, type: PlanJob, id: string, extra: { like?: number; fresh?: boolean } = {}) {
  const undo = () => ctx.supabase.from("ad_plans").update({ running: null }).eq("id", id).eq("brand_id", ctx.brand.id);
  let queued: boolean;
  try {
    queued = await enqueuePlan(ctx, type, id, extra);
  } catch (e) {
    await undo();
    throw e;
  }
  if (!queued) {
    // The last run is just finishing and would no longer clear the mark.
    await undo();
    throw new Error("The last run is just finishing. Try again in a moment.");
  }
}

/** Without these two there is nothing to read and nothing to write about. */
async function needBasics(ctx: Ctx) {
  if (!ctx.brand.product_facts.trim()) throw new Error("Describe your product in the brand kit first.");
  const { count, error } = await ctx.supabase.from("ads_competitors").select("id", { count: "exact", head: true }).eq("brand_id", ctx.brand.id).eq("status", "confirmed");
  fail(error);
  if (!count) throw new Error("Add your competitors first, on the Competitors tab.");
}

export async function createPlan(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  let id: string;
  try {
    const ctx = await requireBrand();
    const v = inputOf(form);
    await needBasics(ctx);
    const { data, error } = await ctx.supabase.from("ad_plans").insert({ ...v, brand_id: ctx.brand.id, running: "analysis" }).select("id").single<{ id: string }>();
    fail(error);
    id = data!.id;
    await audit(ctx, "ad_plan_created", id);
    // The plan exists now: its page offers to start again if this didn't work, instead of a second plan.
    await start(ctx, "ads_plan_analysis", id).catch((e: Error) => console.error("plan not queued", e.message));
  } catch (e) {
    return { error: messageOf(e) };
  }
  redirect(`/ads/plans/${id}`);
}

export async function savePlan(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const v = inputOf(form);
    const draft = await refuseIfLocked(ctx, id);
    const old = await ctx.supabase.from("ad_plans").select("market, audience").eq("id", id).eq("brand_id", ctx.brand.id).maybeSingle<Pick<AdPlan, "market" | "audience">>();
    fail(old.error);
    if (!old.data) throw new Error("This plan no longer exists.");
    fail((await ctx.supabase.from("ad_plans").update(v).eq("id", id).eq("brand_id", ctx.brand.id)).error);
    // A setup checked before this change has the old budget in it.
    if (draft) fail((await ctx.supabase.rpc("check_ad_draft", { p_plan_id: id, p_start_on: draft.start_on })).error);
    return old.data.market !== v.market || old.data.audience !== v.audience ? "Saved. Analyse again, so the ideas fit the new audience." : "Saved";
  });
}

export async function analyseAgain(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    await refuseIfLocked(ctx, id);
    const { data, error } = await ctx.supabase.from("ad_plans").update({ running: "analysis", last_error: null }).eq("id", id).eq("brand_id", ctx.brand.id).is("running", null).select("id");
    fail(error);
    if (!data?.length) throw new Error("This plan is still being worked on.");
    await start(ctx, "ads_plan_analysis", id);
    return "Started";
  });
}

export async function chooseCampaign(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const chosen = whole("Campaign", 1, 3).parse(form.get("campaign"));
    await refuseIfLocked(ctx, id);
    const { data, error } = await ctx.supabase.from("ad_plans").update({ chosen, running: "scripts", last_error: null }).eq("id", id).eq("brand_id", ctx.brand.id).is("running", null).not("analysis", "is", null).select("id");
    fail(error);
    if (!data?.length) throw new Error("This plan is still being worked on.");
    await start(ctx, "ads_plan_scripts", id);
    await audit(ctx, "ad_plan_campaign_chosen", id, { campaign: chosen });
    return "Started";
  });
}

// ---------------------------------------------------------------------------------------------
// "Suggest ads": a list of single ads
// ---------------------------------------------------------------------------------------------

/** From the card of a suggested audience, where they came out of Meta's own list. Meta checks them again before a draft. */
const Interests = z.array(z.object({ id: z.string().regex(/^\d{5,20}$/), name: z.string().trim().min(1).max(200), low: z.number().int().nullable(), high: z.number().int().nullable() })).max(10);

const Ages = Fields.pick({ age_min: true, age_max: true }).refine((v) => v.age_min <= v.age_max, AGES);

/** One click: country and audience come from the last plan, everything else is asked for once ads are picked. A suggested audience brings its ages. */
export async function suggestAds(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  let id: string;
  try {
    const ctx = await requireBrand();
    const v = Fields.pick({ market: true, audience: true }).parse({ market: form.get("market") ?? "", audience: form.get("audience") ?? "" });
    const ages = form.has("age_min") ? Ages.parse({ age_min: form.get("age_min"), age_max: form.get("age_max") }) : null;
    const interests = form.has("interests") ? Interests.parse(JSON.parse(String(form.get("interests")))) : [];
    await needBasics(ctx);
    const [last, busy] = await Promise.all([
      ctx.supabase.from("ad_plans").select("age_min, age_max").eq("brand_id", ctx.brand.id).order("created_at", { ascending: false }).limit(1).returns<Pick<AdPlan, "age_min" | "age_max">[]>(),
      ctx.supabase.from("ad_plans").select("id").eq("brand_id", ctx.brand.id).eq("kind", "ads").eq("running", "ideas").is("ideas", null).limit(1).returns<{ id: string }[]>(),
    ]);
    fail(last.error ?? busy.error);
    if (busy.data?.length) id = busy.data[0]!.id;
    else {
      const { data, error } = await ctx.supabase.from("ad_plans").insert({ ...v, ...(ages ?? last.data?.[0]), interests, kind: "ads", brand_id: ctx.brand.id, running: "ideas" }).select("id").single<{ id: string }>();
      fail(error);
      id = data!.id;
      await audit(ctx, "ads_suggested", id);
      // As with a plan: the page of the list offers to start again if this didn't work.
      await start(ctx, "ads_plan_ideas", id, form.get("fresh") === "on" ? { fresh: true } : {}).catch((e: Error) => console.error("ads not queued", e.message));
    }
  } catch (e) {
    return { error: messageOf(e) };
  }
  redirect(`/ads/plans/${id}`);
}

/** Starts a list with versions of our own of an ad that was found for a suggested audience. */
export async function makeVersions(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  let id: string;
  try {
    const ctx = await requireBrand();
    const v = z.object({
      audience: whole("Audience", 1, 100),
      kind: z.enum(["any", "ai"]),
      watch: z.string().max(500),
      market: Fields.shape.market,
      seen: z.string().trim().max(1000, "Keep the description under 1,000 characters"),
    }).parse({ audience: form.get("audience"), kind: form.get("kind"), watch: form.get("watch"), market: form.get("market") ?? "", seen: form.get("seen") ?? "" });
    await needBasics(ctx);
    const [ideas, row] = await Promise.all([
      ctx.supabase.from("ads_audience_ideas").select("result").eq("brand_id", ctx.brand.id).maybeSingle<Pick<AudienceIdeasRow, "result">>(),
      ctx.supabase.from("ads_top_ads").select("result").eq("brand_id", ctx.brand.id).eq("audience", v.audience).eq("kind", v.kind).maybeSingle<Pick<TopAdsRow, "result">>(),
    ]);
    fail(ideas.error ?? row.error);
    const top = row.data?.result?.ads.find((a) => a.watch === v.watch);
    const a = ideas.data?.result?.audiences.find((x) => x.n === v.audience && x.name === row.data?.result?.audience);
    if (!top || !a) throw new Error("This ad is no longer in the list. Reload the page.");
    const { data, error } = await ctx.supabase.from("ad_plans").insert({
      brand_id: ctx.brand.id, kind: "ads", running: "ideas", market: v.market, audience: audienceText(a), age_min: a.age_min, age_max: a.age_max, interests: a.interests ?? [],
      top_ad: { audience: v.audience, kind: v.kind, watch: top.watch, advertiser: top.message.competitor, seen: v.seen },
    }).select("id").single<{ id: string }>();
    fail(error);
    id = data!.id;
    await audit(ctx, "ad_versions_started", id, { advertiser: top.message.competitor });
    // As with every list: its page offers to start again if this didn't work.
    await start(ctx, "ads_plan_ideas", id).catch((e: Error) => console.error("versions not queued", e.message));
  } catch (e) {
    return { error: messageOf(e) };
  }
  redirect(`/ads/plans/${id}`);
}

/** Writes the list after a failure, or variations of one ad in it. */
export async function writeIdeas(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const like = form.has("like") ? whole("Ad", 1, 1000).parse(form.get("like")) : undefined;
    await refuseIfLocked(ctx, id);
    const plan = await ctx.supabase.from("ad_plans").select("ideas").eq("id", id).eq("brand_id", ctx.brand.id).eq("kind", "ads").maybeSingle<Pick<AdPlan, "ideas">>();
    fail(plan.error);
    if (!plan.data) throw new Error("This list no longer exists.");
    if ((plan.data.ideas?.length ?? 0) >= MAX_IDEAS) throw new Error(`This list already has ${MAX_IDEAS} ads. Start a new one on the Competitors tab.`);
    if (like !== undefined && !plan.data.ideas?.some((i) => i.n === like)) throw new Error("This ad no longer exists.");
    const { data, error } = await ctx.supabase.from("ad_plans").update({ running: "ideas", last_error: null }).eq("id", id).eq("brand_id", ctx.brand.id).is("running", null).select("id");
    fail(error);
    if (!data?.length) throw new Error("Ads are already being written. Wait for them first.");
    await start(ctx, "ads_plan_ideas", id, like === undefined ? {} : { like });
    return "Started";
  });
}

const Campaign = Fields.pick({ age_min: true, age_max: true, daily_budget: true, currency: true, days: true, app_store_url: true, ad_account_id: true })
  .refine((v) => v.age_min <= v.age_max, AGES);

/** The ads that go into the campaign, and its budget. */
export async function pickAds(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const id = Id.parse(form.get("id"));
    const chosen = [...new Set(z.array(z.coerce.number().int()).parse(form.getAll("pick")))].sort((a, b) => a - b);
    if (chosen.length === 0) throw new Error("Tick at least one ad above.");
    if (chosen.length > MAX_PICKED) throw new Error(`Tick at most ${MAX_PICKED} ads: more can't be tested in one ad set.`);
    const v = Campaign.parse(Object.fromEntries(["age_min", "age_max", "daily_budget", "currency", "days", "app_store_url", "ad_account_id"].map((k) => [k, form.get(k) ?? ""])));
    const draft = await refuseIfLocked(ctx, id);
    const plan = await ctx.supabase.from("ad_plans").select("ideas, interests").eq("id", id).eq("brand_id", ctx.brand.id).eq("kind", "ads").maybeSingle<Pick<AdPlan, "ideas" | "interests">>();
    fail(plan.error);
    if (!chosen.every((n) => plan.data?.ideas?.some((i) => i.n === n))) throw new Error("One of these ads no longer exists. Reload the page.");
    const ticked = form.getAll("interest").map(String);
    const interests = (plan.data?.interests ?? []).map(({ id, name, low, high }) => ({ id, name, low, high, ...(ticked.includes(id) ? {} : { off: true }) }));
    fail((await ctx.supabase.from("ad_plans").update({ ...v, picked: chosen, interests }).eq("id", id).eq("brand_id", ctx.brand.id)).error);
    // A setup checked before this has the old ads and budget in it.
    if (draft) fail((await ctx.supabase.rpc("check_ad_draft", { p_plan_id: id, p_start_on: draft.start_on })).error);
    await audit(ctx, "ads_picked", id, { ads: chosen });
    return "Saved. The setup is below.";
  });
}

export async function deletePlan(form: FormData): Promise<void> {
  const id = Id.parse(form.get("id"));
  const ctx = await requireBrand();
  const { data, error } = await ctx.supabase.from("ad_plans").delete().eq("id", id).eq("brand_id", ctx.brand.id).select("id");
  fail(error);
  if (!data?.length) throw new Error("A plan with a draft in Meta Ads can't be deleted.");
  await audit(ctx, "ad_plan_deleted", id);
  redirect("/ads/plans");
}

/** What someone saw in the first seconds of a competitor's video. Used by the next analysis. */
export async function saveHook(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const hook = z.string().trim().max(300, "Keep it under 300 characters").parse(form.get("hook") ?? "");
    fail((await ctx.supabase.from("ads_library_ads").update({ hook }).eq("id", Id.parse(form.get("ad"))).eq("brand_id", ctx.brand.id)).error);
    return "Saved. The next analysis uses it.";
  });
}

// ---------------------------------------------------------------------------------------------
// The draft in Meta Ads
// ---------------------------------------------------------------------------------------------

export async function checkDraft(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    const v = z.object({ id: Id, start_on: z.iso.date("Choose a start date") }).parse({ id: form.get("id"), start_on: form.get("start_on") });
    if (v.start_on <= new Date().toISOString().slice(0, 10)) throw new Error("Choose a start date from tomorrow on.");
    const { data, error } = await ctx.supabase.rpc("check_ad_draft", { p_plan_id: v.id, p_start_on: v.start_on });
    fail(error);
    if (!data) throw new Error("This plan can't be checked any more: it may already be in Meta Ads.");
    return "Checking";
  });
}

/** The database makes sure that an owner approves, and that it's the setup they saw. */
export async function approveDraft(_prev: ActionResult, form: FormData): Promise<ActionResult> {
  return run(async (ctx) => {
    if (form.get("not_special") !== "on") throw new Error("Confirm that the ads aren't about one of the special topics.");
    const { data, error } = await ctx.supabase.rpc("approve_ad_draft", { p_plan_id: Id.parse(form.get("id")), p_hash: z.string().regex(/^[0-9a-f]{32}$/).parse(form.get("hash")) });
    fail(error);
    if (!data) throw new Error("The setup has changed in the meantime. Read it again, then approve it.");
    return "Approved";
  });
}
