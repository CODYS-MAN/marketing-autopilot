"use client";
import { MOOD_LABELS, type MusicMood } from "@ma/core";
import Link from "next/link";
import { useActionState, useState } from "react";
import { Working } from "@/components/spinner";
import { SubmitButton } from "@/components/submit-button";
import { type ActionResult, changeReelMusic, makeReel } from "../actions";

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

interface Music {
  changing: boolean;
  error: string | null;
  /** Some posts with this Reel are approved or out, and keep their sound. */
  someApproved: boolean;
  /** The brand kit's tracks; null when the music can't be changed any more. */
  tracks: { id: string; title: string; mood: MusicMood; start: number; url: string }[] | null;
}

const COMPOSED = "composed";

/** Claude writes new music for the Reel, to its slides and page turns. */
function ComposeForm({ briefId, again }: { briefId: string; again: boolean }) {
  const [r, action] = useActionState<ActionResult, FormData>(changeReelMusic, {});
  return (
    <form action={action} className="flex flex-wrap items-center gap-3">
      <input type="hidden" name="brief_id" value={briefId} />
      <input type="hidden" name="compose" value="1" />
      <SubmitButton className="btn" pendingText="Queuing…">
        {again ? "Compose another" : "Compose with Claude"}
      </SubmitButton>
      <span className="text-sm text-zinc-500">Claude writes music that follows the slides. It takes about a minute.</span>
      {r.error && <p className="text-sm text-red-600">{r.error}</p>}
    </form>
  );
}

function MusicForm({ briefId, current, music }: { briefId: string; current: string; music: Music }) {
  const [r, action] = useActionState<ActionResult, FormData>(changeReelMusic, {});
  const [picked, setPicked] = useState(current);
  if (music.changing) {
    return (
      <p className="text-sm text-zinc-500">
        <Working>Changing the music. A track takes a few seconds, music from Claude about a minute.</Working>
      </p>
    );
  }
  if (!music.tracks) return null;
  if (music.tracks.length === 0 && !current) {
    return (
      <div className="space-y-2">
        <ComposeForm briefId={briefId} again={false} />
        {music.error && <p className="text-sm text-red-600">Couldn&rsquo;t change the music: {music.error}</p>}
        <p className="text-sm text-zinc-500">
          Or add your own tracks in <Link href="/brand?tab=music" className="underline">Brand kit → Music</Link>.
        </p>
      </div>
    );
  }
  const track = music.tracks.find((t) => t.id === picked);
  return (
    <div className="space-y-2">
      <form action={action} className="space-y-2">
        <input type="hidden" name="brief_id" value={briefId} />
        <input type="hidden" name="track_id" value={picked} />
        <div className="flex flex-wrap items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            Music
            <select className="input !w-auto" value={picked} onChange={(e) => setPicked(e.target.value)}>
              <option value="">No music</option>
              {current && !music.tracks.some((t) => t.id === current) && (
                <option value={current}>{current === COMPOSED ? "Composed by Claude" : "Current track (removed from the brand kit)"}</option>
              )}
              {music.tracks.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title} · {MOOD_LABELS[t.mood]}
                </option>
              ))}
            </select>
          </label>
          {/* Starts where the Reel would. */}
          {track?.url && <audio key={track.id} src={`${track.url}#t=${track.start}`} controls preload="none" className="h-9 max-w-full" />}
          <SubmitButton disabled={picked === current} pendingText="Queuing…">
            Change music
          </SubmitButton>
        </div>
        {(r.error ?? music.error) && <p className="text-sm text-red-600">{r.error ?? `Couldn\u2019t change the music: ${music.error}`}</p>}
      </form>
      <ComposeForm briefId={briefId} again={current === COMPOSED} />
      {music.someApproved && <p className="text-xs text-zinc-500">Posts you already approved keep the music they have.</p>}
    </div>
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
  videos: { path: string; label: string; url: string; poster: string; seconds: number; track: { id: string | null; title: string } | null }[];
  music: Music;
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
              <video src={v.url} poster={v.poster} controls loop playsInline preload="none" className="h-96 rounded bg-black" />
              <figcaption className="mt-1">
                {v.label} · {Math.round(v.seconds)} s · {v.track ? `music: ${v.track.title}${v.track.id ? "" : " (composed by Claude)"}` : "no sound"}
              </figcaption>
            </figure>
          ))}
        </div>
      )}
      {props.videos.length > 0 && props.status === "ready" && (
        <MusicForm key={props.videos[0]!.path} briefId={props.briefId} current={props.videos[0]!.track ? (props.videos[0]!.track.id ?? COMPOSED) : ""} music={props.music} />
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
