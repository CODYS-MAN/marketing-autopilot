"use client";
import {
  TIKTOK_BRANDED_CONTENT_URL,
  TIKTOK_MUSIC_USAGE_URL,
  TIKTOK_PRIVACY_LABELS,
  type TikTokCreatorInfo,
  type TikTokPostKind,
  type TikTokPostOptions,
  tiktokConsentText,
  tiktokOptionIssues,
} from "@ma/core";
import { useEffect, useState } from "react";
import { getTikTokCreatorInfo } from "../actions";

/**
 * "Post to TikTok" settings, built to TikTok's Content Sharing Guidelines: the creator's nickname,
 * a privacy choice with no default (from the creator's own options), interaction checkboxes that
 * start unticked and are greyed out where the creator turned them off, commercial-content
 * disclosure, and the consent line. The fields are part of the variant's review form.
 *
 * "Send as draft" needs none of them: the person makes those choices in the TikTok app.
 */
export function TikTokPanel({
  variantId,
  kind,
  initial,
  editable,
  onIssues,
}: {
  variantId: string;
  kind: TikTokPostKind;
  initial: TikTokPostOptions;
  editable: boolean;
  onIssues: (issues: string[]) => void;
}) {
  const [o, setO] = useState(initial);
  const [info, setInfo] = useState<TikTokCreatorInfo | null>(null);
  const [audited, setAudited] = useState(false);
  const draft = o.mode === "draft";
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    getTikTokCreatorInfo(variantId).then((r) => {
      if (!live) return;
      if (r.info) {
        setInfo(r.info);
        setAudited(!!r.audited);
      } else setError(r.error ?? "Couldn't reach TikTok");
    });
    return () => {
      live = false;
    };
  }, [variantId]);

  useEffect(() => {
    onIssues(o.mode === "draft" ? [] : info ? tiktokOptionIssues(o, info, { kind, audited }) : [error || "Loading the TikTok account…"]);
  }, [o, info, audited, kind, error, onIssues]);

  const set = (patch: Partial<TikTokPostOptions>) => setO((x) => ({ ...x, ...patch }));
  const branded = o.commercial && o.branded_content;
  const consent = tiktokConsentText(o);

  return (
    <fieldset className="flex flex-col gap-2.5 rounded-lg border border-zinc-200 p-3 text-sm" disabled={!editable}>
      {/* Only once the settings can be read back, so saving while they load doesn't wipe them. */}
      {(draft || info) && <input type="hidden" name="tt_present" value="1" />}
      <legend className="px-1 text-xs font-semibold text-zinc-700">Post to TikTok</legend>
      <div className="flex flex-col gap-1.5 text-xs">
        <label className="flex items-start gap-1.5">
          <input type="radio" name="tt_mode" value="direct" checked={!draft} onChange={() => set({ mode: "direct" })} />
          <span>
            <b>Post directly</b> — published for you at the scheduled time.
          </span>
        </label>
        <label className="flex items-start gap-1.5">
          <input type="radio" name="tt_mode" value="draft" checked={draft} onChange={() => set({ mode: "draft" })} />
          <span>
            <b>Send as draft</b> — goes to your TikTok inbox at the scheduled time, and you post it in the TikTok app.
          </span>
        </label>
      </div>
      {draft ? (
        <p className="help">
          You choose who can see it, comments and music in TikTok.{" "}
          {kind === "video" ? "TikTok doesn't accept a caption with a video draft, so copy it from here when you post." : "The title and description are filled in for you."}{" "}
          TikTok allows up to 5 unposted drafts per 24 hours.
        </p>
      ) : error ? (
        <p className="rounded bg-red-50 p-2 text-xs text-red-700">TikTok: {error}</p>
      ) : (
        <fieldset className="flex flex-col gap-2.5" disabled={!info}>
          {info ? (
            <div className="flex items-center gap-2">
              {info.creator_avatar_url && (
                // eslint-disable-next-line @next/next/no-img-element -- TikTok CDN avatar
                <img src={info.creator_avatar_url} alt="" className="size-7 rounded-full" />
              )}
              <span>
                Posting as <b>{info.creator_nickname}</b> <span className="text-zinc-500">@{info.creator_username}</span>
              </span>
            </div>
          ) : (
            <p className="text-xs text-zinc-500">Loading the TikTok account…</p>
          )}

          <div>
            <label className="label text-xs" htmlFor={`tt-privacy-${variantId}`}>Who can see this post</label>
            <select
              id={`tt-privacy-${variantId}`}
              name="tt_privacy"
              className="input text-sm"
              value={o.privacy_level ?? ""}
              onChange={(e) => set({ privacy_level: (e.target.value || null) as TikTokPostOptions["privacy_level"] })}
              required
            >
              <option value="" disabled>
                Choose…
              </option>
              {(info?.privacy_level_options ?? []).map((p) => {
                const locked = (!audited && p !== "SELF_ONLY") || (branded && p === "SELF_ONLY");
                return (
                  <option key={p} value={p} disabled={locked}>
                    {TIKTOK_PRIVACY_LABELS[p]}
                    {!audited && p !== "SELF_ONLY" ? " (after TikTok's audit)" : ""}
                    {branded && p === "SELF_ONLY" ? " (not for branded content)" : ""}
                  </option>
                );
              })}
            </select>
          </div>

          <div className="flex flex-wrap gap-4 text-xs">
            <span className="font-medium text-zinc-700">Allow users to</span>
            <label className={`flex items-center gap-1.5 ${info?.comment_disabled ? "opacity-50" : ""}`}>
              <input type="checkbox" name="tt_comment" checked={o.allow_comment} disabled={info?.comment_disabled} onChange={(e) => set({ allow_comment: e.target.checked })} />
              Comment
            </label>
            {kind === "video" && (
              <>
                <label className={`flex items-center gap-1.5 ${info?.duet_disabled ? "opacity-50" : ""}`}>
                  <input type="checkbox" name="tt_duet" checked={o.allow_duet} disabled={info?.duet_disabled} onChange={(e) => set({ allow_duet: e.target.checked })} />
                  Duet
                </label>
                <label className={`flex items-center gap-1.5 ${info?.stitch_disabled ? "opacity-50" : ""}`}>
                  <input type="checkbox" name="tt_stitch" checked={o.allow_stitch} disabled={info?.stitch_disabled} onChange={(e) => set({ allow_stitch: e.target.checked })} />
                  Stitch
                </label>
              </>
            )}
          </div>

          <div className="rounded-md bg-zinc-50 p-2.5 text-xs">
            <label className="flex items-center justify-between gap-2 font-medium">
              Disclose commercial content
              <input
                type="checkbox"
                name="tt_commercial"
                checked={o.commercial}
                onChange={(e) => set({ commercial: e.target.checked, ...(e.target.checked ? {} : { your_brand: false, branded_content: false }) })}
              />
            </label>
            <p className="help">Turn on if this post promotes you, a brand, a product or a service.</p>
            {o.commercial && (
              <div className="mt-2 space-y-1.5">
                <label className="flex items-start gap-1.5">
                  <input type="checkbox" name="tt_your_brand" checked={o.your_brand} onChange={(e) => set({ your_brand: e.target.checked })} />
                  <span>
                    <b>Your brand</b> — you&rsquo;re promoting yourself or your own business.
                    {o.your_brand && <span className="block text-zinc-500">Your post will be labeled &ldquo;Promotional content&rdquo;.</span>}
                  </span>
                </label>
                <label className="flex items-start gap-1.5">
                  <input
                    type="checkbox"
                    name="tt_branded"
                    checked={o.branded_content}
                    onChange={(e) => set({ branded_content: e.target.checked, ...(e.target.checked && o.privacy_level === "SELF_ONLY" ? { privacy_level: null } : {}) })}
                  />
                  <span>
                    <b>Branded content</b> — you&rsquo;re promoting another brand or a third party.
                    {o.branded_content && <span className="block text-zinc-500">Your post will be labeled &ldquo;Paid partnership&rdquo;. Branded content can&rsquo;t be private.</span>}
                  </span>
                </label>
                {!o.your_brand && !o.branded_content && <p className="text-red-600">Choose at least one to post with this turned on.</p>}
              </div>
            )}
          </div>

          <label className="flex items-center gap-1.5 text-xs">
            <input type="checkbox" name="tt_aigc" checked={o.is_aigc} onChange={(e) => set({ is_aigc: e.target.checked })} />
            Label as AI-generated content
          </label>

          <label className="flex items-start gap-1.5 text-xs">
            <input type="checkbox" name="tt_consent" checked={o.consent} onChange={(e) => set({ consent: e.target.checked })} />
            <span>
              {consent.brandedPolicy ? (
                <>
                  By posting, you agree to TikTok&rsquo;s{" "}
                  <a className="underline" href={TIKTOK_BRANDED_CONTENT_URL} target="_blank" rel="noreferrer">Branded Content Policy</a> and{" "}
                  <a className="underline" href={TIKTOK_MUSIC_USAGE_URL} target="_blank" rel="noreferrer">Music Usage Confirmation</a>.
                </>
              ) : (
                <>
                  By posting, you agree to TikTok&rsquo;s{" "}
                  <a className="underline" href={TIKTOK_MUSIC_USAGE_URL} target="_blank" rel="noreferrer">Music Usage Confirmation</a>.
                </>
              )}
            </span>
          </label>
          <p className="help">
            Sent to TikTok at the scheduled time, only after you approve. It can take a few minutes to process and appear on the profile.
            {!audited && " Until the TikTok app passes TikTok's audit, posts are \"Only me\"."}
          </p>
        </fieldset>
      )}
    </fieldset>
  );
}
