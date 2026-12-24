import { describe, expect, it } from "vitest";
import {
  applyTranslation,
  type CarouselTemplate,
  carouselDocuments,
  coveredPainPoints,
  fillLayout,
  formatSlideText,
  googleFontsUrl,
  noPainPointsReason,
  playbookDueDate,
  type Slide,
  validateSlides,
  validateTemplate,
} from "./playbook";

const template: CarouselTemplate = {
  style_summary: "Dark slides, yellow highlights",
  fonts: ["Inter:wght@400;800", "bad<font>"],
  css: ".slide { background: #111; color: #fff } .hl { color: #ffd400 }",
  layouts: [
    { name: "hook", role: "hook", description: "", html: "<h1>{{headline}}</h1><p>{{handle}}</p>", fields: [{ name: "headline", description: "", max_chars: 40 }] },
    {
      name: "tip",
      role: "body",
      description: "",
      html: "<b>{{slide_number}}/{{slide_count}}</b><h2>{{title}}</h2><p>{{body}}</p>",
      fields: [
        { name: "title", description: "", max_chars: 30 },
        { name: "body", description: "", max_chars: 120 },
      ],
    },
    { name: "cta", role: "cta", description: "", html: "<h2>{{cta}}</h2>", fields: [{ name: "cta", description: "", max_chars: 40 }] },
  ],
  slide_count: { min: 3, max: 8 },
};

const slides: Slide[] = [
  { layout: "hook", fields: [{ name: "headline", value: "Study [[smarter]] with Flashblock" }] },
  { layout: "tip", fields: [{ name: "title", value: "Block apps" }, { name: "body", value: "Earn screen time\nby reviewing cards" }] },
  { layout: "cta", fields: [{ name: "cta", value: "Try Flashblock free" }] },
];

const rules = { bannedClaims: ["guaranteed"], glossary: [{ term: "Flashblock", translation: null, locale: null }] };

describe("formatSlideText", () => {
  it("escapes HTML, highlights [[words]] and keeps line breaks", () => {
    expect(formatSlideText("<b>A</b> [[big]]\nline")).toBe('&lt;b&gt;A&lt;/b&gt; <span class="hl">big</span><br>line');
  });
});

describe("fillLayout", () => {
  it("fills fields and builtins, drops unknown placeholders", () => {
    const html = fillLayout(
      { ...template.layouts[1]!, html: template.layouts[1]!.html + "{{nope}}" },
      slides[1]!,
      { index: 2, total: 3, handle: "flashblock_app", brand: "Flashblock" },
    );
    expect(html).toBe('<b>2/3</b><h2><span data-field="title">Block apps</span></h2><p><span data-field="body">Earn screen time<br>by reviewing cards</span></p>');
  });
});

describe("carouselDocuments", () => {
  it("makes one sized document per slide and strips scripts", () => {
    const docs = carouselDocuments({ ...template, css: template.css + "</style><script>x()</script>" }, slides, { handle: "a", brand: "B" });
    expect(docs).toHaveLength(3);
    expect(docs[0]).toContain("width: 1080px; height: 1350px");
    expect(docs[0]).toContain("@a");
    expect(docs.join("")).not.toContain("<script");
  });
});

describe("googleFontsUrl", () => {
  it("keeps valid families only", () => {
    expect(googleFontsUrl(template.fonts)).toBe("https://fonts.googleapis.com/css2?family=Inter:wght@400;800&display=block");
    expect(googleFontsUrl([])).toBeNull();
  });
});

describe("validateTemplate", () => {
  it("accepts a well-formed template", () => {
    expect(validateTemplate(template)).toEqual([]);
  });
  it("reports unused fields, stray placeholders and missing roles", () => {
    const bad: CarouselTemplate = {
      ...template,
      layouts: [{ ...template.layouts[0]!, html: "<h1>{{title}}</h1>" }],
      slide_count: { min: 1, max: 12 },
    };
    const messages = validateTemplate(bad).map((i) => i.message).join("\n");
    expect(messages).toContain('field "headline" is never used');
    expect(messages).toContain("{{title}} is neither");
    expect(messages).toContain('role "body"');
    expect(messages).toContain("slide_count");
  });
});

describe("validateSlides", () => {
  it("passes good slides", () => {
    expect(validateSlides(template, slides, rules)).toEqual([]);
  });
  it("checks roles, lengths, banned claims and glossary", () => {
    const bad: Slide[] = [
      { layout: "tip", fields: [{ name: "title", value: "x".repeat(31) }, { name: "body", value: "Results guaranteed" }] },
      { layout: "hook", fields: [{ name: "headline", value: "Hi" }] },
    ];
    const codes = validateSlides(template, bad, rules).map((i) => i.code);
    expect(codes).toEqual(expect.arrayContaining(["slide_count", "layout_role", "field_too_long", "banned_claim"]));
  });
  it("requires never-translate terms to survive a translation", () => {
    const es = applyTranslation(slides, {
      slides: [
        { fields: [{ name: "headline", value: "Estudia mejor con Bloqueflash" }] },
        { fields: [{ name: "title", value: "Bloquea apps" }, { name: "body", value: "Gana tiempo" }] },
        { fields: [{ name: "cta", value: "Prueba gratis" }] },
      ],
      notes: "",
    });
    const issues = validateSlides(template, es, { ...rules, sourceText: "Study smarter with Flashblock" });
    expect(issues.map((i) => i.code)).toContain("glossary_translated");
  });
});

describe("playbookDueDate", () => {
  const base = { active: true, template_status: "approved" as const, run_days: [1, 2, 3, 4, 5], run_time: "07:00", timezone: "Europe/Warsaw", last_run_on: null };
  // 2026-11-30 is a Monday. 06:30 UTC = 07:30 in Warsaw (UTC+1).
  const monday0730 = new Date("2026-11-30T06:30:00Z");
  it("is due after run_time on a run day", () => {
    expect(playbookDueDate(base, monday0730)).toBe("2026-11-30");
  });
  it("is not due before run_time, twice a day, on other days, or when inactive", () => {
    expect(playbookDueDate(base, new Date("2026-11-30T05:30:00Z"))).toBeNull();
    expect(playbookDueDate({ ...base, last_run_on: "2026-11-30" }, monday0730)).toBeNull();
    expect(playbookDueDate(base, new Date("2026-11-29T10:00:00Z"))).toBeNull(); // Sunday
    expect(playbookDueDate({ ...base, active: false }, monday0730)).toBeNull();
    expect(playbookDueDate({ ...base, template_status: "ready" }, monday0730)).toBeNull();
  });
});

describe("coveredPainPoints", () => {
  const point = (id: string, audience_id: string, active = true, audienceActive = true) => ({ id, audience_id, active, audiences: { active: audienceActive } });
  const points = [point("s1", "students"), point("s2", "students", false), point("s3", "students"), point("r1", "random"), point("o1", "off", true, false)];
  const ids = (topic_scope: "all" | "audience" | "pain_point", audience_id: string | null = null, pain_point_id: string | null = null) =>
    coveredPainPoints({ topic_scope, audience_id, pain_point_id }, points).map((p) => p.id);

  it("covers every active pain point of active audiences by default", () => {
    expect(ids("all")).toEqual(["s1", "s3", "r1"]);
  });
  it("covers one audience, or one pain point", () => {
    expect(ids("audience", "students")).toEqual(["s1", "s3"]);
    expect(ids("pain_point", "students", "s3")).toEqual(["s3"]);
  });
  it("covers nothing when the choice is paused", () => {
    expect(ids("pain_point", "students", "s2")).toEqual([]);
    expect(ids("audience", "off")).toEqual([]);
    expect(noPainPointsReason({ topic_scope: "pain_point", audience_id: "students", pain_point_id: "s2" })).toMatch(/paused/);
  });
  it("covers nothing, not everything, when the choice was deleted", () => {
    expect(ids("pain_point", "students")).toEqual([]);
    expect(ids("audience")).toEqual([]);
    expect(noPainPointsReason({ topic_scope: "audience", audience_id: null, pain_point_id: null })).toMatch(/deleted/);
  });
});
