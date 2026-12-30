import type { AccountFacts, Interest, MetaParams } from "@ma/core";

/**
 * Meta's Marketing API, as little of it as a paused draft needs.
 * https://developers.facebook.com/documentation/ads-commerce/marketing-api (read 2026-12-29)
 *
 * On purpose there is nothing here that switches on, changes or deletes anything: `create` refuses every
 * status but PAUSED, and there is no call for an existing campaign other than reading it.
 */

const TIMEOUT_MS = 60_000;
const RATE_LIMIT_CODES = [4, 17, 32, 613, 80000, 80003, 80004, 80014];
const isAccessError = (code: number) => code === 190 || code === 102 || code === 10 || (code >= 200 && code < 300);

/**
 * temporary: no clear answer, so a create call may have worked. refused: Meta said no, and nothing was made.
 */
export type MetaAdsFailure = "rate_limited" | "needs_reauth" | "temporary" | "refused";
export class MetaAdsError extends Error {
  constructor(readonly reason: MetaAdsFailure, message: string) {
    super(message);
  }
}

export interface CreatedCampaign {
  status: string;
  objective: string;
}
export interface CreatedAdSet {
  status: string;
  campaign_id: string;
  /** In the currency's smallest unit. */
  lifetime_budget: number | null;
}

export interface MetaAdsApi {
  facts(accountId: string): Promise<AccountFacts>;
  /** Searches Meta's list of interests. The login for the ad library (ads_read) is enough. */
  interests(query: string): Promise<Interest[]>;
  /** Asks Meta to check the parameters without creating anything. */
  validate(accountId: string, what: "campaigns" | "adsets", params: MetaParams): Promise<void>;
  /** The same key never creates a second object (for 7 days). */
  create(accountId: string, what: "campaigns" | "adsets", params: MetaParams, key: string): Promise<string>;
  readCampaign(id: string): Promise<CreatedCampaign>;
  readAdSet(id: string): Promise<CreatedAdSet>;
}

type GraphError = { message?: string; code?: number; error_user_title?: string; error_user_msg?: string; is_transient?: boolean };
type RawAccount = {
  name?: string; account_status?: number; currency?: string; timezone_name?: string; funding_source?: string; min_daily_budget?: number | string;
  default_dsa_payor?: string; default_dsa_beneficiary?: string;
};
type RawApp = { id: string; name?: string; object_store_urls?: Record<string, unknown>; app_install_tracked?: boolean };

export class HttpMetaAds implements MetaAdsApi {
  constructor(private readonly o: { token: string; version: string; fetch?: typeof fetch }) {}

  private async call<T>(method: "GET" | "POST", path: string, params: Record<string, unknown>, headers: Record<string, string> = {}): Promise<T> {
    const url = new URL(`https://graph.facebook.com/${this.o.version}/${path}`);
    const form = new URLSearchParams(Object.entries(params).map(([k, v]) => [k, typeof v === "string" ? v : JSON.stringify(v)]));
    if (method === "GET") url.search = form.toString();
    let res: Response;
    let body: T & { error?: GraphError };
    try {
      // The token travels in a header, so no address contains it.
      res = await (this.o.fetch ?? fetch)(url, { method, headers: { Authorization: `Bearer ${this.o.token}`, ...headers }, ...(method === "POST" ? { body: form } : {}), signal: AbortSignal.timeout(TIMEOUT_MS) });
      body = (await res.json()) as typeof body;
    } catch {
      throw new MetaAdsError("temporary", "Meta didn't answer.");
    }
    if (body.error || !res.ok) {
      const e = body.error ?? {};
      const code = e.code ?? 0;
      const message = ([e.error_user_title, e.error_user_msg].filter(Boolean).join(": ") || e.message || `HTTP ${res.status}`).replaceAll(this.o.token, "…").slice(0, 500);
      if (RATE_LIMIT_CODES.includes(code) || res.status === 429) throw new MetaAdsError("rate_limited", message);
      if (isAccessError(code)) throw new MetaAdsError("needs_reauth", message);
      if (e.is_transient || code === 1 || code === 2 || res.status >= 500) throw new MetaAdsError("temporary", message);
      throw new MetaAdsError("refused", message);
    }
    return body;
  }

  /** null if Meta doesn't let this login see it: that's worth telling, not failing over. */
  private async list<T>(path: string, fields: string): Promise<T[] | null> {
    try {
      return (await this.call<{ data?: T[] }>("GET", path, { fields, limit: "100" })).data ?? [];
    } catch (e) {
      if (e instanceof MetaAdsError && (e.reason === "needs_reauth" || e.reason === "refused")) return null;
      throw e;
    }
  }

  async facts(accountId: string): Promise<AccountFacts> {
    const a = await this.call<RawAccount>("GET", `act_${accountId}`, { fields: "name,account_status,currency,timezone_name,funding_source,min_daily_budget,default_dsa_payor,default_dsa_beneficiary" });
    const [pages, apps] = await Promise.all([
      this.list<{ id: string; name?: string }>(`act_${accountId}/promote_pages`, "id,name"),
      this.list<RawApp>(`act_${accountId}/advertisable_applications`, "id,name,object_store_urls,app_install_tracked"),
    ]);
    const min = Number(a.min_daily_budget);
    return {
      id: accountId,
      name: a.name ?? accountId,
      status: a.account_status ?? 0,
      currency: a.currency ?? "",
      timezone: a.timezone_name ?? "UTC",
      has_payment: a.funding_source ? true : null,
      min_daily_budget: a.min_daily_budget !== undefined && Number.isFinite(min) ? min : null,
      payor: a.default_dsa_payor ?? "",
      beneficiary: a.default_dsa_beneficiary ?? "",
      pages: pages?.map((p) => ({ id: p.id, name: p.name ?? p.id })) ?? null,
      apps: apps?.map((x) => ({
        id: x.id,
        name: x.name ?? x.id,
        store_ids: Object.values(x.object_store_urls ?? {}).flatMap((u) => (typeof u === "string" ? (/\/id(\d{5,15})/.exec(u)?.[1] ?? []) : [])),
        install_tracked: x.app_install_tracked ?? null,
      })) ?? null,
    };
  }

  async interests(query: string): Promise<Interest[]> {
    const { data } = await this.call<{ data?: { id: string; name?: string; audience_size_lower_bound?: number; audience_size_upper_bound?: number }[] }>("GET", "search", { type: "adinterest", q: query, limit: "8", locale: "en_US" });
    const size = (n: number | undefined) => (typeof n === "number" && n > 0 ? n : null);
    return (data ?? []).flatMap((i) => (i.id && i.name ? [{ id: String(i.id), name: i.name, low: size(i.audience_size_lower_bound), high: size(i.audience_size_upper_bound) }] : []));
  }

  private guard(params: MetaParams) {
    if (params.status !== "PAUSED") throw new Error("Only paused campaigns and ad sets may be created.");
  }

  async validate(accountId: string, what: "campaigns" | "adsets", params: MetaParams): Promise<void> {
    this.guard(params);
    await this.call("POST", `act_${accountId}/${what}`, { ...params, execution_options: ["validate_only"] });
  }

  async create(accountId: string, what: "campaigns" | "adsets", params: MetaParams, key: string): Promise<string> {
    this.guard(params);
    const { id } = await this.call<{ id?: string }>("POST", `act_${accountId}/${what}`, params, { "X-Client-Idempotent-Key": key });
    if (!id) throw new MetaAdsError("temporary", "Meta didn't return an ID.");
    return id;
  }

  async readCampaign(id: string): Promise<CreatedCampaign> {
    const c = await this.call<{ status?: string; objective?: string }>("GET", id, { fields: "status,objective" });
    return { status: c.status ?? "", objective: c.objective ?? "" };
  }

  async readAdSet(id: string): Promise<CreatedAdSet> {
    const s = await this.call<{ status?: string; campaign_id?: string; lifetime_budget?: string }>("GET", id, { fields: "status,campaign_id,lifetime_budget" });
    return { status: s.status ?? "", campaign_id: s.campaign_id ?? "", lifetime_budget: s.lifetime_budget === undefined ? null : Number(s.lifetime_budget) };
  }
}
