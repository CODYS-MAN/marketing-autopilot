import { formatInTimeZone, fromZonedTime } from "date-fns-tz";
import { parseAppStoreLink } from "../research/app-store";
import { pickedIdeas } from "./ideas";
import { usedInterests } from "./interests";
import { type AdPlan, hasMoney, planBudget, type PlanScripts } from "./types";

/** Step 4: the setup of one paused campaign for iPhone app installs, and what is sent to Meta for it. */

export type CheckState = "ok" | "missing" | "unknown";
export interface DraftCheck {
  key: string;
  state: CheckState;
  title: string;
  detail: string;
  /** What to do about it; empty when it's fine. */
  fix: string;
}

export interface AdSetup {
  account: { id: string; name: string; timezone: string };
  app: { application_id: string; name: string; store_url: string };
  campaign: string;
  currency: string;
  /** In whole units of the currency. */
  total_budget: number;
  ad_sets: { name: string; idea: string; budget: number }[];
  /** With the offset of the account's timezone. */
  start_time: string;
  end_time: string;
  country: string;
  age_min: number;
  age_max: number;
  min_ios: string;
  /** Shown only to people with at least one of these. Missing = no such limit. */
  interests?: { id: string; name: string }[];
  /** Only for the EU: who pays for the ads, and for whom they are. */
  payer: { payor: string; beneficiary: string } | null;
  /** The texts next to the videos, to add with them. Not sent to Meta. A plan with campaigns has one, without a title. */
  ads: { title: string; copy: PlanScripts["copy"] }[];
  link: string;
}

export interface AdDraft {
  plan_id: string;
  brand_id: string;
  status: "checking" | "blocked" | "ready" | "approved" | "created" | "failed";
  start_on: string;
  checks: DraftCheck[];
  checked_at: string | null;
  setup: AdSetup | null;
  setup_hash: string | null;
  approved_hash: string | null;
  approved_at: string | null;
  last_error: string | null;
}

export interface AdDraftObject {
  id: string;
  plan_id: string;
  brand_id: string;
  kind: "campaign" | "adset";
  position: number;
  name: string;
  state: "planned" | "sent" | "created" | "refused";
  external_id: string | null;
  sent_at: string | null;
}

/** Currencies without a smaller unit in Meta's API (developers.facebook.com → Currency codes, read 2026-12-29). */
const WHOLE_UNITS = ["CLP", "COP", "CRC", "HUF", "ISK", "IDR", "JPY", "KRW", "PYG", "TWD", "VND"];
export const minorUnits = (currency: string) => (WHOLE_UNITS.includes(currency) ? 1 : 100);

const EU = "AT BE BG CY CZ DE DK EE ES FI FR GR HR HU IE IT LT LU LV MT NL PL PT RO SE SI SK".split(" ");
export const needsPayer = (country: string) => EU.includes(country);

/** Budgets of the ad sets. Rounded down, so together they never go over the plan's budget. */
export function splitBudget(total: number, currency: string, shares: number[]): number[] {
  const unit = minorUnits(currency);
  return shares.map((s) => Math.floor((Math.round(total * unit) * s) / 100) / unit);
}

/** Campaigns for iPhone apps reach iOS 14 and newer; below the app's own minimum nobody can install it. */
export function minIos(version: string | null | undefined): string {
  const [major = 0, minor = 0] = (version ?? "").split(".").map(Number);
  return major >= 14 ? `${major}.${Number.isFinite(minor) ? minor : 0}` : "14.0";
}

/** What goes into the campaign, whichever way the plan came to it. Null if nothing is chosen yet. */
export function planContent(plan: AdPlan): { name: string; ad_sets: { name: string; idea: string; share: number }[]; ads: AdSetup["ads"] } | null {
  if (plan.kind === "ads") {
    const picked = pickedIdeas(plan);
    // One ad set: a small budget split between several teaches Meta nothing about any of them.
    return picked.length ? { name: "Ad test", ad_sets: [{ name: "All ads", idea: `For the ads you picked: ${picked.map((i) => i.title).join(", ")}`, share: 100 }], ads: picked.map((i) => ({ title: i.title, copy: i.copy })) } : null;
  }
  const s = plan.scripts;
  const c = s ? plan.analysis?.campaigns[s.campaign - 1] : undefined;
  return s && c ? { name: c.name, ad_sets: c.ad_sets, ads: [{ title: "", copy: s.copy }] } : null;
}

export const campaignName = (brand: string, c: { name: string }, plan: Pick<AdPlan, "market" | "id">) => `${brand} | ${c.name} | ${plan.market} | ${plan.id.slice(0, 8)}`.slice(0, 200);

export type HandSetup = Pick<AdSetup, "campaign" | "currency" | "total_budget" | "ad_sets" | "country" | "age_min" | "age_max" | "interests" | "ads" | "link"> & Partial<Pick<AdSetup, "account" | "app" | "start_time" | "end_time" | "payer" | "min_ios">> & { days: number };

/** The part of the setup that is known without asking Meta. Null while the plan has no ads or no budget. */
export function setupFromPlan({ brand, plan }: { brand: string; plan: AdPlan }): HandSetup | null {
  const content = planContent(plan);
  if (!content || !hasMoney(plan)) return null;
  const total = planBudget(plan);
  const budgets = splitBudget(total, plan.currency, content.ad_sets.map((s) => s.share));
  const interests = usedInterests(plan.interests).map(({ id, name }) => ({ id, name }));
  return {
    campaign: campaignName(brand, content, plan),
    currency: plan.currency,
    total_budget: total,
    ad_sets: content.ad_sets.map((s, i) => ({ name: s.name, idea: s.idea, budget: budgets[i]! })),
    country: plan.market,
    age_min: plan.age_min,
    age_max: plan.age_max,
    ...(interests.length ? { interests } : {}),
    ads: content.ads,
    link: plan.app_store_url ?? "",
    days: plan.days,
  };
}

/** The setup as rows, in the words of Ads Manager: shown before an approval, and to enter by hand. */
export function setupRows(s: HandSetup | (AdSetup & { days: number })): { label: string; value: string }[] {
  const money = (n: number) => `${n.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${s.currency}`;
  const country = new Intl.DisplayNames("en", { type: "region" }).of(s.country) ?? s.country;
  const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
  return [
    ...(s.account ? [{ label: "Ad account", value: `${s.account.name} (${s.account.id})` }] : []),
    { label: "Objective", value: "App promotion, iOS 14+ campaign" },
    { label: "App", value: s.app ? `${s.app.name} (Meta app ${s.app.application_id})` : "Your app, as registered with Meta" },
    { label: "Campaign name", value: s.campaign },
    { label: "Special ad category", value: "None" },
    { label: "Budget", value: `${money(s.total_budget)} at most, as lifetime budgets of the ad sets` },
    ...s.ad_sets.map((a, i) => ({ label: `Ad set ${i + 1}`, value: `${a.name}: ${money(a.budget)}. ${a.idea}` })),
    { label: "Schedule", value: s.start_time && s.end_time ? `${when(s.start_time)} to ${when(s.end_time)} (${s.account?.timezone ?? "account time"})` : `${s.days} days, with an end date` },
    { label: "Optimise for", value: "App installs, highest volume, no bid cap" },
    { label: "Audience", value: `${country}, aged ${s.age_min} to ${s.age_max}${s.age_max === 65 ? "+" : ""}, ${s.interests?.length ? `with at least one of the interests below. Turn Advantage+ audience off, so the ages and interests are kept` : "no other limits. Turn Advantage+ audience off, so the ages are kept"}` },
    ...(s.interests?.length ? [{ label: "Interests", value: s.interests.map((i) => i.name).join(", ") }] : []),
    { label: "Devices", value: `iPhone and iPad, iOS ${s.min_ios ?? "14.0 or your app's minimum"} and newer` },
    { label: "Placements", value: "Advantage+ (Meta chooses)" },
    ...(s.payer ? [{ label: "Payer and beneficiary", value: `${s.payer.payor} / ${s.payer.beneficiary}` }] : needsPayer(s.country) ? [{ label: "Payer and beneficiary", value: "Required in the EU: your company's name" }] : []),
    ...s.ads.flatMap(({ title, copy }, i) => [
      ...(title ? [{ label: `Ad ${i + 1}`, value: title }] : []),
      { label: "Primary text", value: copy.primary_text },
      { label: "Headline", value: copy.headline },
      ...(copy.description ? [{ label: "Description", value: copy.description }] : []),
    ]),
    { label: "Button", value: "Install now" },
    { label: "Link", value: s.link || "Your App Store link" },
    { label: "Status", value: "Paused" },
  ];
}

/** The only status this app ever sends. */
export const PAUSED = "PAUSED" as const;
export type MetaParams = Record<string, unknown> & { status: typeof PAUSED };

/**
 * Parameters for Meta's Marketing API (v27.0, read 2026-12-29). iPhone install campaigns use
 * is_skadnetwork_attribution on the campaign and campaign_attribution on every ad set.
 */
export function campaignParams(s: AdSetup): MetaParams {
  return {
    name: s.campaign,
    objective: "OUTCOME_APP_PROMOTION",
    buying_type: "AUCTION",
    special_ad_categories: [],
    is_skadnetwork_attribution: true,
    promoted_object: { application_id: s.app.application_id, object_store_url: s.app.store_url },
    // Every ad set keeps its own budget.
    is_adset_budget_sharing_enabled: false,
    status: PAUSED,
  };
}

export function adSetParams(s: AdSetup, index: number, campaignId: string): MetaParams {
  const set = s.ad_sets[index]!;
  return {
    name: set.name,
    campaign_id: campaignId,
    lifetime_budget: Math.round(set.budget * minorUnits(s.currency)),
    start_time: s.start_time,
    end_time: s.end_time,
    billing_event: "IMPRESSIONS",
    optimization_goal: "APP_INSTALLS",
    bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    campaign_attribution: "AEM",
    promoted_object: { application_id: s.app.application_id, object_store_url: s.app.store_url },
    targeting: {
      geo_locations: { countries: [s.country] },
      age_min: s.age_min,
      age_max: s.age_max,
      user_os: [`iOS_ver_${s.min_ios}_and_above`],
      // One entry with several interests: any of them is enough.
      ...(s.interests?.length ? { flexible_spec: [{ interests: s.interests.map(({ id, name }) => ({ id, name })) }] } : {}),
      targeting_automation: { advantage_audience: 0 },
    },
    ...(s.payer ? { dsa_payor: s.payer.payor, dsa_beneficiary: s.payer.beneficiary } : {}),
    status: PAUSED,
  };
}

export const adsManagerUrl = (accountId: string, campaignId: string) =>
  `https://adsmanager.facebook.com/adsmanager/manage/campaigns?${new URLSearchParams({ act: accountId, selected_campaign_ids: campaignId })}`;

/** What has to be true before install ads can run, for people who enter everything by hand. */
export const READINESS: DraftCheck[] = [
  {
    key: "app",
    state: "unknown",
    title: "Your app is registered with Meta",
    detail: "Install ads need an app at developers.facebook.com that knows your App Store link and is connected to your ad account.",
    fix: "At developers.facebook.com, create an app, add the iOS platform with your bundle ID and App Store link, and add your ad account under App settings → Advanced.",
  },
  {
    key: "tracking",
    state: "unknown",
    title: "Meta can see installs",
    detail: "Without this, Meta can't look for people who install, and you can't see what an install costs.",
    fix: "Build Meta's SDK for iOS (version 8 or newer) or a measurement partner into your app, release that version, and check in Events Manager that installs arrive.",
  },
  {
    key: "page",
    state: "unknown",
    title: "A Facebook Page is connected",
    detail: "Every ad is shown in the name of a Page.",
    fix: "Create a Facebook Page and add it to the same business portfolio as your ad account.",
  },
];

// ---------------------------------------------------------------------------------------------
// Checking the ad account
// ---------------------------------------------------------------------------------------------

/** What Meta says about the account. null = it didn't let us look. */
export interface AccountFacts {
  id: string;
  name: string;
  status: number;
  currency: string;
  timezone: string;
  has_payment: boolean | null;
  /** In the currency's smallest unit. */
  min_daily_budget: number | null;
  payor: string;
  beneficiary: string;
  pages: { id: string; name: string }[] | null;
  apps: { id: string; name: string; store_ids: string[]; install_tracked: boolean | null }[] | null;
}

const [APP, TRACKING, PAGE] = READINESS as [DraftCheck, DraftCheck, DraftCheck];

const addDays = (ymd: string, days: number) => new Date(Date.parse(`${ymd}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

/** Midnight in the account's timezone, the way Meta wants it. */
const midnight = (ymd: string, tz: string) => formatInTimeZone(fromZonedTime(`${ymd}T00:00:00`, tz), tz, "yyyy-MM-dd'T'HH:mm:ssXXX");

/**
 * Is everything in place for iPhone install ads? The setup exists only if nothing is missing: another
 * kind of campaign (traffic, say) is never built instead.
 */
export function checkAccount(o: { plan: AdPlan; hand: HandSetup; start_on: string; facts: AccountFacts; min_os: string | null; now: Date }): { checks: DraftCheck[]; setup: AdSetup | null } {
  const { plan, hand, facts: f } = o;
  const { currency, days } = hand;
  const checks: DraftCheck[] = [];
  const add = (key: string, state: CheckState, title: string, detail: string, fix = "") => checks.push({ key, state, title, detail, fix: state === "ok" ? "" : fix });

  add("account", f.status === 1 ? "ok" : "missing", "Your ad account is active", f.status === 1 ? `${f.name} (${f.id})` : "Meta says this account can't run ads right now.", "Open the account in Ads Manager and follow what Meta asks for there.");
  add("currency", f.currency === currency ? "ok" : "missing", "Your budget is in the account's currency", f.currency === currency ? currency : `Your plan is in ${currency}, the account in ${f.currency}.`, `Change the budget and currency of this plan to ${f.currency}.`);
  if (f.has_payment !== true) add("payment", "unknown", "A payment method is set", "Meta doesn't show one for this account. The draft can still be created, but ads won't run without it.", "Check it in Ads Manager under Billing.");

  const link = plan.app_store_url ? parseAppStoreLink(plan.app_store_url) : null;
  const app = link ? f.apps?.find((a) => a.store_ids.includes(link.app_id)) : undefined;
  if (!link) add("app", "missing", APP.title, "This plan has no App Store link.", "Add your App Store link to the plan.");
  else if (app) add("app", "ok", APP.title, `${app.name} (${app.id})`);
  else add("app", "missing", APP.title, f.apps === null ? "Meta didn't let us look at your apps." : "None of the apps connected to this ad account has your App Store link.", APP.fix);
  if (app) add("tracking", app.install_tracked === null ? "unknown" : app.install_tracked ? "ok" : "missing", TRACKING.title, app.install_tracked === null ? "Meta didn't say." : app.install_tracked ? "Meta receives installs of this app." : "Meta says installs of this app aren't tracked.", TRACKING.fix);
  else add("tracking", "missing", TRACKING.title, "This can only be checked once the app is registered.", TRACKING.fix);
  add("page", f.pages === null ? "unknown" : f.pages.length ? "ok" : "missing", PAGE.title, f.pages === null ? "Meta didn't let us look." : f.pages.length ? f.pages.slice(0, 3).map((p) => p.name).join(", ") : "This account has no Page to advertise with.", PAGE.fix);

  if (f.min_daily_budget !== null && f.currency === currency) {
    const min = f.min_daily_budget / minorUnits(currency);
    const low = hand.ad_sets.filter((s) => s.budget / days < min);
    add("budget", low.length ? "missing" : "ok", "The budget is above Meta's minimum", low.length ? `${low.map((s) => s.name).join(" and ")} would get less than ${min} ${currency} a day.` : `At least ${min} ${currency} a day for each ad set.`, hand.ad_sets.length > 1 ? "Raise the daily budget, or choose a campaign with fewer ad sets." : "Raise the daily budget.");
  }
  const start = midnight(o.start_on, f.timezone);
  const later = new Date(start) > o.now;
  add("start", later ? "ok" : "missing", "The start date is in the future", o.start_on, "Choose a later start date.");
  const payer = f.payor && f.beneficiary ? { payor: f.payor, beneficiary: f.beneficiary } : null;
  if (needsPayer(plan.market)) add("payer", payer ? "ok" : "missing", "The EU's payer and beneficiary are set", payer ? `${payer.payor} / ${payer.beneficiary}` : "Ads in the EU must say who pays for them.", "Set the default payer and beneficiary in the ad account's settings in Ads Manager.");

  if (checks.some((c) => c.state === "missing") || !app || !link) return { checks, setup: null };
  const { days: _days, ...rest } = hand;
  return {
    checks,
    setup: {
      ...rest,
      account: { id: f.id, name: f.name, timezone: f.timezone },
      app: { application_id: app.id, name: app.name, store_url: plan.app_store_url! },
      start_time: start,
      end_time: midnight(addDays(o.start_on, days), f.timezone),
      min_ios: minIos(o.min_os),
      payer: needsPayer(plan.market) ? payer : null,
    },
  };
}
