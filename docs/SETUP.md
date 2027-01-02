# Manual setup (one time)

Nothing in this repo creates Meta apps or posts anything by itself. These are the steps you do by hand.

## 1. Instagram accounts → Business or Creator

On each account (e.g. @flashblock, @flashblock.es), go to **Settings → Account type and tools → Switch to professional account**, and choose Creator or Business. Publishing through the API only works for professional accounts. Each account must also be owned by your Meta business portfolio (business.facebook.com → Settings → Accounts → Instagram accounts). A Facebook Page is **not** needed.

## 2. Meta developer app with Unified login

Meta stopped offering "API setup with Instagram login" to new apps in late 2026. New apps get **API setup with Unified login**, which runs on Facebook Login for Business.

1. Go to <https://developers.facebook.com/apps> and choose **Create app**. Under use cases, filter by **Content management** and tick **Manage messaging & content on Instagram**. Connect the business portfolio that owns your Instagram accounts; Unified login needs one.
2. On the app's dashboard, open the Instagram use case (**Customize**), then **API setup with Unified login**.
3. In **1. Configure your app**, choose **Create new configuration** and keep the template: system-user access token that never expires, an Instagram account as the business asset, and permissions that include `instagram_basic` and `instagram_content_publish`. Copy the configuration ID into `.env` as `META_LOGIN_CONFIG_ID`.
4. On the same page, under **Register a new redirect URL**, add both of these:
   - `https://localhost:3000/api/instagram/callback`
   - `https://<your-dashboard-domain>/api/instagram/callback`

   The URI must match `APP_URL` exactly, and it must be https. If the login says the URL is blocked, also add it under **Facebook Login for Business → Settings → Valid OAuth Redirect URIs**.
5. In **App settings → Basic**, copy the **App ID** and **App secret** into `.env` as `META_APP_ID` and `META_APP_SECRET`.
6. **Development mode is enough for your own accounts**: you have a role on the app as its creator. App Review and Live mode are only needed if businesses outside your portfolio connect accounts.

When you choose **Connect Instagram** in the dashboard, log in with Facebook, pick the business portfolio, and tick every Instagram account to connect. Each ticked account is added, and they share one system-user token.

## 3. Supabase project

1. Create a project at <https://supabase.com/dashboard>.
2. Link the repo and push the migrations:

   ```bash
   supabase link --project-ref <ref>
   ```

   ```bash
   supabase db push
   ```

   This creates the tables, RLS, the private `media` bucket, the Vault functions and the `pg_cron` jobs. If `pg_cron` or `supabase_vault` isn't enabled yet, enable both under **Database → Extensions** first.
3. Under **Authentication → URL configuration**, set **Site URL** to your dashboard URL, and add `https://<domain>/auth/callback` to **Redirect URLs**.
4. Under **Authentication → Providers → Email**, keep magic links on. Turn off "Allow new users to sign up" once your own user exists, or rely on `ALLOWED_EMAILS`.
5. Under **Project Settings → API keys**, copy the publishable key into `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, the secret key into `SUPABASE_SERVICE_ROLE_KEY`, and the URL into both `NEXT_PUBLIC_SUPABASE_URL` and `SUPABASE_URL`.
6. Storage: set **Global file size limit** to 300 MB in Storage → Settings (needs the Pro plan; Free stops at 50 MB). Videos are deleted two weeks after their last post is published. Instagram fetches media from the signed URLs the worker creates, so the project URL must be publicly reachable. The hosted Supabase URL is.

## 4. Claude API

Create a key at <https://console.anthropic.com/> and set `ANTHROPIC_API_KEY`. This is only needed by the worker. The models default to `claude-opus-5-5` (master copy) and `claude-sonnet-5-5` (per-locale transcreation). Override them with `CLAUDE_MASTER_MODEL` and `CLAUDE_LOCALIZE_MODEL`.

## 5. Environment variables

Copy `.env.example` to `.env` at the repo root; every variable is documented there. In production:

- **Dashboard** (for example on Vercel), set: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_URL`, `ALLOWED_EMAILS`, `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID` (and `META_ADLIB_LOGIN_CONFIG_ID` for section 9).
- **Worker** (Docker on Fly.io, Railway, or your Mac), set: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, and optionally the model and tuning variables.

## 6. First run checklist

- [ ] Sign in with a magic link (an email in `ALLOWED_EMAILS`).
- [ ] Brand kit saved. Glossary has the product name set to "never translate".
- [ ] Every IG account connected, each with locale, timezone and posting times set.
- [ ] Worker running (logs show `worker started`).
- [ ] Upload one image to one account with `IG_DRY_RUN=1`, approve it, and watch it go `scheduled → published (dry run)`.
- [ ] Set `IG_DRY_RUN=0` and do a real post to a test account.
- [ ] TikTok (optional): see section 7.

## 7. TikTok (optional)

Marketing Autopilot posts carousels to TikTok as **photo posts** (up to 35 images) and reels as **videos**, through TikTok's Content Posting API (Direct Post). Each TikTok post has its own settings in the review queue (who can see it, comments/duet/stitch, commercial-content disclosure, consent). TikTok requires these before it approves the app.

1. **Create the app.** Go to [developers.tiktok.com](https://developers.tiktok.com) → Manage apps → Connect an app. Fill in the app name, icon, category, description, Terms of Service URL (`https://flashblock.app/terms`), Privacy Policy URL (`https://flashblock.app/privacy`) and platform **Web** (website URL = your dashboard).
2. **Add products:**
   - **Login Kit.** Redirect URI: `https://<dashboard>/api/tiktok/callback` (for local tests also `http://localhost:3000/api/tiktok/callback`, if TikTok accepts it in Sandbox).
   - **Content Posting API.** Turn on **Direct Post**.
3. **Scopes:** `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.publish`, `video.upload` (drafts), `video.list`.
4. **Verify the media URL prefix (needed for photo posts).** TikTok only pulls photos from a verified domain or URL prefix.
   - In the app → Content Posting API → URL properties → add the URL prefix `https://<dashboard>/m/`.
   - TikTok gives you a verification file name and its content. Set them as `TIKTOK_VERIFY_FILE` and `TIKTOK_VERIFY_CONTENT` on Netlify, redeploy, then click Verify. The dashboard serves the file at `/m/<name>`. Sandbox and Production each have their own list of URL properties and their own file: put a second file in `web/public/m/`.
5. **Secrets.** Generate one shared secret with `openssl rand -hex 32`.
   - **Netlify (dashboard):** `TIKTOK_CLIENT_KEY`, `TIKTOK_CLIENT_SECRET`, `MEDIA_PROXY_SECRET`, `TIKTOK_VERIFY_FILE`, `TIKTOK_VERIFY_CONTENT`, `TIKTOK_AUDITED=0`.
   - **Fly (worker):**
     ```bash
     fly secrets set TIKTOK_CLIENT_KEY=… TIKTOK_CLIENT_SECRET=… MEDIA_PROXY_SECRET=… MEDIA_PROXY_BASE_URL=https://<dashboard>/m TIKTOK_AUDITED=0
     ```
6. **Test in Sandbox.**
   - Add your TikTok account as a target user of the Sandbox app.
   - Set the TikTok account to **private**: unaudited apps can only post "Only me" from private accounts, at most 5 accounts per 24 hours.
   - Connect it on the Accounts page, upload a test image, pick "Only me" and approve.
   - For a dry run first, set `TIKTOK_DRY_RUN=1` on the worker.
7. **Apply for the audit** (app → Submit for review). TikTok wants a screen recording of the whole flow:
   - connecting the account;
   - the review card's "Post to TikTok" panel (nickname, privacy choice, interactions, commercial disclosure, consent line);
   - approving;
   - the post appearing on TikTok.

   After approval, set `TIKTOK_AUDITED=1` on both Netlify and Fly. From then on posts can be public.

### Send as draft

In the review queue, each TikTok post can go out as **Post directly** (Direct Post, above) or **Send as draft**. A draft goes to the account's TikTok inbox at the scheduled time; you open it in the TikTok app, choose the settings and post it.

- Accounts connected before drafts were added need **Reconnect** once, to allow `video.upload`.
- Photo drafts keep their title and description. TikTok takes no caption for a video draft, so copy it from the review card.
- TikTok allows at most 5 unposted drafts per 24 hours. When the inbox is full, the draft waits a day.
- The post shows as **in TikTok inbox** until TikTok reports it posted (checked for 7 days), or until you click **I posted it** / **I won't post it**. Stats need TikTok's post id, which it gives only for public posts.
- TikTok's docs list the "Only me" limit under Direct Post and don't say whether it covers drafts from an unaudited or Sandbox app. Check with a real post before relying on it.
- Photo drafts also need the verified `/m/` prefix and `MEDIA_PROXY_*`.

Notes:
- TikTok logins renew automatically: access tokens last 2 hours, and the worker refreshes them. The 180-day refresh token is renewed by a daily job, so an account stays connected as long as it's in use.
- TikTok allows about 15 Direct Posts per account per day. When the limit is hit, the post waits and tries again the next day.
- Stats (views, likes, comments, shares, followers) are read with the Instagram stats every 6 hours.

## 8. Blog (optional)

1. **Brand kit**: fill in the App Store link (the articles' download button) and keep the product facts current. Claude states nothing about the product that isn't there.
2. **Blog → Settings**: the website (`flashblock.app`), the author shown, the line about the app, what to write about, and the schedule.
3. **The website** needs three rewrites to the dashboard. On Netlify, in the website's `netlify.toml`:

   ```toml
   [[redirects]]
     from = "/blog"
     to = "https://<dashboard>/sites/<website>/blog"
     status = 200
     force = true
   ```

   and the same for `/blog/*` → `/sites/<website>/blog/:splat` and `/sitemap.xml` → `/sites/<website>/sitemap`. Add a `robots.txt` that allows crawlers and names the sitemap. The dashboard's own `robots.txt` keeps the dashboard out of search engines.
4. **Google Search Console** and **Bing Webmaster Tools**: add the website and submit `https://<website>/sitemap.xml`.

Web search must be allowed for the Claude API organization (Claude Console → Settings → Capabilities). It costs $10 per 1,000 searches on top of the tokens; an article uses up to 10 searches and a topic search up to 12.

A published change shows on the website within about 5 minutes, because Netlify keeps a copy for that long.

## 9. Ads (optional)

### Competitors

Suggestions, pasted lists, TikTok links and ads added by hand work without any setup. Reading competitors' Meta ads needs these steps:

1. **Confirm your identity** at [facebook.com/ID](https://www.facebook.com/ID) with the Facebook account that will connect. Meta can take a few days.
2. In the Meta app from section 2, open **Facebook Login for Business → Configurations** and create a second configuration: a **user access token** with the permission `ads_read` only. Keep the Instagram one as it is.
3. Under **Facebook Login for Business → Settings → Valid OAuth Redirect URIs**, add `https://<your APP_URL host>/api/ads/meta/callback`.
4. Set `META_ADLIB_LOGIN_CONFIG_ID` on the dashboard, then choose **Ads → Connect Meta** as a workspace owner.

The login lasts about 60 days. The Ads page warns a week before it ends; connect again to renew it. Ads are refreshed once a day.

- Meta only gives ads that reached the EU, the UK or Brazil in the past year, and not their button, landing page or picture. Cards link to the public Ad Library for the picture.
- Finding competitors and matching names use Claude with web search ($10 per 1,000 searches, plus tokens).
- Meta's [Ad Library API page](https://www.facebook.com/ads/library/api/) limits sharing the raw data to people who also confirmed their identity and accepted its Platform Policy. Check this before inviting teammates to a workspace that uses it.
- To try the page before Meta approves you, set `ADS_SAMPLE_DATA=1` on a local worker.

### Plans and paused drafts

Plans, campaign ideas, scripts and the settings to enter by hand need no setup. `ADS_PLAN_RUNS_PER_DAY` on the worker (default 8) limits how many Claude runs one workspace can start in 24 hours. **Suggest ads** counts as one run, or as two if the competitors' ads have to be read first. In December 2026 an analysis cost about $0.85 of Claude credit and the scripts about $0.15. Six suggested ads cost about $1 when the competitors had to be read first (4 to 5 minutes), about $0.25 when they had been read that week (90 seconds), and three variations of one ad about $0.15. **Suggest audiences** counts as one run and cost about $0.40 (2 minutes): it reads App Store reviews of similar apps as well. Its interests come from Meta's own list, and the login for the ad library (`ads_read`) is enough for that. **Find top rated ad** cost about $0.10 (one minute, about 75 calls to Meta). **Find top rated AI ad** cost about $0.55 (2 to 5 minutes, about 100 calls to Meta): it opens up to 80 of rivals' videos in Chrome and Claude looks at six pictures of each. Both have a daily limit of their own, three times `ADS_PLAN_RUNS_PER_DAY`, and need the login for the ad library. Three scripts with **Make our version** count as one run and cost $0.10 to $0.25. All of it is paid by the one key on the worker.

To let the app create the paused campaign itself:

1. In the Meta app, open **Facebook Login for Business → Configurations** and create a third configuration: a **user access token** with `ads_management`, `ads_read` and `pages_show_list`. If `ads_management` isn't offered, add the Marketing API use case to the app first. Keep the other two configurations as they are, so reading competitors' ads never has the right to change anything.
2. The return address is the same as above: `https://<your APP_URL host>/api/ads/meta/callback`.
3. Set `META_ADS_LOGIN_CONFIG_ID` on the dashboard. Then open a plan with finished scripts, or a list of ads with some picked, and choose **Connect Meta Ads** as a workspace owner.

- **Who can use it:** without Meta's App Review, only people with a role in your Meta app, for ad accounts they manage. For other people's accounts, `ads_management` needs Advanced Access and your business has to be verified. Until then they enter the setup by hand.
- **Install ads need** the iPhone app registered with Meta, installs reported by Meta's SDK (version 8 or newer) or a measurement partner, and a Facebook Page. The page checks this and says what is missing.
- **The app creates** one campaign and its ad sets, paused. Add the ads in Ads Manager when the videos are finished, and switch the campaign on there.
