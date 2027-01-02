# Marketing Autopilot

Plans, writes, localizes and schedules Instagram posts across several accounts, with a human approval step in front of every post. This repo is **Phase 1**: brand kit, Instagram accounts over OAuth, captions for uploaded media, the review queue, the IG publisher and a calendar. The full design is in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md), and the one-time Meta/Supabase setup is in [docs/SETUP.md](docs/SETUP.md).

```
web/            Next.js 16 dashboard (App Router, Tailwind, Supabase Auth magic link)
worker/         Long-running Node worker: polls the jobs table (Claude captions, IG publishing, token refresh)
packages/core/  Shared TypeScript: caption schema + validation, slotting, status machine, row types
supabase/       config.toml + migrations (schema, RLS, job queue, Vault token functions, storage bucket, pg_cron)
```

## How it flows

1. **Upload** media and pick target accounts. The browser uploads the files straight into the private `media` bucket under `<user id>/<brief id>/`, then a `briefs` row and a `generate_captions` job are created.
2. The **worker** claims the job (`claim_job()`, `FOR UPDATE SKIP LOCKED`). It writes the English master caption with `claude-opus-5-5`, looking at up to 4 images, then transcreates per account locale with `claude-sonnet-5-5`. Output is structured JSON (zod schema). Each caption is checked against the Instagram limits (2,200 chars, 30 hashtags), the banned claims and the glossary; on a failure the worker feeds the problems back and asks again (up to 3 tries). Leftover problems show up as warnings.
3. Each account becomes a `variant` in `pending_review`, **auto-slotted** into that account's next free posting slot in its own timezone.
4. In the **review queue** you can edit the caption, hashtags or slot, then Approve, Regenerate with a note, or Reject. "Approve all locales" approves every variant of a brief in one click. Approval moves a variant `approved → scheduled`, and a database trigger then creates its publish job at `scheduled_at`.
5. At the slot time the **publisher** runs these steps:
   - checks `content_publishing_limit`;
   - creates the container (IMAGE, CAROUSEL with child containers, or REELS via `video_url`), using 1-hour signed Storage URLs;
   - polls `status_code`, then calls `media_publish`;
   - stores `remote_id` and the permalink.

   Transient errors retry with exponential backoff, and the container id is kept so a retry resumes rather than re-uploads.

Status machine (enforced in [packages/core/src/status.ts](packages/core/src/status.ts) **and** in Postgres by the `variants_status_guard` trigger; a test checks that the two agree):

```
draft → pending_review → approved → scheduled → publishing → published
                      ↘ rejected                           ↘ failed → pending_review (re-review)
```

Nothing reaches `scheduled` without passing `approved`. Only the worker (service role) can move a variant into `publishing` or `published` or write publish results, so the dashboard can't post anything directly.

## Reels from carousels

A carousel's slides can also go out as a Reel: a vertical 1080×1920 video that pages through them, with a progress bar. Turn it on per playbook ("Also a Reel from every carousel"), or press **Make a Reel from these slides** on any carousel in the review queue, rejected ones included (then only the Reel is posted). Instagram accounts only.

1. After the captions, the worker (`make_reel`) renders one video per language with ffmpeg ([worker/src/render/reel.ts](worker/src/render/reel.ts)). A slide stays on screen for 2.5–5 seconds, depending on how much it says.
2. Each Instagram account gets a second variant (`kind = 'reel'`) with its own caption, slot and stats, waiting for review like any other post. Candidates of one run share a slot per format while the choice is open; a Reel made with the button gets its own.
3. **Stats → Carousel or Reel?** compares the two formats, above all for slides that went out both ways on the same account.

On a Reel a swipe leaves the video, so playbooks that make Reels don't ask people to swipe, and older slides that do show a warning. 

**Music:** upload tracks you have a license for in **Brand kit → Music**, each with a mood. The worker mixes one into every Reel, the one used longest ago first, so tracks take turns. A playbook can keep to one mood or go without music (`playbooks.reel_mood`). On the review page you can listen and change the track; that swaps only the sound (`change_reel_music`, a quick job). Posts that are already approved keep what was approved. Without tracks, Reels are silent.

**Music composed by Claude:** a playbook set to **Composed by Claude**, or the **Compose with Claude** button on a Reel, gets music written for its slides. Claude returns a score (notes as data, never code; `packages/core/src/score.ts`, `worker/src/composer.ts`) with one section per slide, and `worker/src/render/synth.ts` plays it with synthesised instruments: no samples, no other service. New Reels hold each slide slightly longer or shorter so that page turns land on the beat. All languages share the piece. It costs one Claude call (about $0.10 with Opus) per piece. If composing fails, a track from the brand kit is used instead.

## TikTok

TikTok accounts connect with TikTok Login Kit (**Accounts → Connect TikTok**). Posts go out through the Content Posting API (Direct Post):
- Carousels and images become **photo posts**: the caption's first line is the title (≤ 90 characters). TikTok pulls the images from signed, 2-hour links on the dashboard's verified `/m/` prefix.
- Reels become **videos**, uploaded in chunks from Storage.

Claude writes a separate TikTok caption per language from the English master. Every TikTok variant has a "Post to TikTok" panel in the review queue, built to TikTok's Content Sharing Guidelines:
- the creator's nickname;
- who can see the post (no default);
- Comment / Duet / Stitch;
- commercial-content disclosure;
- the consent line.

A post can also go out with **Send as draft** (`platform_options.mode = "draft"`): it lands in the creator's TikTok inbox, and a person finishes it in the TikTok app. It stays `publishing` with `draft_sent_at` set ("in TikTok inbox") until TikTok reports it posted or someone marks it.

The settings are checked against TikTok's live creator info when approving and again before posting. The publish id is saved, so a retry polls instead of posting twice. Access tokens (2 h) are refreshed as needed, and the 180-day refresh tokens by a daily job (`refresh_tiktok_tokens`). Stats come from `/v2/video/query/` with the 6-hourly sync. Until the TikTok app passes TikTok's audit (`TIKTOK_AUDITED=0`), posts are "Only me". Setup: [docs/SETUP.md § 7](docs/SETUP.md).

## Blog

The **Blog** page is a content factory for the product's website. It writes one article per scheduled day and publishes nothing by itself.

1. **Topics** (`blog_find_topics`): Claude searches the web for what people ask and compare, and saves ranked ideas. Near-duplicates of existing or dismissed topics are dropped. You can add your own topic, with your own numbers or experience.
2. **Article** (`blog_write_article`): research with web search, then writing, then a second pass that checks every claim against the research and the brand kit. Links the research never returned are removed. The steps run as separate jobs, so due social posts aren't held up.
3. **Approval**: a person reads, edits and publishes. The `blog_articles_guard` trigger refuses publishing to anyone but a signed-in member, the worker included.
4. **Public pages**: `/sites/<website>/blog`, `…/blog/<slug>` and `…/sitemap` are plain HTML (and XML) built in `packages/core/src/blog-page.ts`. They read through the `blog_public_articles` database function, which only returns published articles. The website rewrites its own `/blog` and `/sitemap.xml` to them.

`run_blog` runs every 15 minutes and starts the article when it's due. It skips the day while 3 articles wait for approval, and looks for new topics when fewer than 4 ideas are left. Setup: [docs/SETUP.md § 8](docs/SETUP.md).

## Ads

The **Ads** page collects competitors and the ads they show, and turns them into plans. Reading the results of our own ads comes later.

1. **Competitors** (`ads_find_competitors`): Claude reads the website and product facts, searches the web and suggests companies with a reason. A person confirms, removes or adds them.
2. **Matching** (`ads_look_up_competitor`): finds the website, Facebook Page and TikTok advertiser. When several fit, the page asks which one it is.
3. **Ads** (`ads_sync_library`, daily for every competitor through `ads_sync_all`): reads the Meta Ad Library through the `AdLibraryProvider` interface in `packages/core/src/ads/providers.ts`, so another source can be added. TikTok ads are links to its public library plus manual entry, because TikTok's terms don't allow this use of its data.
4. **Patterns** (`ads_summarize`): Claude names the angles and offers, each tied to the ads it came from. Counts and days running come from the database, not from Claude.

### Ad plans

**Ads → Plans** turns competitors' ads into campaigns, scripts and a paused draft in Meta Ads. It works for every workspace: the product comes from the brand kit, the rest from the form. Code is in `packages/core/src/ad-plan/` (rules, prompts, checks) and `worker/src/ads/plans.ts` (jobs).

1. **Analysis** (`ads_plan_analysis`): ads with the same words become one message. Code counts the signals (days running, number of ads, breaks and returns, reach), Claude searches the web for organic videos and missed rivals, then names patterns, gaps and three campaigns. Spend, clicks and costs of competitors aren't public, so text about them is sent back once and then dropped. Code lowers a confidence the ads don't support, and writes the list of what couldn't be checked.
2. **Stop**: nothing goes on until a person chooses a campaign.
3. **Scripts** (`ads_plan_scripts`): a screen recording, a brief for a real creator, an AI video with prompts, and a carousel. A check looks for gaps in time, too many words, banned claims, numbers that aren't in the product facts, and wording copied from a competitor's ad. What Claude doesn't fix is shown to the person.
4. **Setup** (`ads_draft_check`): is the ad account active, the app registered with Meta, installs tracked, a Page connected? If something is missing, the page says how to fix it. It never builds another kind of campaign instead. The setup can always be entered by hand.
5. **Stop**: an owner approves exactly the setup they see. `approve_ad_draft()` compares its hash, and a trigger keeps an approved setup from changing.
6. **Draft** (`ads_draft_create`): one new campaign and its ad sets, all paused. `worker/src/ads/meta-ads.ts` refuses every status but `PAUSED` and has no call that switches on, changes or deletes anything. Each object is recorded before the call and its ID is Meta's idempotency key, so a retry can't create a second campaign. Ads aren't created: they need the finished videos.

**Suggest ads**, the button at the top of the Ads page, is the short way (`ad_plans.kind = 'ads'`, job `ads_plan_ideas`). It needs only a country and an audience, and takes both from the last plan.

1. It reads the competitors as in step 1, but asks for no campaigns. An analysis for the same country is used again for 7 days, whoever the ads are for, unless competitors, ads or video openings were added by hand since.
2. Claude writes six ads, the best fit first: each one script, with prompts for a video tool or a brief for a creator. It also gets the active pain points of the Audiences page and the ads suggested before. The checks are those of the scripts, and code counts how strong the signals behind each ad are. An idea says whether competitors use it, use something close, or don't use it at all: the further away, the lower its signals can be, so strong ads of a rival never vouch for an idea that rival doesn't use.
3. **More like this** adds three variations of one ad to the end of the list.
4. A person ticks up to six ads and enters the budget. They share one ad set, so a small budget isn't split. From there it goes on with steps 4 to 6.

### Audiences of ads

**Ads → Audiences** answers three questions, and finds ads worth learning from for each audience. The code is in `packages/core/src/ads/audience.ts` (counting) and in `users.ts`, `audiences.ts` and `interests.ts` of `packages/core/src/ad-plan/` (Claude).

1. **Who competitors target.** The Meta Ad Library gives the ages, gender and places a company chose, and the people its ads reached by age and gender (EU, UK and Brazil only). Each refresh saves them with the ad (`ads_library_ads.targeting` and `reach_by_age`), and two views add them up per competitor. Most companies leave their choice wide, so whom the ads reached says more. Interests, customer lists and results aren't public.
2. **Who their users are.** Part of the `ads_suggest_audiences` job: it reads the App Store reviews of competitors (the same apps as pain points from reviews), those that say something about the writer first, and Claude collects who the writers are, what they're into, what they want and what gets in their way. Code keeps a finding only if at least two reviews of that app show it and a quote really stands in one of them, and drops private matters such as health or religion. Reviews themselves aren't stored. Without reviews the job goes on with the ads alone.
3. **Suggest audiences** (the same job): Claude reads the words of the ads, says whom each competitor speaks to, and suggests three or four audiences for our own ads. No web search. Only adults, never chosen by gender or anything private. Code checks that every reading points to an ad of that competitor, caps the strength as for suggested ads, and counts which share of the adults each competitor reached is in the suggested ages. One list per workspace in `ads_audience_ideas`; a new one replaces it.

   Each audience comes with interests for Meta Ads Manager. Claude proposes words, code looks them up in Meta's own list (`search?type=adinterest`, any connected Meta login), and Claude picks from what was found. Interests of more than 200 million people are left out: any one of the chosen interests is enough for Meta, so a huge one makes the others pointless.

**Suggest ads for them** starts a list of ads with that audience, its ages and its interests (`ad_plans.interests`). They can be unticked before the campaign's setup is shown, and a draft in Meta Ads uses those that are left. **Add to your audiences** copies it to the Audiences page, where posts take their topics from.

**Find top rated ad** searches everybody's video ads in the Meta Ad Library for one suggested audience (`ads_find_top_ads`, `packages/core/src/ad-plan/top-ads.ts`). Claude chooses the words to search for, code searches (the year in parts, because Meta answers with the newest ads first), and competitors' saved ads join in. Meta publishes no ratings and no results, so the order comes from what it does publish, counted by code: people of the audience's ages reached, days running, versions, and whether it was brought back. Ads that hardly reached these ages are left out. Claude then throws out what doesn't fit and says what to take over. One list per audience and kind in `ads_top_ads`; new audiences delete them.

**Find top rated AI ad** works differently, because Meta's API has no field for how an ad was made and rivals don't write it into their ads (`packages/core/src/ad-plan/ai-ads.ts`). Claude first picks the audience's rivals out of everybody the search found; confirmed competitors count anyway. Code then reads up to 300 of each rival's newest video ads and puts them in order: the one that reached the most of these people from every rival, then everybody's second, and so on. The worker opens up to 80 of them on Meta's own page (`worker/src/ads/watch.ts`), takes six pictures of each video, and Claude judges whether it was made with AI and writes down what happens. Only those ads are listed, by people reached. The pictures aren't stored, but the verdicts are (`ads_video_looks`), so no video is looked at twice and the next search goes on with the ads after them. The worker looks at 20 videos per round and then steps back in the queue, so other jobs don't wait for the whole search; between rounds the search is kept in its memory (`worker/src/ads/top-ads.ts`), and after a restart it begins again with the verdicts it saved. Opening these pages takes most of the processor time of the whole worker: a Fly.io machine with shared processors may burst for a while and then drops to a small share, so several searches in a row get slower. It is a judgement from six pictures, and the page says so.

**Make our version** starts a list of three scripts from one of these ads (`ad_plans.top_ad`), with a description of its video: written by a person, or for an AI ad by the app and corrected by a person. They take over the idea and the build-up. The check for copied words covers the ad's text and that description. Versions of an AI ad are AI videos too.

Every workspace shares one Claude key, so `ADS_PLAN_RUNS_PER_DAY` limits the runs of each, audiences and versions included. Searches for top ads cost less and have a limit of their own, three times as high.

Setup: [docs/SETUP.md](docs/SETUP.md) → 9.

## UGC outreach

The **UGC** page finds creators, sends them paid offers and tracks the replies. Details: [docs/ugc/FIND-CREATORS-PROMPT.md](docs/ugc/FIND-CREATORS-PROMPT.md).

1. **Find creators**: fill in who to find, copy the prompt into your own browsing agent (Claude, Codex, …), and get back `creators.csv`. The agent only reads public pages, slowly, signed out.
2. **Creators**: import the CSV (deduplicated by platform + handle). Creators with an email start as *New*, the rest as *Needs DM*.
3. **Draft offers**: the worker (`ugc_draft_offers`) has Claude write a first email and two follow-ups per creator from the offer under **Offer & mailbox**, in the creator's language.
4. **Approve**: a person approves each creator (or ticks several). The `ugc_creators_guard` trigger keeps people from marking anything sent.
5. **Send and track**: every 10 minutes `ugc_mail_sync` reads the inbox over IMAP (replies → *Replied*, "no"/"stop" → *Declined*, bounces → *Bounced*), then sends approved offers and due follow-ups over SMTP from the brand's mailbox. Limits: 3 emails per run and the daily limit (30 by default). Follow-ups go after 4 and 7 more days, and *No reply* after 7 more. Each email gets a fixed footer with the sender, postal address and an opt-out line. An address that was already contacted or said no is never emailed again.

The mailbox uses an app password, kept in Vault (`set_ugc_mailbox_password`; only the service role can read it). A rejected password stops that mailbox until it's saved again, so the account isn't locked by retries.

## Running locally

Prerequisites: Node 22 (`nvm use`), pnpm 9 (`corepack enable`), Docker Desktop, and the Supabase CLI.

```bash
pnpm install
supabase start            # prints the API URL, publishable key and secret key
supabase db reset         # applies supabase/migrations
cp .env.example .env      # fill in the keys from `supabase status`, plus ANTHROPIC_API_KEY and META_*
```

Then run the two processes in separate terminals:

```bash
pnpm dev:web              # http://localhost:3000; magic-link emails land in Mailpit at http://127.0.0.1:54324
```

```bash
pnpm dev:worker           # polls the jobs table
```

First use:

1. Go to **Brand kit** and create the brand (product facts, voice, banned claims, CTA, App Store link), then add glossary terms such as `Flashblock` with "never translate".
2. Go to **Accounts**, choose **Connect Instagram**, and set each account's locale, timezone and posting times.
3. Go to **Upload**, add media, and choose **Generate captions & upload**. You land on the review grid for that brief.

Instagram has to download media from a public URL. A local Supabase (`127.0.0.1`) can't be reached from Meta, so real publishing needs a hosted Supabase project, or a tunnel to the local API. To try the whole flow locally without posting, set `IG_DRY_RUN=1`.

### Checks

```bash
pnpm test                 # vitest: caption schema/validation, slotting, status machine (and its SQL twin), publisher state machine with a fake Graph API, job loop, copywriter retry loop
pnpm build                # typecheck + build every package (worker bundle → worker/dist)
pnpm --filter web lint
```

The tests that make a real video need ffmpeg (`brew install ffmpeg`, or `FFMPEG_PATH`) and are skipped without it.

Database smoke test (on an empty local database): checks covering RLS, the status guard, publish-job triggers, Vault token access and `claim_job`. It runs as the real `anon`, `authenticated` and `service_role` roles in one transaction that is rolled back. It first opens up every permission, as the live project once did, and then checks that the migrations close them again; a new table or grant must be added to its list of expected permissions:

```bash
docker exec -i supabase_db_marketing-autopilot psql -U postgres -v ON_ERROR_STOP=1 < supabase/tests/smoke.sql
```

The ads jobs also have tests against a real local database, with Claude and Meta faked. They are skipped unless you name one (values from `supabase status`), and refuse a database on another machine:

```bash
TEST_SUPABASE_URL=http://127.0.0.1:54321 TEST_SUPABASE_SERVICE_KEY=<service role key> pnpm exec vitest run worker/src/ads
```

### Worker in Docker

```bash
docker build -f worker/Dockerfile -t marketing-autopilot-worker .
```

```bash
docker run --env-file .env marketing-autopilot-worker
```

The worker is a plain long-running process: don't run it in Supabase Edge Functions, which stop at 150 s. Run **one** copy. It works in lanes (`worker/src/jobs.ts`):

- **One slow lane** for templates, playbook posts, Reels, blog articles and competitor searches, one job at a time.
- **Three fast lanes** for everything else: captions, publishing, stats, UGC email. `WORKER_FAST_LANES` changes the number, which also caps how many jobs talk to Claude at once.

A running job renews its lock every minute. One that hasn't for 5 minutes was cut off (a crash or a deploy) and starts again. Picking posting times and refreshing TikTok logins use locks inside the process (`worker/src/locks.ts`), so a second copy would need those moved to the database first.

## Security notes

- The Claude API key, the Supabase secret key and the IG tokens are only read server-side, by the worker and by Next.js route handlers and server actions.
- Long-lived IG tokens live in **Supabase Vault**. `store_account_token` and `get_account_token` are `SECURITY DEFINER` functions that only `service_role` can execute. A trigger stops the dashboard role from changing token fields.
- Every table has RLS: rows are visible only to their owner (`owner_id = auth.uid()`). Storage objects are limited to the user's own folder.
- A daily `pg_cron` job enqueues `refresh_ig_tokens`. Accounts that can't be refreshed are flagged `needs_reauth`, and the dashboard shows a banner for them.
