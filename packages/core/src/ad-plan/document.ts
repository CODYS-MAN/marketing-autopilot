import { ages, sawFor } from "./analysis";
import { type AdDraft, type AdDraftObject, adsManagerUrl, setupFromPlan, setupRows } from "./draft";
import { messageFacts } from "./messages";
import { HOOK_SECONDS } from "./scripts";
import { type AdIdea, type AdPlan, CONCEPT_KINDS, hasMoney, IDEA_BASIS, IDEA_KINDS, type PlanAnalysis, planBudget, type PlanConcept, type PlanScene } from "./types";

const cell = (s: string) => s.replace(/\s+/g, " ").replace(/\|/g, "/").trim() || " ";
const table = (head: string[], rows: string[][]) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map((r) => `| ${r.map(cell).join(" | ")} |`)].join("\n");
const link = (title: string, url: string) => (url ? `[${title.replace(/[[\]]/g, "")}](${url.replace(/\)/g, "%29")})` : title);

const sceneRow = (time: string, s: Pick<PlanScene, "visual" | "voiceover" | "on_screen">) => [time, s.visual, s.voiceover, s.on_screen];
const scriptTable = (rows: string[][]) => table(["Time", "Visual", "Voiceover", "On screen"], rows);
const AI_LABEL = " **Needs an AI label when you publish it.**";

/** The filming brief or the prompts, whichever the video has. */
const howTo = (c: Pick<PlanConcept, "brief" | "prompts">): string[] => [
  ...(c.brief ? [["Filming brief:", `- Who: ${c.brief.who}`, `- Setting: ${c.brief.setting}`, ...c.brief.shots.map((x) => `- Shot: ${x}`), `- In your own words: ${c.brief.say_freely}`, ...c.brief.avoid.map((x) => `- Avoid: ${x}`)].join("\n")] : []),
  ...(c.prompts.length ? [["Prompts:", ...c.prompts.map((p) => `- ${p.shot}: ${p.prompt}`)].join("\n")] : []),
];

/** What was seen, apart from what was concluded. */
function competitorsPart(a: PlanAnalysis, brand: string, number: number, top?: string): string[] {
  const out: string[] = [];
  if (top) out.push(`## ${number}. The ad by ${top}`, "Our ads take over its idea, not its words or pictures.");
  else out.push(`## ${number}. What competitors do`, `Read: ${a.read.ads.toLocaleString("en-US")} ads of ${a.read.competitors} competitors${a.read.from ? `, started between ${a.read.from} and ${a.read.to}` : ""}.`);
  out.push(top ? "### What we take over" : "### The strongest patterns");
  a.patterns.forEach((p, i) => {
    const saw = sawFor(p.messages, a.messages);
    out.push([
      `**${i + 1}. ${p.pattern}** (confidence: ${p.confidence})`,
      "What we saw:",
      ...saw.map(({ message: m, facts }) => `- ${m.competitor}: ${facts}. ${m.examples.filter((e) => e.url).map((e, k) => link(`ad ${k + 1}`, e.url)).join(", ")}`),
      ...p.sources.map((n) => a.sources[n - 1]).filter((s) => !!s).map((s) => `- ${link(s.title, s.url)}`),
      `\nWhat we conclude: ${p.concluded}`,
    ].join("\n"));
  });
  if (a.silent.length) out.push(`No ads found for ${a.silent.join(", ")}.`);
  if (a.copied.length) out.push("### What everyone does", a.copied.map((c) => `- ${c.point}`).join("\n"));
  if (a.gaps.length) out.push(`### Gaps ${brand} could own`, a.gaps.map((g) => `- **${g.gap}** ${g.why}`).join("\n"));
  if (a.videos.length) out.push("### Videos without ads", a.videos.map((v) => `- ${v.what}${v.views ? ` (${v.views} views, as the page says)` : ""} ${link("Open", a.sources[v.source - 1]?.url ?? "")}`).join("\n"));
  if (a.messages.length) {
    out.push("### All messages", table(["Competitor", "Message", "Opening", "Angle", "Offer", "Button", "Landing page", "First started", "Signals", "Ads"], a.messages.map((m) => [m.competitor, m.text.slice(0, 160), m.hook, m.angle, m.offer, m.cta, m.landing_url, m.first_started ?? "", messageFacts(m), m.examples.filter((e) => e.url).map((e, k) => link(String(k + 1), e.url)).join(", ")])));
  }
  out.push("### What we couldn't check", a.unchecked.map((u) => `- ${u}`).join("\n"));
  return out;
}

type Whole = { brand: string; plan: AdPlan; draft?: AdDraft | null; objects?: AdDraftObject[] };

function setupPart(o: Whole, number: number): string[] {
  const hand = setupFromPlan(o);
  if (!hand) return [];
  const setup = o.draft?.setup;
  const made = o.objects?.find((x) => x.kind === "campaign" && x.external_id);
  return [
    `## ${number}. Setup in Meta Ads`,
    ...(o.draft?.status === "created" && made && setup ? [`The draft is in Ads Manager, paused: ${link("open it", adsManagerUrl(setup.account.id, made.external_id!))}`] : []),
    table(["Setting", "Value"], setupRows(setup ? { ...setup, days: hand.days } : hand).map((r) => [r.label, r.value])),
  ];
}

function ideaPart(i: AdIdea, a: PlanAnalysis, picked: boolean): string[] {
  const saw = sawFor(i.messages, a.messages);
  return [
    `### ${i.n}. ${i.title}${picked ? " (picked)" : ""}`,
    `${IDEA_KINDS[i.kind]}, ${i.seconds} seconds.${i.ai_disclosure ? AI_LABEL : ""} ${i.idea}`,
    [
      ...(i.why_us ? [`- Why it suits us: ${i.why_us}`] : []),
      ...(i.evidence ? [`- What competitors' ads suggest: ${i.evidence} (${i.basis === "gap" ? IDEA_BASIS.gap : `${IDEA_BASIS[i.basis]}, signals: ${i.signal}`})`] : []),
      ...saw.map(({ message: m, facts }) => `- ${m.competitor}: ${facts}. ${m.examples.filter((e) => e.url).map((e, k) => link(`ad ${k + 1}`, e.url)).join(", ")}`),
    ].join("\n"),
    ...(i.issues.length ? [["Check before filming:", ...i.issues.map((x) => `- ${x}`)].join("\n")] : []),
    scriptTable(i.scenes.map((s) => sceneRow(`${s.from}-${s.to} s`, s))),
    ...howTo(i),
    ["Text next to the ad:", `- Primary text: ${i.copy.primary_text}`, `- Headline: ${i.copy.headline}`, ...(i.copy.description ? [`- Description: ${i.copy.description}`] : [])].join("\n"),
  ];
}

/** The whole plan as one Markdown document: the summary first, what was seen apart from what was concluded. */
export function planDocument(o: Whole): string {
  const { plan } = o;
  const a = plan.analysis;
  const list = plan.kind === "ads";
  const country = new Intl.DisplayNames("en", { type: "region" }).of(plan.market) ?? plan.market;
  const out: string[] = [
    `# ${plan.top_ad ? `Our versions of an ad by ${plan.top_ad.advertiser}` : list ? "Ad ideas" : "Ad plan"} for ${o.brand}`,
    `${country} · ${plan.audience}, ${ages(plan)}${hasMoney(plan) ? ` · ${plan.daily_budget} ${plan.currency} a day for ${plan.days} days (${planBudget(plan)} ${plan.currency} at most)` : ""}`,
  ];
  if (!a || (list && !plan.ideas)) return [...out, list ? "The ads aren't written yet." : "The analysis isn't finished yet."].join("\n\n");
  if (a.summary) out.push("## Summary", a.summary);

  if (list) {
    out.push("## 1. The ads", "The best fit comes first. That is a judgement: competitors' results aren't public.");
    for (const i of plan.ideas!) out.push(...ideaPart(i, a, !!plan.picked?.includes(i.n)));
    const setup = setupPart(o, 2);
    out.push(...setup, ...competitorsPart(a, o.brand, setup.length ? 3 : 2, plan.top_ad?.advertiser));
    return `${out.join("\n\n")}\n`;
  }

  out.push(...competitorsPart(a, o.brand, 1));

  out.push("## 2. Campaign ideas");
  a.campaigns.forEach((c, i) => {
    out.push([
      `### ${i + 1}. ${c.name}${a.first === i + 1 ? " (run this first)" : ""}${plan.chosen === i + 1 ? " (chosen)" : ""}`,
      `- Audience: ${c.audience}`,
      `- Angle: ${c.angle}`,
      `- Main message: ${c.main_message}`,
      `- Formats: ${c.formats.join(", ")}`,
      `- Evidence: ${c.evidence}`,
      `- Why it suits us: ${c.why_us}`,
      `- Budget: ${c.ad_sets.map((s) => `${s.name} ${s.share}% (${s.idea})`).join("; ")}`,
      `- Stop if: ${c.stop_if}`,
      `- Spend more if: ${c.scale_if}`,
    ].join("\n"));
  });
  out.push(`Why number ${a.first} first: ${a.first_reason}`, "The limits for stopping and spending more are starting points for this budget, not figures from the industry.");

  const s = plan.scripts;
  if (s) {
    out.push(`## 3. Scripts for "${s.campaign_name}"`);
    if (s.issues.length) out.push("Check before filming:", s.issues.map((x) => `- ${x}`).join("\n"));
    for (const c of s.concepts) {
      out.push(`### ${CONCEPT_KINDS[c.kind]}: ${c.title}`, `${c.idea} ${c.seconds} seconds.${c.ai_disclosure ? AI_LABEL : ""}`);
      out.push(scriptTable([...c.hooks.map((h, i) => sceneRow(`0-${HOOK_SECONDS} s, opening ${"ABC"[i]}`, h)), ...c.scenes.map((x) => sceneRow(`${x.from}-${x.to} s`, x))]), ...howTo(c));
    }
    out.push(`### Carousel: ${s.carousel.title}`, table(["Slide", "Text", "Picture"], s.carousel.slides.map((x, i) => [String(i + 1), x.text, x.visual])));
    out.push(...setupPart(o, 4));
  }
  return `${out.join("\n\n")}\n`;
}
