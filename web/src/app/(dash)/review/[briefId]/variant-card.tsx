"use client";
import { captionLimits, composeCaption, EDITABLE_STATUSES, isInTikTokInbox, parseTikTokOptions, tiktokPhotoText, tiktokPostKind, tiktokVideoTitle, type Variant } from "@ma/core";
import { useActionState, useCallback, useState } from "react";
import { keepValues } from "@/components/keep-values";
import { Working } from "@/components/spinner";
import { StatusBadge } from "@/components/status-badge";
import { SubmitButton } from "@/components/submit-button";
import {
  type ActionResult,
  approveAll,
  approveVariant,
  markDraftNotPosted,
  markDraftPosted,
  pickCandidate,
  regenerateVariant,
  rejectCandidateSet,
  rejectVariant,
  saveVariant,
  unscheduleVariant,
} from "../actions";
import { TikTokPanel } from "./tiktok-panel";

function Msg({ r }: { r: ActionResult }) {
  if (r.error) return <p className="text-xs text-red-600">{r.error}</p>;
  if (r.ok) return <p className="text-xs text-emerald-700">{r.ok}</p>;
  return null;
}

export function ApproveAllButton({ briefId, count }: { briefId: string; count: number }) {
  const [r, action] = useActionState<ActionResult, FormData>(approveAll, {});
  return (
    <form action={action} className="text-right">
      <input type="hidden" name="brief_id" value={briefId} />
      <SubmitButton className="btn-primary" pendingText="Approving…">
        Approve all locales ({count})
      </SubmitButton>
      <Msg r={r} />
    </form>
  );
}

export function PickCandidateButton({ briefId }: { briefId: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(pickCandidate, {});
  return (
    <form action={action} className="text-right">
      <input type="hidden" name="brief_id" value={briefId} />
      <SubmitButton className="btn-primary" pendingText="Picking…">
        Use this one
      </SubmitButton>
      <Msg r={r} />
    </form>
  );
}

export function RejectSetButton({ briefId, count }: { briefId: string; count: number }) {
  const [r, action] = useActionState<ActionResult, FormData>(rejectCandidateSet, {});
  return (
    <form action={action} className="text-right">
      <input type="hidden" name="brief_id" value={briefId} />
      <SubmitButton
        title={`Reject all ${count} candidates of this run`}
        pendingText="Rejecting…"
        onClick={(e) => {
          if (!confirm(`Reject all ${count} candidates of this run?`)) e.preventDefault();
        }}
      >
        None of these
      </SubmitButton>
      <Msg r={r} />
    </form>
  );
}

/** A sent draft: what to do in the TikTok app, the caption to paste, and how it ended. */
function InboxDraft({ id, video, title, text }: { id: string; video: boolean; title: string; text: string }) {
  const [postedR, posted] = useActionState<ActionResult, FormData>(markDraftPosted, {});
  const [notR, notPosted] = useActionState<ActionResult, FormData>(markDraftNotPosted, {});
  const [copied, setCopied] = useState("");
  const copy = async (what: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(`${what} copied`);
    } catch {
      setCopied("Couldn't copy: select the text and copy it by hand");
    }
  };
  return (
    <form action={posted} className="flex flex-col gap-2 rounded-lg border border-violet-200 bg-violet-50 p-3 text-sm">
      <input type="hidden" name="id" value={id} />
      <p>
        <b>The draft is in your TikTok inbox.</b> Open the TikTok app, tap the notification in your inbox,{" "}
        {video ? "paste the caption" : "check the text"} and post it.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {!video && (
          <button type="button" className="btn" onClick={() => copy("Title", title)}>
            Copy title
          </button>
        )}
        <button type="button" className="btn" onClick={() => copy(video ? "Caption" : "Description", text)}>
          {video ? "Copy caption" : "Copy description"}
        </button>
        <span className="text-xs text-zinc-600" role="status">{copied}</span>
      </div>
      <p className="help">This changes to published by itself once TikTok reports the post. You can also mark it here.</p>
      <div className="flex flex-wrap gap-2">
        <SubmitButton className="btn-primary" formAction={posted} pendingText="Saving…">
          I posted it
        </SubmitButton>
        <SubmitButton formAction={notPosted} pendingText="Saving…">
          I won&rsquo;t post it
        </SubmitButton>
      </div>
      <Msg r={postedR} />
      <Msg r={notR} />
    </form>
  );
}

export function VariantCard(props: {
  variant: Variant;
  handle: string;
  timezone: string;
  slotInput: string;
  slotLabel: string;
}) {
  const v = props.variant;
  const editable = EDITABLE_STATUSES.includes(v.status);
  const [caption, setCaption] = useState(v.caption);
  const [hashtags, setHashtags] = useState(v.hashtags.map((h) => `#${h}`).join(" "));
  const [note, setNote] = useState("");
  const [showRegen, setShowRegen] = useState(false);
  const [saveR, save, saving] = useActionState<ActionResult, FormData>(saveVariant, {});
  const [approveR, approve, approving] = useActionState<ActionResult, FormData>(approveVariant, {});
  const [regenR, regen, regening] = useActionState<ActionResult, FormData>(regenerateVariant, {});
  const [rejectR, reject] = useActionState<ActionResult, FormData>(rejectVariant, {});
  const [unschedR, unschedule] = useActionState<ActionResult, FormData>(unscheduleVariant, {});

  const tiktok = v.platform === "tiktok";
  const [ttIssues, setTtIssues] = useState<string[]>([]);
  const onTtIssues = useCallback((i: string[]) => setTtIssues(i), []);
  const limits = captionLimits(v.platform);
  const tags = hashtags.split(/[\s,]+/).filter(Boolean);
  const full = composeCaption(caption, tags);
  const length = tiktok ? full.length : [...full].length;
  const titleLength = (caption.trim().split(/\r?\n/)[0] ?? "").trim().length;
  const inInbox = isInTikTokInbox(v);
  const photoText = tiktokPhotoText(v.caption, v.hashtags);
  const photoTitle = tiktok && v.kind !== "reel";
  const busy = saving || approving || regening;

  return (
    <div className="card flex flex-col gap-3">
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="font-medium">@{props.handle}</div>
          <div className="text-xs text-zinc-500">
            {tiktok ? "TikTok" : "Instagram"} · {v.locale} · {tiktok ? (v.kind === "reel" ? "video" : "photo post") : v.kind}
          </div>
        </div>
        <StatusBadge status={v.status} inInbox={inInbox} />
      </div>

      {inInbox && (
        <InboxDraft
          id={v.id}
          video={v.kind === "reel"}
          title={photoText.title}
          text={v.kind === "reel" ? tiktokVideoTitle(v.caption, v.hashtags) : photoText.description}
        />
      )}

      {v.status === "draft" ? (
        <p className="text-sm text-zinc-500">
          <Working>Writing{v.regen_note ? ` with your note: “${v.regen_note}”` : ""}…</Working>
        </p>
      ) : (
        <form action={approve} ref={keepValues} className="flex flex-col gap-2">
          <input type="hidden" name="id" value={v.id} />
          <textarea
            name="caption"
            className="input min-h-48 text-sm"
            value={caption}
            onChange={(e) => setCaption(e.target.value)}
            disabled={!editable}
          />
          <input
            name="hashtags"
            className="input text-xs"
            value={hashtags}
            onChange={(e) => setHashtags(e.target.value)}
            disabled={!editable}
          />
          <div className={`text-xs ${length > limits.captionMaxChars || tags.length > limits.hashtagsMax || (photoTitle && titleLength > 90) ? "text-red-600" : "text-zinc-500"}`}>
            {length}/{limits.captionMaxChars} chars · {tags.length}/{limits.hashtagsMax} hashtags
            {photoTitle && ` · title (first line) ${titleLength}/90`}
          </div>
          {tiktok && (
            <TikTokPanel variantId={v.id} kind={tiktokPostKind(v.kind)} initial={parseTikTokOptions(v.platform_options)} editable={editable} onIssues={onTtIssues} />
          )}
          <div>
            <label className="label text-xs">Slot ({props.timezone})</label>
            <input type="datetime-local" name="slot" className="input text-sm" defaultValue={props.slotInput} disabled={!editable} />
            {!editable && <p className="help">{props.slotLabel}</p>}
          </div>

          {v.warnings.length > 0 && (
            <ul className="list-disc space-y-0.5 rounded bg-amber-50 py-2 pl-6 pr-2 text-xs text-amber-900">
              {v.warnings.map((w, i) => (
                <li key={i}>{w}</li>
              ))}
            </ul>
          )}
          {v.error && <p className="rounded bg-red-50 p-2 text-xs text-red-700">{v.error}</p>}
          {v.permalink && (
            <a href={v.permalink} target="_blank" rel="noreferrer" className="text-sm text-indigo-700 underline">
              View on {tiktok ? "TikTok" : "Instagram"}
            </a>
          )}

          {editable && (
            <div className="flex flex-wrap gap-2">
              <SubmitButton
                className="btn-primary"
                formAction={approve}
                disabled={regening || (tiktok && ttIssues.length > 0)}
                title={tiktok && ttIssues.length ? ttIssues.join(" ") : undefined}
                pendingText="Approving…"
              >
                {v.status === "failed" ? "Approve & retry" : "Approve"}
              </SubmitButton>
              <SubmitButton formAction={save} disabled={regening} pendingText="Saving…">
                Save edits
              </SubmitButton>
              <button type="button" className="btn" onClick={() => setShowRegen((s) => !s)} disabled={busy}>
                Regenerate…
              </button>
              {v.status !== "rejected" && (
                <SubmitButton className="btn-danger" formAction={reject} disabled={regening} pendingText="Rejecting…">
                  Reject
                </SubmitButton>
              )}
            </div>
          )}
          {(v.status === "scheduled" || v.status === "approved") && (
            <SubmitButton className="btn self-start" formAction={unschedule} pendingText="Unscheduling…">
              Unschedule & edit
            </SubmitButton>
          )}
          {tiktok && editable && ttIssues.length > 0 && <p className="text-xs text-zinc-500">To approve: {ttIssues[0]}</p>}
          <Msg r={approveR} />
          <Msg r={saveR} />
          <Msg r={rejectR} />
          <Msg r={unschedR} />
        </form>
      )}

      {showRegen && editable && (
        <form action={regen} className="flex flex-col gap-2 border-t border-zinc-100 pt-3">
          <input type="hidden" name="id" value={v.id} />
          <textarea
            name="note"
            className="input min-h-16 text-sm"
            placeholder="What should change? e.g. shorter hook, less formal, mention exam season"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <SubmitButton className="btn self-start" pendingText="Queuing…">
            Regenerate with note
          </SubmitButton>
          <Msg r={regenR} />
        </form>
      )}
    </div>
  );
}
