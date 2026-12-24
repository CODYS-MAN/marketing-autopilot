"use client";
import { useActionState } from "react";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, makeReel } from "../actions";

function MakeReelForm({ briefId, label }: { briefId: string; label: string }) {
  const [r, action] = useActionState<ActionResult, FormData>(makeReel, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="brief_id" value={briefId} />
      <SubmitButton pendingText="Queuing…">{label}</SubmitButton>
      {r.error && <p className="text-sm text-red-600">{r.error}</p>}
      {r.ok && <p className="text-sm text-emerald-700">{r.ok}</p>}
    </form>
  );
}

/** The Reel made from a carousel's slides: the videos, or the way to get one. */
export function ReelSection(props: {
  briefId: string;
  status: "making" | "ready" | "failed" | null;
  error: string | null;
  /** The carousel itself was rejected, so only the Reel would be posted. */
  rejected: boolean;
  /** Slide numbers that ask people to swipe, which doesn't work on a Reel. */
  swipeSlides: number[];
  videos: { label: string; url: string; poster: string; seconds: number }[];
}) {
  return (
    <section className="card space-y-3">
      <div>
        <h2 className="font-semibold">Reel</h2>
        <p className="text-sm text-zinc-500">
          The same slides as a vertical video that pages through them. It&rsquo;s a separate Instagram post, with its own caption, time and stats.
        </p>
      </div>
      {props.swipeSlides.length > 0 && props.status !== "making" && (
        <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">
          Slide {props.swipeSlides.join(", ")} asks people to swipe. On a Reel, a swipe skips to someone else&rsquo;s video, so this one may do worse.
        </p>
      )}
      {props.videos.length > 0 && (
        <div className="flex gap-4 overflow-x-auto">
          {props.videos.map((v) => (
            <figure key={v.label} className="shrink-0 text-xs text-zinc-500">
              <video src={v.url} poster={v.poster} controls loop muted playsInline preload="none" className="h-96 rounded bg-black" />
              <figcaption className="mt-1">
                {v.label} · {Math.round(v.seconds)} s · no sound
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {props.status === "making" && (
        <p className="text-sm text-zinc-500">
          <Working>Making the Reel. It takes a few minutes and then appears below for review.</Working>
        </p>
      )}
      {props.status === "failed" && <p className="text-sm text-red-600">Couldn&rsquo;t make the Reel: {props.error}</p>}
      {props.rejected && props.status === null && (
        <p className="text-sm text-zinc-500">You rejected this carousel. You can still make a Reel from it: only the Reel is posted, once you approve it.</p>
      )}
      {(props.status === null || props.status === "failed") && (
        <MakeReelForm briefId={props.briefId} label={props.status === "failed" ? "Try again" : "Make a Reel from these slides"} />
      )}
    </section>
  );
}
