import { type Account, BRAND_KIT_BUCKET, type Brief, canChangeMusic, formatInAccountTz, isInTikTokInbox, type MusicTrack, slidesAskingToSwipe, toLocalInputValue, type Variant, videosDeletedOn } from "@ma/core";
import { notFound } from "next/navigation";
import { AutoRefresh } from "@/components/auto-refresh";
import { Working } from "@/components/spinner";
import { requireBrand } from "@/lib/auth";
import Link from "next/link";
import { ReelSection } from "./reel-section";
import { ApproveAllButton, PickCandidateButton, RejectSetButton, VariantCard } from "./variant-card";

/** Shown where a video was, once all its posts are out. */
function VideoGone() {
  return (
    <p className="flex max-w-64 items-center rounded bg-zinc-100 p-4 text-sm text-zinc-600">
      The video was published, and deleted from storage two weeks later to save space. You can still watch it in the posts below.
    </p>
  );
}

export default async function BriefReview({ params }: PageProps<"/review/[briefId]">) {
  const { briefId } = await params;
  const { supabase } = await requireBrand();
  const { data: brief } = await supabase.from("briefs").select("*").eq("id", briefId).maybeSingle<Brief>();
  if (!brief) notFound();
  const { data: variants } = await supabase
    .from("variants")
    .select("*")
    .eq("brief_id", briefId)
    .order("locale")
    .order("kind")
    .returns<Variant[]>();
  const { data: accounts } = await supabase.from("accounts").select("*").in("id", brief.target_account_ids).returns<Account[]>();
  const byId = new Map((accounts ?? []).map((a) => [a.id, a]));

  // Playbook candidates: the other candidates of the same run, and slides per locale.
  const { data: siblings } = brief.candidate_group
    ? await supabase
        .from("briefs")
        .select("id, title, variants(status, kind)")
        .eq("candidate_group", brief.candidate_group)
        .order("created_at")
        .returns<{ id: string; title: string; variants: { status: string; kind: string }[] }[]>()
    : { data: null };
  // Is the choice between the candidates still open? A Reel left to review doesn't reopen it.
  const setWaiting = (siblings ?? []).some((s) => s.variants.some((v) => v.status === "pending_review" && v.kind !== "reel"));
  const { data: playbook } = brief.playbook_id
    ? await supabase.from("playbooks").select("id, name").eq("id", brief.playbook_id).maybeSingle()
    : { data: null };
  const { data: painPoint } = brief.pain_point_id
    ? await supabase
        .from("pain_points")
        .select("description, audiences(name)")
        .eq("id", brief.pain_point_id)
        .maybeSingle<{ description: string; audiences: { name: string } | null }>()
    : { data: null };
  const localeMedia = Object.entries(brief.locale_media ?? {}).filter(([, m]) => m.length > 0);
  const rows: { label: string | null; media: Brief["media"] }[] =
    localeMedia.length > 1 ? localeMedia.map(([locale, media]) => ({ label: locale, media })) : [{ label: null, media: brief.media }];

  // Short-lived signed URLs for previews (RLS: only the owner's folder).
  const videosGone = brief.videos_deleted_at !== null;
  const deletedOn = videosGone ? null : videosDeletedOn(variants ?? []);
  const reels = videosGone ? [] : Object.entries(brief.reel_media ?? {});
  const paths = [
    ...new Set([
      ...rows.flatMap((r) => r.media.map((m) => m.path)),
      ...(brief.cover_path ? [brief.cover_path] : []),
      ...reels.flatMap(([, r]) => [r.video, r.cover]),
    ]),
  ];
  const { data: signed } = paths.length
    ? await supabase.storage.from("media").createSignedUrls(paths, 3600)
    : { data: [] as { path: string | null; signedUrl: string }[] };
  const urlOf = (path: string) => signed?.find((x) => x.path === path)?.signedUrl ?? "";

  const list = variants ?? [];
  const makingReel = brief.reel_status === "making" && brief.status !== "failed";
  const igCarousels = brief.media_kind === "carousel" ? list.filter((v) => v.kind === "carousel" && v.platform === "instagram") : [];
  // Uploaded carousels share one video between languages.
  const videos = [...new Map(reels.map(([, r]) => [r.video, r])).values()].map((r) => ({
    path: r.video,
    label: reels.filter(([, x]) => x.video === r.video).map(([locale]) => locale).join(", "),
    url: urlOf(r.video),
    poster: urlOf(r.cover),
    seconds: r.seconds,
    track: r.track ?? null,
  }));
  // Music can be changed while a post with the Reel still waits for a decision.
  const musicOpen = brief.reel_status === "ready" && videos.length > 0 && list.some(canChangeMusic);
  const { data: tracks } = musicOpen
    ? await supabase.from("music_tracks").select("*").eq("brand_id", brief.brand_id).order("title").returns<MusicTrack[]>()
    : { data: null };
  const { data: trackUrls } = tracks?.length
    ? await supabase.storage.from(BRAND_KIT_BUCKET).createSignedUrls(tracks.map((t) => t.storage_path), 3600)
    : { data: null };
  const busy = makingReel || brief.reel_music_changing || brief.status === "generating" || list.some((v) => v.status === "draft" || (v.status === "publishing" && !isInTikTokInbox(v)));
  const pending = list.filter((v) => v.status === "pending_review").length;

  return (
    <div className="space-y-4">
      {busy && <AutoRefresh />}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          {playbook && (
            <Link href={`/playbooks/${playbook.id}`} className="text-sm text-zinc-500 hover:underline">
              ← {playbook.name}
            </Link>
          )}
          <h1 className="text-lg font-semibold">{brief.title || "Untitled brief"}</h1>
          {painPoint && (
            <p className="text-sm text-zinc-700">
              For <span className="font-medium">{painPoint.audiences?.name ?? "an audience"}</span>: {painPoint.description}
            </p>
          )}
          <p className="text-sm text-zinc-500">
            {brief.media_kind} · {list.length} variant{list.length === 1 ? "" : "s"}
            {brief.status === "generating" && (
              <>
                {" · "}
                <Working>writing captions…</Working>
              </>
            )}
          </p>
          {brief.status === "failed" && <p className="mt-1 text-sm text-red-600">Generation failed: {brief.error}</p>}
        </div>
        <div className="flex flex-wrap items-start gap-2">
          {setWaiting && <RejectSetButton briefId={brief.id} count={siblings?.length ?? 1} />}
          {pending > 0 && (setWaiting ? <PickCandidateButton briefId={brief.id} /> : <ApproveAllButton briefId={brief.id} count={pending} />)}
        </div>
      </div>

      {siblings && siblings.length > 1 && (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <span className="text-zinc-500">Candidates from this run:</span>
          {siblings.map((s, i) => (
            <Link
              key={s.id}
              href={`/review/${s.id}`}
              className={`rounded px-2 py-0.5 ${s.id === brief.id ? "bg-indigo-600 text-white" : "bg-zinc-100 hover:bg-zinc-200"}`}
            >
              {i + 1}. {s.title || "Untitled"}
            </Link>
          ))}
        </div>
      )}

      <div className="card space-y-3">
        {rows.map((row) => (
          <div key={row.label ?? "media"}>
            {row.label && <div className="mb-1 text-xs font-medium text-zinc-500">{row.label}</div>}
            <div className="flex gap-3 overflow-x-auto">
              {row.media.map((m) =>
                m.kind === "video" && videosGone ? (
                  <VideoGone key={m.path} />
                ) : m.kind === "video" ? (
                  <video key={m.path} src={urlOf(m.path)} controls className="h-64 rounded bg-black" />
                ) : (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img key={m.path} src={urlOf(m.path)} alt="" className="h-64 rounded object-cover" />
                ),
              )}
              {brief.cover_path && !row.label && (
                <figure className="shrink-0 text-center text-xs text-zinc-500">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={urlOf(brief.cover_path)} alt="Cover" className="h-64 rounded object-cover" />
                  <figcaption className="mt-1">Cover</figcaption>
                </figure>
              )}
            </div>
          </div>
        ))}
        {deletedOn && (
          <p className="text-xs text-zinc-500">
            Every video post is out. The video is deleted from storage after {deletedOn.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC" })}. To
            still post it to an account you rejected, approve it before then.
          </p>
        )}
        {brief.notes && <p className="mt-3 whitespace-pre-wrap text-sm text-zinc-600">Notes: {brief.notes}</p>}
        {brief.master && (
          <details className="mt-2 text-sm">
            <summary className="cursor-pointer text-zinc-500">English master</summary>
            <p className="mt-1 whitespace-pre-wrap">{brief.master.caption}</p>
            <p className="text-zinc-500">{brief.master.hashtags.map((h) => `#${h}`).join(" ")}</p>
          </details>
        )}
      </div>

      {videosGone && brief.media_kind === "carousel" && <VideoGone />}
      {brief.status === "ready" && !videosGone && (igCarousels.length > 0 || videos.length > 0) && (
        <ReelSection
          briefId={brief.id}
          status={brief.reel_status}
          error={brief.reel_error}
          rejected={igCarousels.every((v) => v.status === "rejected")}
          swipeSlides={slidesAskingToSwipe(brief.slides ?? [])}
          videos={videos}
          music={{
            changing: brief.reel_music_changing,
            error: brief.reel_music_error,
            someApproved: list.some((v) => v.kind === "reel" && !canChangeMusic(v)),
            tracks: tracks?.map((t) => ({
              id: t.id,
              title: t.title,
              mood: t.mood,
              start: Number(t.start_at),
              url: trackUrls?.find((u) => u.path === t.storage_path)?.signedUrl ?? "",
            })) ?? null,
          }}
        />
      )}

      {list.length === 0 && brief.status === "generating" && (
        <div className="card text-sm text-zinc-500">
          <Working>Claude is writing the captions. This page refreshes on its own.</Working>
        </div>
      )}
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        {list.map((v) => {
          const a = byId.get(v.account_id);
          const tz = a?.timezone ?? "UTC";
          return (
            <VariantCard
              key={`${v.id}-${v.updated_at}`}
              variant={v}
              handle={a?.handle ?? "?"}
              timezone={tz}
              slotInput={v.scheduled_at ? toLocalInputValue(new Date(v.scheduled_at), tz) : ""}
              slotLabel={v.scheduled_at ? formatInAccountTz(new Date(v.scheduled_at), tz) : "no slot"}
            />
          );
        })}
      </div>
    </div>
  );
}
