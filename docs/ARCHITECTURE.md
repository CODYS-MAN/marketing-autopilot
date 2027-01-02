# Marketing Autopilot — Architecture (v0 draft, 2026-11-04)

A web app that plans, creates, localizes, and schedules Instagram + TikTok content across several accounts, sends every post through an approval queue, and proposes Meta Ads / TikTok Ads campaigns for a chosen post (created **PAUSED** on approval).

First customer: Flashblock (iOS, App Store install goal). The design stays multi-brand so other apps can be added later.

## Decisions (locked)

| Area | Decision |
|---|---|
| Form | New repo, Next.js dashboard + Supabase (Postgres, Auth, Storage, pg_cron) + Claude API |
| Content types | (1) Brag-style motion-graphics videos made by Claude, (2) carousels from brand templates, (3) captions + hashtags for media you upload |
| Posting | Approval queue: everything is generated and slotted automatically, and nothing goes live without your one-click approval |
| Ads | Claude suggests a config. On approval, the system creates the campaign **PAUSED** in the ad account, and you enable it yourself |

## System overview

```
                ┌─────────────────────────── Next.js dashboard (Vercel) ───────────────────────────┐
                │ Brand kit · Accounts · Planner · Review queue · Calendar · Analytics · Ads advisor │
                └───────────────┬──────────────────────────────────────────────────────────────────┘
                                │ Supabase (Auth, Postgres + RLS, Storage, pg_cron)
                                │   job queue table (pgmq) ← cron enqueues; dashboard enqueues
                ┌───────────────┴──────────────── Worker (Node, Docker on Fly.io/Railway) ────────────┐
                │ planner · copywriter/localizer · carousel renderer (Playwright) ·                   │
                │ video renderer (Claude Agent SDK + brag skill + headless Chrome + ffmpeg) ·        │
                │ publisher (IG Graph, TikTok Content Posting) · metrics sync · ads advisor/creator   │
                └────────────────────────────────────────────────────────────────────────────────────┘
```

**Why a separate worker, not Edge Functions:** video renders take minutes, IG/TikTok uploads need status polling, and Edge Functions stop at 150 s. We already ran into that limit with Supadata in `generate-deck`. Edge Functions are kept only for OAuth callbacks and webhooks.

## Modules

### 1. Brand kit
- Product facts, voice, banned claims ("guaranteed", medical claims, etc.), CTA, App Store link, and approved screenshots and screen recordings.
- Per-language glossary: product terms that must not be translated ("Flashblock") or that have a fixed translation.
- Template library: carousel HTML templates, video style presets, and music beds.
- Seeded from the FlashCards repo's product notes and the existing `brag-output*/` plans.

### 2. Accounts and locales
- An `account` is one IG or TikTok profile, with a primary locale (for example `@flashblock.es` → es-ES) and posting slots (times in the account's timezone).
- One brief fans out into **variants**: a variant is one locale × one platform × one account.

### 3. Planner (weekly cron)
- Claude reads the brand kit, the last 30 days of post metrics, and the content pillars. It proposes N briefs for the week, each with a hook, angle, format (video / carousel / upload), and target accounts.
- You can also write a brief by hand, or upload media and let it write only the captions.

### 4. Generators
- **Copy and localization:** the master copy is written once in English, then *transcreated* per locale rather than literally translated. It follows the glossary and platform rules:
  - IG: up to 2,200 characters and up to 30 hashtags, with hashtags tuned per locale.
  - TikTok: a short caption plus searchable keywords.
  - Structured JSON output is checked against a schema.
- **Carousels (playbooks, built):** a playbook is a system prompt plus a look (a reference carousel, or the brand kit with a design prompt), a target account list, and a schedule.
  - *Template:* Claude (Opus, with the reference slides as images) writes an HTML/CSS slide template with `{{field}}` placeholders (layouts with roles hook/body/cta and per-field character limits), renders a sample with headless Chrome, then compares the render with the reference and corrects it. With `playbooks.look_source = 'brand_kit'` there is no reference: Claude designs the look from the visual brand kit and `design_prompt`, and the second pass is an art-director review of its own render. `template_look` records which way the current template was made, so the page can say when it needs a rebuild. While a template is built or candidates are written, the worker saves the step it is on in `jobs.progress`; the playbook page turns that into a progress bar (`packages/core/src/progress.ts` holds the usual time of each step). The user approves the template once.
  - *Runs:* on the playbook's days and time (pg_cron tick every 15 min → `run_playbooks`), Claude writes N candidate carousels as slide JSON in English. Each is transcreated per locale (Sonnet), rendered to 1080×1350 JPEGs (text shrinks to fit; overflow is flagged), and passed to the caption pipeline. Candidates of one run share a posting slot; picking one in review approves it and rejects the others. A run is skipped while 3 earlier runs still wait for a pick.
  - *Pausing:* **Pause playbook** (on its page and in the list) switches off `playbooks.active`. Scheduled runs that are queued (`payload.scheduled`) are dropped, a run that already has its slides is finished, and settings, template and posts stay. "Generate candidates now" still works while paused.
  - *Topics from audiences:* a playbook can take its topics from the Audiences page (`playbooks.topic_source = 'audiences'`) instead of its brief. Audiences have pain points; both can be paused. The playbook covers all active pain points, one audience's, or a single one (`topic_scope`, `audience_id`, `pain_point_id`; if the chosen one is deleted or paused, runs write nothing and say why). A run then starts one `generate_playbook_posts` job per covered pain point (dedupe key `playbook:<id>:pain:<pain point>`), and each writes N candidates for that audience and pain point, avoiding the angles of earlier sets for the same pain point. A pain point whose set still waits for a pick is skipped; "None of these" in review rejects the set so the next run writes a fresh one. The playbook's brief still sets tone and format.
  - *Pain points from reviews:* on `/audiences/research`, the `research_pain_points` job finds the confirmed competitors' apps in the App Store (by website, or by a name only one app has; any other app can be added by link), reads their reviews and gives Claude the most detailed ones of the last 3 years with what the competitors' ads talk about (`ads_competitor_summaries.angles`). Claude suggests pain points the product helps with; one is kept only if its quotes really are in the reviews (two people, or one plus a competitor's ad) and it isn't known yet, including the ones turned down. Accepting one (`accept_research_suggestion`) makes it an active pain point of an audience. Reviews aren't stored, only the short quotes, without the reviewer's name. They come from Apple's public review feed, which Apple doesn't document and which now and then answers with an empty page (read once more). Code: `packages/core/src/research/`, `worker/src/research/`.
  - Code: `packages/core/src/playbook.ts` (template format, filling, validation, scheduling), `worker/src/playbooks/`, `worker/src/render/renderer.ts`, `web/src/app/(dash)/playbooks/`, `web/src/app/(dash)/audiences/`.
- **Videos (brag pipeline):** the worker runs the Claude Agent SDK with the brag skill installed. It works headless, takes the brief plus brand kit as input, and outputs **1080×1920, 15–30 s** video (the current brag outputs are 1920×1080 and need a vertical preset).
  - Localization is cheap: the render keeps on-screen text in one layer of strings, so each locale swaps the strings and re-renders frames without re-planning. Music and motion are shared across locales.
  - Every variant gets its own cover frame.
- **Upload mode:** you supply the finished media, and only copy, hashtags, and scheduling are generated.

### 5. Review queue
- A grid of variants per brief: media preview, caption, target account, and slot.
- Actions: Approve, Edit, Regenerate (with a note), or Reject. "Approve all locales" is one click.
- Status flow: `draft → pending_review → approved → scheduled → publishing → published | failed`.

### 6. Publisher
- **Instagram:** uses the Instagram API with Unified login (Facebook Login for Business with a login configuration; the only option Meta offers new apps since late 2026) and `instagram_content_publish`. One login shares any number of professional accounts owned by the business portfolio, and returns a non-expiring system-user token used on graph.facebook.com.
  - Flow: create a container (`REELS` with a `video_url`, or a carousel with child containers), poll `status_code`, then call `media_publish`.
  - Media is served from short-lived signed Supabase Storage URLs.
  - The limit is 50 posts per 24 h per account (check `content_publishing_limit` before publishing).
- **TikTok:** uses the Content Posting API.
  - Before every post: `creator_info/query`, then Direct Post (video, or photo mode for carousels) with `PULL_FROM_URL`. This needs the media domain verified, or `FILE_UPLOAD` as a fallback.
  - **Until the app passes TikTok's audit, Direct Posts are private-only.** Until then, the publisher uses the **Upload (inbox/draft)** endpoint. You get a notification in the TikTok app and tap Post, which is about 10 seconds per post.
- Tokens are encrypted at rest (Supabase Vault). A refresh job runs daily, and a broken connection shows an alert in the dashboard.

### 7. Metrics sync (cron, every 6 h)
- Collects IG media insights, TikTok video stats, and ad insights for all ads the system created.
- Everything is stored as time series per post. The planner and the ads advisor both read from them.
- **Built so far (Instagram):** the `sync_post_stats` job (pg_cron every 6 h at :07, plus "Refresh now") reads views, reach, likes, comments, shares and saves (for reels also average watch time and skip rate) of posts published in the last 90 days into `post_stats`, one row per post per sync; `post_stats_latest` holds the newest reading. Views and the other insights need `instagram_manage_insights` in the Meta login configuration. The Stats page lists posts with their brief, playbook or pain point, sortable by any number. Instagram leaves ads out of these numbers, so the job also reads its totals with ads (`total_views`, `total_viewers`, `total_likes`, `total_comments`); the Stats page shows the totals for promoted posts and the rest below (`packages/core/src/post-stats.ts`). There are no totals for shares and saves.
  - **Audience, per account (`account_stats`):** the same job reads followers, the account's views of the last 7 and 30 days (30 is Instagram's limit) by follower/non-follower and format, and countries and cities of the people reached (`reached_audience_demographics`, undocumented but accepted), engaged people and followers. The API has no locations for a single post (Instagram's own app does) and none for views, and returns demographics only with enough data (100 followers / 100 engagements).
  - Code: `worker/src/stats.ts`, `getMediaStats` and `getAccountInsights` in `worker/src/ig/graph.ts`, `web/src/app/(dash)/stats/`.

### 8. Ads advisor (on demand, per post)
**Built so far:** ad plans from competitors' ads, with paused Meta drafts for iPhone installs, single ad ideas with scripts from one click, and whom competitors target with audiences for our own ads (README → Ad plans). The advisor per post, TikTok and results of our own ads are still open.

**Inputs:**
- The post (media, caption, locale) and its organic performance compared with the account's median.
- Historical ad results by country, placement, and creative type.
- Your goal and budget cap.

**Output:** a structured config that is validated against a schema, plus a written rationale.
- **Meta:** an App Promotion campaign (Advantage+ app campaign where it fits):
  - countries matched to the post's locale and budget split, with optimisation event `app_install` → later `trial_start`;
  - placements (Advantage+ or Reels-only);
  - creative: the existing IG post (`source_instagram_media_id`) or an uploaded asset;
  - a short A/B plan.
- **TikTok:** an App Promotion campaign, an ad group (location and language from the locale, age band, bid strategy, daily budget), and a **Spark Ad** that boosts the organic post (`tiktok_item_id`) so its likes and comments carry over.

**Approval:**
- Meta is first called with `execution_options=["validate_only"]`.
- Then the campaign, ad set, and ad (Meta), or the campaign, ad group, and ad (TikTok), are created with status **PAUSED**, and deep links to Ads Manager are shown.
- Hard guardrails in code:
  - nothing is ever created ACTIVE;
  - a per-campaign and per-month budget cap;
  - an allow-list of ad accounts.

## Data model (Postgres)

`brands, brand_assets, glossary_terms, templates, accounts (platform, handle, locale, tz, slots, token_ref), briefs, variants (brief_id, account_id, locale, platform, kind, caption, hashtags, media_paths[], cover_path, status, scheduled_at, remote_id, error), jobs (pgmq), post_metrics (variant_id, ts, views, reach, likes, comments, shares, saves, watch_time), ad_suggestions (variant_id, platform, config jsonb, rationale, status), ad_objects (suggestion_id, platform, remote ids, status), audit_log`

The project is single-user for now, but RLS is enabled from day one so a teammate or a second brand can be added later.

## Access prerequisites (start now: these are the critical path)

| # | What | Why it gates | Typical lead time |
|---|---|---|---|
| 1 | Convert each IG account to Business/Creator | Publishing API needs it | minutes |
| 2 | Meta developer app owned by the business portfolio, with Unified login (configuration ID) + `instagram_content_publish` | Own accounts can be used in Development mode without App Review | same day |
| 3 | Meta Business Manager + ad account + `ads_management`/`ads_read` (system user token), Marketing API Limited Access tier | Creating campaigns in your own ad account | days |
| 4 | **Attribution for iOS installs:** Meta SDK or an MMP (AppsFlyer/Adjust/Branch), SKAdNetwork IDs, App Store app registered in both ad platforms | App Promotion campaigns can't optimise without it. The FlashCards app has no attribution SDK yet | 1–3 days of iOS work |
| 5 | TikTok for Developers app: Login Kit + Content Posting API; verify the media domain; **submit the audit** | Without the audit, direct posts are private and limited to a few users | ~2–4 weeks, often bounced once |
| 6 | TikTok for Business developer app (Marketing API) linked to your Business Center + advertiser account | Creating campaigns and Spark Ads | ~1 week |

## Phases

1. **P0, access (now, in parallel):** prerequisites 1–6 above; submit the TikTok audit as soon as the app has a demo video.
2. **P1, foundation:**
   - repo, Supabase schema, auth, brand kit, accounts with IG OAuth;
   - **upload mode** (captions + hashtags per locale);
   - review queue;
   - IG publisher with scheduling.

   At the end of P1 you can already post localized captions to all IG accounts.
3. **P2, carousels + TikTok:** carousel templates and renderer; TikTok OAuth; TikTok publisher (inbox upload until the audit passes, then Direct Post).
4. **P3, video:** the brag worker in Docker (Agent SDK + Chrome + ffmpeg), a vertical preset, and the locale string-swap re-render.
5. **P4, learning loop + ads:** metrics sync; the analytics view; the ads advisor; create-PAUSED for Meta, then TikTok (Spark Ads); feeding results back into the planner.

## Costs and limits to watch
- **Claude:** brag renders are the expensive step, so render once per concept and re-render per locale with swapped strings only. Use a cheaper model for caption localization at volume and the top model for planning and the ads advisor.
- **Platforms:** IG allows 50 posts per 24 h per account. TikTok creator caps come from `creator_info` (max video length, privacy options), which must be read before every post.
- **Policy:** clearly AI-generated or "synthetic" visuals may need TikTok's AIGC label (`is_aigc` flag on Direct Post). Ad creatives must match App Store claims.

## Open questions
- How many IG and TikTok accounts, which locales, and what posting cadence per account?
- Is there an existing MMP preference, or should we add the Meta SDK + TikTok SDK directly in the app?
- Hosting for the worker: Fly.io or Railway, or your Mac at first (cheapest, but it only runs while the Mac is awake)?
