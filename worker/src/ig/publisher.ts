import { composeCaption, type MediaItem, type VariantKind } from "@ma/core";
import { classifyGraphError, type CreateContainerParams, type IgGraph } from "./graph";

/**
 * Instagram publish state machine for one variant.
 *
 *   check quota ──► create container(s) ──► poll status_code ──► media_publish ──► permalink
 *        │                 │ (id saved)            │ FINISHED          │
 *        └─ over limit ─► retry later              ├─ IN_PROGRESS → keep polling, then retry later (container kept)
 *                                                  ├─ EXPIRED → drop container, retry (fresh signed URLs)
 *                                                  ├─ ERROR → failed
 *                                                  └─ PUBLISHED → already live (crash after publish) → recover media id
 *
 * The function is pure orchestration: all I/O goes through `deps`, so it is
 * unit-tested against a fake Graph API.
 */

export interface PublishInput {
  variantId: string;
  kind: VariantKind;
  caption: string;
  hashtags: string[];
  media: MediaItem[];
  coverPath?: string | null;
  /** Container from a previous attempt, if any. */
  containerId: string | null;
  igUserId: string;
  token: string;
}

export interface PublishDeps {
  graph: IgGraph;
  /** Short-lived signed URL Instagram can fetch. */
  signUrl(path: string): Promise<string>;
  /** Persist (or clear) the container id as soon as it exists. */
  saveContainer(variantId: string, containerId: string | null): Promise<void>;
  sleep(ms: number): Promise<void>;
  pollIntervalMs?: number;
  /** Max status polls in one attempt before handing back a `retry`. */
  maxPolls?: number;
}

export type PublishOutcome =
  | { type: "published"; mediaId: string | null; permalink: string | null; recovered?: boolean }
  /** TikTok draft: in the creator's inbox, waiting for a person to post it. */
  | { type: "inbox" }
  | { type: "retry"; reason: string; delayMs?: number }
  | { type: "failed"; reason: string; needsReauth?: boolean };

const HOUR = 3_600_000;
/** Waits before the 2nd and 3rd try of a container creation that timed out or hit a network error. */
const CREATE_RETRY_DELAYS_MS = [5_000, 15_000];

class Outcome extends Error {
  constructor(readonly outcome: PublishOutcome) {
    super("reason" in outcome ? outcome.reason : outcome.type);
  }
}

/**
 * Create one container, retrying transient failures (timeouts, network errors, 5xx) on the spot.
 * Without this, one slow slide threw away every carousel child already created and the whole
 * post started over on the next job attempt. A timed-out request may still have created a
 * container on Instagram's side; that orphan is never published and expires after 24 hours.
 */
async function createWithRetry(deps: PublishDeps, input: PublishInput, params: CreateContainerParams): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await deps.graph.createContainer(input.igUserId, input.token, params);
    } catch (e) {
      const delay = CREATE_RETRY_DELAYS_MS[attempt];
      if (delay === undefined || classifyGraphError(e).kind !== "transient") throw e;
      await deps.sleep(delay);
    }
  }
}

async function waitForContainer(
  deps: PublishDeps,
  input: PublishInput,
  containerId: string,
  opts: { isChild?: boolean } = {},
): Promise<"FINISHED" | "PUBLISHED"> {
  const maxPolls = deps.maxPolls ?? 30;
  const interval = deps.pollIntervalMs ?? 10_000;
  for (let i = 0; i < maxPolls; i++) {
    const s = await deps.graph.getContainerStatus(containerId, input.token);
    switch (s.status_code) {
      case "FINISHED":
        return "FINISHED";
      case "PUBLISHED":
        if (opts.isChild) return "FINISHED";
        return "PUBLISHED";
      case "ERROR":
        await deps.saveContainer(input.variantId, null);
        throw new Outcome({ type: "failed", reason: `Instagram could not process the media: ${s.status ?? "ERROR"}` });
      case "EXPIRED":
        await deps.saveContainer(input.variantId, null);
        throw new Outcome({ type: "retry", reason: "Media container expired; will recreate", delayMs: 0 });
      case "IN_PROGRESS":
      default:
        if (i < maxPolls - 1) await deps.sleep(interval);
    }
  }
  throw new Outcome({ type: "retry", reason: "Media still processing", delayMs: 60_000 });
}

async function createContainer(deps: PublishDeps, input: PublishInput, caption: string): Promise<string> {
  const { signUrl } = deps;
  const first = input.media[0];
  if (!first) throw new Outcome({ type: "failed", reason: "Variant has no media" });

  if (input.kind === "image") {
    if (first.kind !== "image") throw new Outcome({ type: "failed", reason: "Image post needs an image" });
    return createWithRetry(deps, input, { image_url: await signUrl(first.path), caption });
  }

  if (input.kind === "reel") {
    if (first.kind !== "video") throw new Outcome({ type: "failed", reason: "Reel needs a video" });
    return createWithRetry(deps, input, {
      media_type: "REELS",
      video_url: await signUrl(first.path),
      cover_url: input.coverPath ? await signUrl(input.coverPath) : undefined,
      caption,
      share_to_feed: true,
    });
  }

  // Carousel: 2–10 children, each its own container, then the parent.
  if (input.media.length < 2 || input.media.length > 10) {
    throw new Outcome({ type: "failed", reason: `Carousel needs 2–10 items (has ${input.media.length})` });
  }
  const children: string[] = [];
  for (const m of input.media) {
    const id =
      m.kind === "video"
        ? await createWithRetry(deps, input, { media_type: "VIDEO", video_url: await signUrl(m.path), is_carousel_item: true })
        : await createWithRetry(deps, input, { image_url: await signUrl(m.path), is_carousel_item: true });
    children.push(id);
  }
  for (const id of children) await waitForContainer(deps, input, id, { isChild: true });
  return createWithRetry(deps, input, { media_type: "CAROUSEL", children, caption });
}

/** Find the media a container already published (we crashed between publish and recording it). */
async function recoverPublished(deps: PublishDeps, input: PublishInput, caption: string): Promise<PublishOutcome> {
  try {
    const recent = await deps.graph.listRecentMedia(input.igUserId, input.token, 10);
    // A carousel and the Reel made from it can share a caption, so the format has to match too.
    const sameFormat = (type?: string) => !type || (type === "REELS") === (input.kind === "reel");
    const match = recent.find((m) => (m.caption ?? "").trim() === caption.trim() && sameFormat(m.media_product_type));
    return { type: "published", mediaId: match?.id ?? null, permalink: match?.permalink ?? null, recovered: true };
  } catch {
    return { type: "published", mediaId: null, permalink: null, recovered: true };
  }
}

export async function publishToInstagram(input: PublishInput, deps: PublishDeps): Promise<PublishOutcome> {
  const caption = composeCaption(input.caption, input.hashtags);
  try {
    // 1. Quota (50 API-published posts per rolling 24h).
    const limit = await deps.graph.getPublishingLimit(input.igUserId, input.token);
    if (limit.quota_usage >= limit.quota_total) {
      return {
        type: "retry",
        reason: `Publishing limit reached (${limit.quota_usage}/${limit.quota_total} in 24h)`,
        delayMs: HOUR,
      };
    }

    // 2. Container (reuse from an earlier attempt when possible).
    let containerId = input.containerId;
    if (!containerId) {
      containerId = await createContainer(deps, input, caption);
      await deps.saveContainer(input.variantId, containerId);
    }

    // 3. Wait until Instagram has processed the media.
    const state = await waitForContainer(deps, input, containerId);
    if (state === "PUBLISHED") return await recoverPublished(deps, input, caption);

    // 4. Publish.
    const mediaId = await deps.graph.publish(input.igUserId, input.token, containerId);

    // 5. Permalink (best effort; the post is live either way).
    let permalink: string | null = null;
    try {
      permalink = (await deps.graph.getMedia(mediaId, input.token)).permalink ?? null;
    } catch {
      /* ignore */
    }
    return { type: "published", mediaId, permalink };
  } catch (e) {
    if (e instanceof Outcome) return e.outcome;
    const c = classifyGraphError(e);
    const msg = (e as Error).message;
    switch (c.kind) {
      case "auth":
        return { type: "failed", reason: `Instagram token rejected: ${msg}`, needsReauth: true };
      case "rate_limit":
        return { type: "retry", reason: `Rate limited: ${msg}`, delayMs: 15 * 60_000 };
      case "not_ready":
        return { type: "retry", reason: `Media not ready: ${msg}`, delayMs: 60_000 };
      case "media_fetch":
        await deps.saveContainer(input.variantId, null);
        return { type: "retry", reason: `Instagram could not fetch the media: ${msg}` };
      case "transient":
        return { type: "retry", reason: msg };
      case "permanent":
      default:
        return { type: "failed", reason: msg };
    }
  }
}
