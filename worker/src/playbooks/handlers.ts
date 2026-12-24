import { randomUUID } from "node:crypto";
import {
  type Account,
  type Brand,
  type Brief,
  type CandidateTopic,
  carouselDocuments,
  coveredPainPoints,
  type GlossaryTermRow,
  glossaryForLocale,
  hasVisualKit,
  isMasterLocale,
  type MediaItem,
  noPainPointsReason,
  type Playbook,
  type PlaybookMedia,
  playbookDueDate,
  type RunStep,
  type Slide,
  type SlideIssue,
  type TemplateBuildOutput,
  type TemplateStep,
} from "@ma/core";
import type { StructuredStream } from "../claude";
import { imageBlock } from "../claude";
import { audit, type Db } from "../db";
import { PermanentJobError } from "../generation";
import type { ReportProgress } from "../jobs";
import { log } from "../log";
import type { RenderedSlide, SlideRenderer } from "../render/renderer";
import { buildTemplate, type DesignerModels, type ImageRef, refineTemplate, transcreateSlides, writeCandidates } from "./designer";
import { kitImagesForClaude, kitRenderContext, loadKit } from "./kit";

export interface PlaybookDeps {
  db: Db;
  /** Lazy so a missing API key only fails the jobs that need Claude. */
  claude: () => StructuredStream;
  models: DesignerModels;
  renderer: SlideRenderer;
  /** Run the second "compare with the reference" template pass. */
  refine: boolean;
}

/** Skip a scheduled run while this many earlier runs still wait for a pick. */
const MAX_OPEN_RUNS = 3;
const RECENT_FOR_DEDUPE = 15;

async function must<T>(p: PromiseLike<{ data: T | null; error: { message: string } | null }>, what: string): Promise<T> {
  const { data, error } = await p;
  if (error) throw new Error(`${what}: ${error.message}`);
  if (data === null) throw new PermanentJobError(`${what}: not found`);
  return data;
}

const IMAGE_TYPES = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);

async function downloadImage(db: Db, m: PlaybookMedia, label: string): Promise<ImageRef> {
  const { data, error } = await db.storage.from("media").download(m.path);
  if (error || !data) throw new Error(`download ${m.path}: ${error?.message ?? "no data"}`);
  const mime = (IMAGE_TYPES.has(m.mime) ? m.mime : "image/jpeg") as "image/jpeg";
  return { label, block: imageBlock(mime, Buffer.from(await data.arrayBuffer())) };
}

async function uploadJpegs(db: Db, prefix: string, slides: RenderedSlide[]): Promise<MediaItem[]> {
  const out: MediaItem[] = [];
  for (const [i, s] of slides.entries()) {
    const path = `${prefix}/${String(i + 1).padStart(2, "0")}.jpg`;
    const { error } = await db.storage.from("media").upload(path, s.jpeg, { contentType: "image/jpeg", upsert: true });
    if (error) throw new Error(`upload ${path}: ${error.message}`);
    out.push({ path, mime: "image/jpeg", kind: "image" });
  }
  return out;
}

function overflowNotes(rendered: RenderedSlide[]): { slide: number; fields: string[] }[] {
  return rendered.map((r, i) => ({ slide: i + 1, fields: r.overflow })).filter((o) => o.fields.length > 0);
}

// ---------------------------------------------------------------------------
// build_template
// ---------------------------------------------------------------------------

export async function handleBuildTemplate(
  deps: PlaybookDeps,
  payload: { playbook_id: string },
  report: ReportProgress<TemplateStep> = async () => {},
): Promise<void> {
  const { db } = deps;
  const pb = await must<Playbook>(db.from("playbooks").select("*").eq("id", payload.playbook_id).maybeSingle(), "load playbook");
  if (pb.template_status !== "building") {
    log.info("playbook not waiting for a template build; skipping", { playbook: pb.id, status: pb.template_status });
    return;
  }
  await report("design");
  const fromKit = pb.look_source === "brand_kit";
  if (!fromKit && pb.reference_media.length === 0) throw new PermanentJobError("Add reference slides before building a template");
  const brand = await must<Brand>(db.from("brands").select("*").eq("id", pb.brand_id).maybeSingle(), "load brand");
  const { data: accounts } = await db.from("accounts").select("handle").in("id", pb.target_account_ids).limit(1);
  const handle = (accounts?.[0] as { handle?: string } | undefined)?.handle ?? brand.name.toLowerCase().replace(/\s+/g, "");

  const kit = await loadKit(db, brand.id, brand.visual);
  if (fromKit && !hasVisualKit(kit)) throw new PermanentJobError("The brand kit is empty. Add colors, a font or a logo on the Brand kit page first");
  const references: ImageRef[] = [];
  if (!fromKit) for (const [i, m] of pb.reference_media.entries()) references.push(await downloadImage(db, m, `Reference slide ${i + 1}:`));
  const kitImages = await kitImagesForClaude(db, kit);
  const call = deps.claude();
  // A template that got its look the other way is no starting point. Without a reference to hold on to,
  // the old design is only passed along when the reviewer asked for a change to it.
  const sameLook = (pb.template_look ?? "reference") === pb.look_source;
  const previous = sameLook && (!fromKit || pb.template_note) ? pb.template : null;
  const input = {
    brand,
    playbookPrompt: pb.prompt,
    references,
    designPrompt: fromKit ? pb.design_prompt : undefined,
    note: pb.template_note,
    previous,
    kit,
    kitImages,
  };
  const renderBuild = async (out: TemplateBuildOutput) => {
    const ctx = await kitRenderContext(db, kit, out.template, [out.sample_slides]);
    return deps.renderer.render(carouselDocuments(out.template, out.sample_slides, { handle, brand: brand.name, ...ctx }));
  };

  let { output, issues } = await buildTemplate(call, deps.models, input);
  await report("sample");
  let rendered = await renderBuild(output);
  if (deps.refine) {
    await report("improve");
    const refined = await refineTemplate(call, deps.models, {
      ...input,
      current: output,
      rendered: rendered.map((r, i) => ({ label: `Rendered slide ${i + 1}:`, block: imageBlock("image/jpeg", r.jpeg) })),
      overflow: overflowNotes(rendered),
    });
    // Keep the refinement unless it broke something the first pass had right.
    if (refined.issues.length <= issues.length) {
      output = refined.output;
      issues = refined.issues;
      await report("finish");
      rendered = await renderBuild(output);
    }
  }

  const stamp = Date.now();
  const sample = await uploadJpegs(db, `${pb.owner_id}/playbooks/${pb.id}/sample/${stamp}`, rendered);
  const warnings = [
    ...issues.map((i) => i.message),
    ...overflowNotes(rendered).map((o) => `Sample slide ${o.slide}: text doesn't fit in ${o.fields.join(", ")}`),
  ];
  const { error } = await db
    .from("playbooks")
    .update({
      template: output.template,
      template_look: pb.look_source,
      template_sample: sample.map(({ path, mime }) => ({ path, mime })),
      template_status: "ready",
      template_error: warnings.length ? `Warnings: ${warnings.join(" · ")}` : null,
      template_note: null,
    })
    .eq("id", pb.id)
    .eq("template_status", "building");
  if (error) throw new Error(`save template: ${error.message}`);

  // Old sample renders are no longer shown anywhere.
  const old = pb.template_sample.map((m) => m.path);
  if (old.length) await db.storage.from("media").remove(old);
  await audit(db, { owner_id: pb.owner_id, action: "template_built", entity: "playbook", entity_id: pb.id, data: { warnings: warnings.length } });
}

// ---------------------------------------------------------------------------
// generate_playbook_posts
// ---------------------------------------------------------------------------

type PainPointWithAudience = { id: string; description: string; active: boolean; audiences: { name: string; description: string; active: boolean } };

export async function handleGeneratePlaybookPosts(
  deps: PlaybookDeps,
  payload: { playbook_id: string; run_key: string; pain_point_id?: string; scheduled?: boolean },
  report: ReportProgress<RunStep> = async () => {},
): Promise<void> {
  const { db } = deps;
  const pb = await must<Playbook>(db.from("playbooks").select("*").eq("id", payload.playbook_id).maybeSingle(), "load playbook");
  // Paused while this run was queued: start nothing new. A run that already has its slides is finished.
  if (payload.scheduled && !pb.active) {
    const begun = await must<{ id: string }[]>(db.from("briefs").select("id").eq("candidate_group", payload.run_key).limit(1), "check run");
    if (begun.length === 0) {
      log.info("playbook paused since the run was queued; skipping", { playbook: pb.id });
      return;
    }
  }
  if (!pb.template || pb.template_status !== "approved") throw new PermanentJobError("Approve the playbook's template first");
  const template = pb.template;
  const accounts = (
    await must<Account[]>(db.from("accounts").select("*").eq("brand_id", pb.brand_id).in("id", pb.target_account_ids), "load accounts")
  ).filter((a) => a.status !== "disconnected");
  if (accounts.length === 0) throw new PermanentJobError("Pick at least one account for this playbook");

  // Topics from audiences: this job only starts one job per pain point the playbook covers.
  if (pb.topic_source === "audiences" && !payload.pain_point_id) {
    await startPainPointRuns(db, pb, payload.scheduled ?? false);
    return;
  }
  let topic: CandidateTopic | undefined;
  if (payload.pain_point_id) {
    const { data: pp, error } = await db
      .from("pain_points")
      .select("id, description, active, audiences!inner(name, description, active)")
      .eq("id", payload.pain_point_id)
      .eq("brand_id", pb.brand_id)
      .maybeSingle<PainPointWithAudience>();
    if (error) throw new Error(`load pain point: ${error.message}`);
    if (!pp || !pp.active || !pp.audiences.active) {
      log.info("pain point deleted or paused since the run started; skipping", { playbook: pb.id, pain_point: payload.pain_point_id });
      return;
    }
    topic = { audience: pp.audiences.name, audienceDescription: pp.audiences.description, painPoint: pp.description };
  }
  const brand = await must<Brand>(db.from("brands").select("*").eq("id", pb.brand_id).maybeSingle(), "load brand");
  const glossary = await must<GlossaryTermRow[]>(db.from("glossary_terms").select("*").eq("brand_id", brand.id), "load glossary");
  const kit = await loadKit(db, brand.id, brand.visual);

  // 1. Candidate slide content (one Claude call), persisted as briefs so a retry continues from here.
  let briefs = await must<Brief[]>(
    db.from("briefs").select("*").eq("candidate_group", payload.run_key).order("created_at"),
    "load run briefs",
  );
  if (briefs.length === 0) {
    await report("write");
    // Avoid repeats: earlier carousels about the same pain point, or else from this playbook.
    const recentQuery = db.from("briefs").select("title, notes");
    const recent = await must<{ title: string; notes: string }[]>(
      (payload.pain_point_id ? recentQuery.eq("pain_point_id", payload.pain_point_id) : recentQuery.eq("playbook_id", pb.id))
        .order("created_at", { ascending: false })
        .limit(RECENT_FOR_DEDUPE),
      "load recent briefs",
    );
    const today = new Date().toISOString().slice(0, 10);
    const { output, issues } = await writeCandidates(deps.claude(), deps.models, {
      brand,
      glossary: glossaryForLocale(glossary, "en-US"),
      playbookPrompt: pb.prompt,
      template,
      count: pb.candidates_per_run,
      date: today,
      recent: recent.map((r) => ({ title: r.title, angle: r.notes.split("\n")[0] ?? "" })),
      topic,
      kit,
      reels: pb.make_reels,
    });
    if (issues.length) log.warn("candidates still have issues", { playbook: pb.id, issues });
    const rows = output.candidates.map((c) => ({
      id: randomUUID(),
      owner_id: pb.owner_id,
      brand_id: pb.brand_id,
      mode: "playbook",
      playbook_id: pb.id,
      candidate_group: payload.run_key,
      ...(payload.pain_point_id ? { pain_point_id: payload.pain_point_id } : {}),
      title: c.title,
      notes: c.angle,
      slides: c.slides,
      media: [],
      media_kind: "carousel",
      target_account_ids: accounts.map((a) => a.id),
      status: "generating",
      // The Reel is made once the captions are written (see generation.ts).
      ...(pb.make_reels && accounts.some((a) => a.platform === "instagram") ? { reel_status: "making" } : {}),
    }));
    briefs = await must<Brief[]>(db.from("briefs").insert(rows).select("*"), "create candidate briefs");
  }

  // 2. Render each candidate per locale, then hand it to the caption pipeline.
  const locales = [...new Set(accounts.map((a) => a.locale))];
  const handleFor = (locale: string) => accounts.find((a) => a.locale === locale)?.handle ?? "";
  for (const [i, brief] of briefs.entries()) {
    if (brief.status !== "generating" || !brief.slides) continue;
    const localeMedia: Record<string, MediaItem[]> = { ...brief.locale_media };
    const warnings: string[] = [];
    for (const [j, locale] of locales.entries()) {
      if (localeMedia[locale]?.length) continue;
      await report("slides", { done: i * locales.length + j, of: briefs.length * locales.length });
      let slides: Slide[] = brief.slides;
      if (!isMasterLocale(locale)) {
        const t = await transcreateSlides(deps.claude(), deps.models, {
          brand,
          glossary: glossaryForLocale(glossary, locale),
          template,
          locale,
          master: brief.slides,
          kit,
        });
        slides = t.slides;
        warnings.push(...t.issues.map((i: SlideIssue) => `${locale}: ${i.message}`));
        if (t.notes) warnings.push(`${locale} translator note: ${t.notes}`);
      }
      const kitCtx = await kitRenderContext(db, kit, template, [slides]);
      const rendered = await deps.renderer.render(carouselDocuments(template, slides, { handle: handleFor(locale), brand: brand.name, ...kitCtx }));
      for (const o of overflowNotes(rendered)) warnings.push(`${locale} slide ${o.slide}: text doesn't fit in ${o.fields.join(", ")}`);
      localeMedia[locale] = await uploadJpegs(db, `${pb.owner_id}/${brief.id}/${locale}`, rendered);
      // Save progress per locale so a retry doesn't redo finished renders.
      await must(db.from("briefs").update({ locale_media: localeMedia }).eq("id", brief.id).select("id").single(), "save locale media");
    }
    const masterLocale = locales.find(isMasterLocale) ?? locales[0]!;
    const notes = warnings.length ? `${brief.notes}\n\nSlide warnings: ${warnings.join(" · ")}` : brief.notes;
    await must(
      db.from("briefs").update({ media: localeMedia[masterLocale], locale_media: localeMedia, notes }).eq("id", brief.id).select("id").single(),
      "save rendered slides",
    );
    const { error } = await db
      .from("jobs")
      .insert({ owner_id: pb.owner_id, type: "generate_captions", payload: { brief_id: brief.id }, max_attempts: 3, dedupe_key: `captions:${brief.id}` });
    if (error && !error.message.includes("duplicate key")) throw new Error(`enqueue captions: ${error.message}`);
  }

  // The fan-out job keeps its note about skipped pain points; a plain run clears old errors.
  if (!payload.pain_point_id) await db.from("playbooks").update({ last_error: null }).eq("id", pb.id);
  await audit(db, {
    owner_id: pb.owner_id,
    action: "playbook_candidates_generated",
    entity: "playbook",
    entity_id: pb.id,
    data: { run_key: payload.run_key, candidates: briefs.length, pain_point_id: payload.pain_point_id ?? null },
  });
}

type RunBriefStatuses = BriefWithStatuses & { pain_point_id: string | null };

/** Split pain points into those to write for now and those whose earlier set still waits for a pick. */
export function painPointsToRun(ids: string[], briefs: RunBriefStatuses[]): { ready: string[]; waiting: string[] } {
  const ready: string[] = [];
  const waiting: string[] = [];
  for (const id of ids) (openRunCount(briefs.filter((b) => b.pain_point_id === id)) > 0 ? waiting : ready).push(id);
  return { ready, waiting };
}

/** One generate_playbook_posts job per pain point the playbook covers that has nothing waiting for a pick. */
async function startPainPointRuns(db: Db, pb: Playbook, scheduled: boolean): Promise<void> {
  const all = await must<(PainPointWithAudience & { audience_id: string })[]>(
    db
      .from("pain_points")
      .select("id, audience_id, description, active, audiences!inner(name, description, active)")
      .eq("brand_id", pb.brand_id)
      .order("created_at")
      .returns<(PainPointWithAudience & { audience_id: string })[]>(),
    "load pain points",
  );
  const points = coveredPainPoints(pb, all);
  if (points.length === 0) {
    await db.from("playbooks").update({ last_error: noPainPointsReason(pb) }).eq("id", pb.id);
    return;
  }
  const since = new Date(Date.now() - 14 * 86_400_000).toISOString();
  const recent = await must<RunBriefStatuses[]>(
    db
      .from("briefs")
      .select("pain_point_id, candidate_group, status, variants(status, kind)")
      .eq("playbook_id", pb.id)
      .in("pain_point_id", points.map((p) => p.id))
      .gte("created_at", since),
    "load open sets",
  );
  const { ready, waiting } = painPointsToRun(
    points.map((p) => p.id),
    recent,
  );
  for (const id of ready) {
    const { error: jobErr } = await db.from("jobs").insert({
      owner_id: pb.owner_id,
      type: "generate_playbook_posts",
      payload: { playbook_id: pb.id, run_key: randomUUID(), pain_point_id: id, scheduled },
      max_attempts: 3,
      // One live job per pain point, however many runs are started.
      dedupe_key: `playbook:${pb.id}:pain:${id}`,
    });
    if (jobErr && !jobErr.message.includes("duplicate key")) throw new Error(`enqueue pain point run: ${jobErr.message}`);
  }
  const label = (id: string) => `"${points.find((p) => p.id === id)?.description.slice(0, 60) ?? id}"`;
  await db
    .from("playbooks")
    .update({
      last_error: waiting.length
        ? `Skipped ${waiting.length} pain point${waiting.length === 1 ? "" : "s"} whose candidates still wait for your pick: ${waiting.map(label).join(", ")}.`
        : null,
    })
    .eq("id", pb.id);
  await audit(db, {
    owner_id: pb.owner_id,
    action: "playbook_pain_point_runs_started",
    entity: "playbook",
    entity_id: pb.id,
    data: { started: ready.length, skipped: waiting.length },
  });
}

// ---------------------------------------------------------------------------
// run_playbooks (scheduler tick, every 15 min)
// ---------------------------------------------------------------------------

type BriefWithStatuses = { candidate_group: string | null; status: string; variants: { status: string; kind?: string }[] };

/** Runs that still wait for the reviewer to pick a candidate. Reels don't count: the carousels are the choice. */
export function openRunCount(briefs: BriefWithStatuses[]): number {
  const groups = new Map<string, BriefWithStatuses[]>();
  for (const b of briefs) {
    if (!b.candidate_group) continue;
    groups.set(b.candidate_group, [...(groups.get(b.candidate_group) ?? []), b]);
  }
  let open = 0;
  for (const list of groups.values()) {
    const statuses = list.flatMap((b) => b.variants.filter((v) => v.kind !== "reel").map((v) => v.status));
    const picked = statuses.some((s) => ["approved", "scheduled", "publishing", "published"].includes(s));
    const waiting = list.some((b) => b.status === "generating") || statuses.some((s) => s === "pending_review" || s === "draft");
    if (!picked && waiting) open++;
  }
  return open;
}

export async function handleRunPlaybooks(db: Db, now: Date = new Date()): Promise<{ started: number; skipped: number }> {
  const playbooks = await must<Playbook[]>(
    db.from("playbooks").select("*").eq("active", true).eq("template_status", "approved"),
    "load playbooks",
  );
  let started = 0;
  let skipped = 0;
  for (const pb of playbooks) {
    const due = playbookDueDate(pb, now);
    if (!due) continue;
    // Claim the day first so overlapping ticks can't start it twice.
    const { data: claimed } = await db
      .from("playbooks")
      .update({ last_run_on: due })
      .eq("id", pb.id)
      .or(`last_run_on.is.null,last_run_on.lt.${due}`)
      .select("id")
      .maybeSingle();
    if (!claimed) continue;

    const since = new Date(now.getTime() - 14 * 86_400_000).toISOString();
    const recent = await must<BriefWithStatuses[]>(
      db.from("briefs").select("candidate_group, status, variants(status, kind)").eq("playbook_id", pb.id).gte("created_at", since),
      "load recent runs",
    );
    // Pain-point playbooks skip per pain point instead (see startPainPointRuns).
    if (pb.topic_source !== "audiences" && openRunCount(recent) >= MAX_OPEN_RUNS) {
      skipped++;
      await db
        .from("playbooks")
        .update({ last_error: `Skipped ${due}: ${MAX_OPEN_RUNS} earlier runs are still waiting for you to pick a candidate.` })
        .eq("id", pb.id);
      continue;
    }
    const { error } = await db.from("jobs").insert({
      owner_id: pb.owner_id,
      type: "generate_playbook_posts",
      payload: { playbook_id: pb.id, run_key: randomUUID(), scheduled: true },
      max_attempts: 3,
      dedupe_key: `playbook:${pb.id}:${due}`,
    });
    if (error && !error.message.includes("duplicate key")) throw new Error(`enqueue run: ${error.message}`);
    started++;
    await audit(db, { owner_id: pb.owner_id, action: "playbook_run_started", entity: "playbook", entity_id: pb.id, data: { date: due } });
  }
  return { started, skipped };
}

/** Called when a playbook job has exhausted its retries. */
export async function markPlaybookJobFailed(db: Db, type: string, payload: Record<string, unknown>, message: string) {
  if (typeof payload.playbook_id !== "string") return;
  if (type === "build_template") {
    await db.from("playbooks").update({ template_status: "failed", template_error: message }).eq("id", payload.playbook_id).eq("template_status", "building");
  }
  if (type === "generate_playbook_posts") {
    await db.from("playbooks").update({ last_error: `Run failed: ${message}` }).eq("id", payload.playbook_id);
    if (typeof payload.run_key === "string") {
      await db.from("briefs").update({ status: "failed", error: message }).eq("candidate_group", payload.run_key).eq("status", "generating");
    }
  }
}
