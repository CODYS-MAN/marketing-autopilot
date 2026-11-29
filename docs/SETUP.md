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
6. Storage: Instagram fetches media from the signed URLs the worker creates, so the project URL must be publicly reachable. The hosted Supabase URL is.

## 4. Claude API

Create a key at <https://console.anthropic.com/> and set `ANTHROPIC_API_KEY`. This is only needed by the worker. The models default to `claude-opus-5-5` (master copy) and `claude-sonnet-5-5` (per-locale transcreation). Override them with `CLAUDE_MASTER_MODEL` and `CLAUDE_LOCALIZE_MODEL`.

## 5. Environment variables

Copy `.env.example` to `.env` at the repo root; every variable is documented there. In production:

- **Dashboard** (for example on Vercel), set: `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `APP_URL`, `ALLOWED_EMAILS`, `META_APP_ID`, `META_APP_SECRET`, `META_LOGIN_CONFIG_ID`.
- **Worker** (Docker on Fly.io, Railway, or your Mac), set: `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `ANTHROPIC_API_KEY`, and optionally the model and tuning variables.

## 6. First run checklist

- [ ] Sign in with a magic link (an email in `ALLOWED_EMAILS`).
- [ ] Brand kit saved. Glossary has the product name set to "never translate".
- [ ] Every IG account connected, each with locale, timezone and posting times set.
- [ ] Worker running (logs show `worker started`).
- [ ] Upload one image to one account with `IG_DRY_RUN=1`, approve it, and watch it go `scheduled → published (dry run)`.
- [ ] Set `IG_DRY_RUN=0` and do a real post to a test account.
