import { type Account, nextDraftCheck, parseTikTokOptions, tiktokPermalink, tiktokPostKind, type Variant } from "@ma/core";
import { mediaProxyUrl } from "@ma/core/media-token";
import { audit, type Db } from "./db";
import type { IgGraph } from "./ig/graph";
import { publishToInstagram, type PublishOutcome } from "./ig/publisher";
import { withLock } from "./locks";
import { log } from "./log";
import type { TikTokApi } from "./tiktok/api";
import { publishToTikTok } from "./tiktok/publisher";
import { TikTokAuthError, tiktokAccessToken } from "./tiktok/tokens";

export interface TikTokPublishConfig {
  api: TikTokApi | null;
  audited: boolean;
  dryRun: boolean;
  proxyBaseUrl?: string;
  proxySecret?: string;
}

export interface PublishHandlerDeps {
  db: Db;
  graph: IgGraph;
  mediaUrlTtlSeconds: number;
  dryRun: boolean;
  sleep(ms: number): Promise<void>;
  tiktok?: TikTokPublishConfig;
}

/** What the job loop should do with the publish job afterwards. */
export type PublishJobResult =
  | { type: "done" }
  | { type: "retry"; reason: string; delayMs?: number }
  | { type: "reschedule"; runAt: Date };

export async function handlePublishVariant(
  deps: PublishHandlerDeps,
  payload: { variant_id: string },
  ctx: { attempt: number; maxAttempts: number; now?: Date },
): Promise<PublishJobResult> {
  const { db } = deps;
  const now = ctx.now ?? new Date();
  const { data: variant, error } = await db.from("variants").select("*").eq("id", payload.variant_id).maybeSingle<Variant>();
  if (error) throw new Error(`load variant: ${error.message}`);
  if (!variant) return { type: "done" };

  // A TikTok draft that is already in the creator's inbox: only ask TikTok what became of it.
  if (variant.draft_sent_at && variant.remote_container_id && (variant.status === "publishing" || (variant.status === "published" && !variant.remote_id))) {
    return followUpDraft(deps, variant, now);
  }

  // Approval gate: only variants a human approved (→ scheduled) are published.
  if (variant.status !== "scheduled" && variant.status !== "publishing") {
    log.info("variant not scheduled; dropping publish job", { variant: variant.id, status: variant.status });
    return { type: "done" };
  }
  if (variant.status === "scheduled" && variant.scheduled_at && new Date(variant.scheduled_at) > now) {
    return { type: "reschedule", runAt: new Date(variant.scheduled_at) };
  }

  // Claim: scheduled → publishing (conditional, so a concurrent unschedule wins).
  if (variant.status === "scheduled") {
    const { data: claimed, error: claimErr } = await db
      .from("variants")
      .update({ status: "publishing", publish_attempts: variant.publish_attempts + 1, error: null })
      .eq("id", variant.id)
      .eq("status", "scheduled")
      .select("id")
      .maybeSingle();
    if (claimErr) throw new Error(`claim variant: ${claimErr.message}`);
    if (!claimed) return { type: "done" };
  }

  const { data: account } = await db.from("accounts").select("*").eq("id", variant.account_id).maybeSingle<Account>();
  let outcome: PublishOutcome;
  if (!account || account.status === "disconnected") {
    outcome = { type: "failed", reason: "Account is disconnected" };
  } else if (account.platform === "tiktok") {
    const post = () => publishTikTokVariant(deps, variant, account);
    // The whole video is held in memory while it is sent, so one at a time.
    outcome = variant.kind === "reel" ? await withLock("tiktok-video", post) : await post();
  } else if (account.platform !== "instagram") {
    outcome = { type: "failed", reason: `Publishing to ${account.platform} isn't supported` };
  } else {
    const { data: token, error: tokErr } = await db.rpc("get_account_token", { p_account_id: account.id });
    if (tokErr) throw new Error(`read token: ${tokErr.message}`);
    if (!token) {
      outcome = { type: "failed", reason: "No Instagram token stored; reconnect the account", needsReauth: true };
    } else if (deps.dryRun) {
      log.info("IG_DRY_RUN: would publish", { variant: variant.id, kind: variant.kind, account: account.handle });
      outcome = { type: "published", mediaId: `dry-run-${variant.id}`, permalink: null };
    } else {
      outcome = await publishToInstagram(
        {
          variantId: variant.id,
          kind: variant.kind,
          caption: variant.caption,
          hashtags: variant.hashtags,
          media: variant.media,
          coverPath: variant.cover_path,
          containerId: variant.remote_container_id,
          igUserId: account.remote_user_id,
          token: token as string,
        },
        {
          graph: deps.graph,
          sleep: deps.sleep,
          signUrl: async (path) => {
            const { data, error: e } = await db.storage.from("media").createSignedUrl(path, deps.mediaUrlTtlSeconds);
            if (e || !data) throw new Error(`sign media URL: ${e?.message}`);
            return data.signedUrl;
          },
          saveContainer: async (variantId, containerId) => {
            const { error: e } = await db.from("variants").update({ remote_container_id: containerId }).eq("id", variantId);
            if (e) throw new Error(`save container: ${e.message}`);
          },
        },
      );
    }
  }

  return applyOutcome(db, variant, account, outcome, ctx, now);
}

/** TikTok side of the publish job: fresh token, then the Direct Post flow. */
async function publishTikTokVariant(deps: PublishHandlerDeps, variant: Variant, account: Account): Promise<PublishOutcome> {
  const tt = deps.tiktok;
  if (!tt?.api) return { type: "failed", reason: "TikTok isn't set up on the worker (TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET)." };
  const kind = variant.kind === "reel" ? "video" : "photo";
  if (kind === "photo" && (!tt.proxyBaseUrl || !tt.proxySecret)) {
    return { type: "failed", reason: "TikTok photo posts need MEDIA_PROXY_BASE_URL and MEDIA_PROXY_SECRET on the worker." };
  }
  if (tt.dryRun) {
    log.info("TIKTOK_DRY_RUN: would publish", { variant: variant.id, kind: variant.kind, account: account.handle, options: variant.platform_options });
    return { type: "published", mediaId: `dry-run-${variant.id}`, permalink: null };
  }
  let token: string;
  try {
    token = await tiktokAccessToken(deps.db, tt.api, account);
  } catch (e) {
    if (e instanceof TikTokAuthError) return { type: "failed", reason: e.message, needsReauth: true };
    return { type: "retry", reason: (e as Error).message };
  }
  return publishToTikTok(
    {
      variantId: variant.id,
      kind: variant.kind,
      caption: variant.caption,
      hashtags: variant.hashtags,
      media: variant.media,
      handle: account.handle,
      token,
      options: parseTikTokOptions(variant.platform_options),
      publishId: variant.remote_container_id,
      audited: tt.audited,
    },
    {
      api: tt.api,
      sleep: deps.sleep,
      // TikTok pulls within an hour; two hours leaves room for a slow start.
      photoUrl: (path) => mediaProxyUrl(tt.proxyBaseUrl!, path, new Date(Date.now() + 2 * 3_600_000), tt.proxySecret!),
      download: async (path) => {
        const { data, error } = await deps.db.storage.from("media").download(path);
        if (error || !data) throw new Error(`download ${path}: ${error?.message ?? "no data"}`);
        return { bytes: new Uint8Array(await data.arrayBuffer()), mime: data.type };
      },
      savePublishId: async (variantId, publishId) => {
        const { error } = await deps.db.from("variants").update({ remote_container_id: publishId }).eq("id", variantId);
        if (error) throw new Error(`save TikTok publish id: ${error.message}`);
      },
    },
  );
}

/**
 * A sent draft: has the person posted it in the TikTok app? Problems reaching TikTok never change
 * the post (it may well be live already); it is just asked again later.
 */
async function followUpDraft(deps: PublishHandlerDeps, variant: Variant, now: Date): Promise<PublishJobResult> {
  const { db } = deps;
  const next = nextDraftCheck(new Date(variant.draft_sent_at!), now);
  if (!next) return { type: "done" };
  const later: PublishJobResult = { type: "reschedule", runAt: next };
  const api = deps.tiktok?.api;
  const { data: account } = await db.from("accounts").select("*").eq("id", variant.account_id).maybeSingle<Account>();
  if (!api || !account || account.status === "disconnected") return later;

  let s;
  try {
    s = await api.status(await tiktokAccessToken(db, api, account), variant.remote_container_id!);
  } catch (e) {
    log.warn("couldn't check TikTok draft", { variant: variant.id, error: (e as Error).message });
    return later;
  }
  if (s.status === "PUBLISH_COMPLETE") {
    // TikTok gives the post id only for public posts, and only after its own checks.
    const id = s.post_ids[0] ?? null;
    if (variant.status === "publishing" || id) {
      const { error } = await db
        .from("variants")
        .update({
          status: "published",
          published_at: variant.published_at ?? now.toISOString(),
          remote_id: id,
          permalink: id ? tiktokPermalink(account.handle, tiktokPostKind(variant.kind), id) : null,
          error: null,
        })
        .eq("id", variant.id)
        .eq("status", variant.status);
      if (error) throw new Error(`save posted draft: ${error.message}`);
      if (variant.status === "publishing") {
        await audit(db, { owner_id: variant.owner_id, action: "variant_published", entity: "variant", entity_id: variant.id, data: { remote_id: id, from_draft: true } });
      }
    }
    return id ? { type: "done" } : later;
  }
  if (s.status === "FAILED" && variant.status === "publishing") {
    const reason = `The TikTok draft wasn't posted (${s.fail_reason ?? "unknown reason"}). Approve it again to send a new draft.`;
    const { error } = await db
      .from("variants")
      .update({ status: "failed", error: reason, remote_container_id: null, draft_sent_at: null })
      .eq("id", variant.id)
      .eq("status", "publishing");
    if (error) throw new Error(`save failed draft: ${error.message}`);
    await audit(db, { owner_id: variant.owner_id, action: "variant_publish_failed", entity: "variant", entity_id: variant.id, data: { reason } });
    return { type: "done" };
  }
  return later;
}

async function applyOutcome(
  db: Db,
  variant: Variant,
  account: Account | null,
  outcome: PublishOutcome,
  ctx: { attempt: number; maxAttempts: number },
  now: Date,
): Promise<PublishJobResult> {
  if (outcome.type === "inbox") {
    // Not published: a person still has to post it. Stays `publishing`, shown as "in TikTok inbox".
    const { error } = await db.from("variants").update({ draft_sent_at: now.toISOString(), error: null }).eq("id", variant.id);
    if (error) throw new Error(`save sent draft: ${error.message}`);
    await audit(db, { owner_id: variant.owner_id, action: "variant_draft_sent", entity: "variant", entity_id: variant.id, data: {} });
    return { type: "reschedule", runAt: nextDraftCheck(now, now)! };
  }
  if (outcome.type === "published") {
    await db
      .from("variants")
      .update({
        status: "published",
        remote_id: outcome.mediaId,
        permalink: outcome.permalink,
        published_at: new Date().toISOString(),
        error: null,
        warnings: outcome.recovered
          ? [...variant.warnings, "Published on a previous attempt; media id recovered by caption match."]
          : variant.warnings,
      })
      .eq("id", variant.id);
    await audit(db, {
      owner_id: variant.owner_id,
      action: "variant_published",
      entity: "variant",
      entity_id: variant.id,
      data: { remote_id: outcome.mediaId, permalink: outcome.permalink },
    });
    return { type: "done" };
  }

  const finalAttempt = ctx.attempt >= ctx.maxAttempts;
  if (outcome.type === "retry" && !finalAttempt) {
    // Back to scheduled so the dashboard shows it is waiting; the job loop re-queues with backoff.
    await db.from("variants").update({ status: "scheduled", error: `Retrying: ${outcome.reason}` }).eq("id", variant.id);
    return { type: "retry", reason: outcome.reason, delayMs: outcome.delayMs };
  }

  const reason = outcome.type === "retry" ? `Gave up after ${ctx.attempt} attempts: ${outcome.reason}` : outcome.reason;
  await db.from("variants").update({ status: "failed", error: reason }).eq("id", variant.id);
  if (outcome.type === "failed" && outcome.needsReauth && account) {
    await db.from("accounts").update({ status: "needs_reauth", last_error: reason }).eq("id", account.id);
  }
  await audit(db, { owner_id: variant.owner_id, action: "variant_publish_failed", entity: "variant", entity_id: variant.id, data: { reason } });
  return { type: "done" };
}
