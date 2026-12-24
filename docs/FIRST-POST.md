# From zero to your first real Instagram post

This is the shortest path to a real post. It uses a **hosted Supabase** project, which Instagram needs so it can download your media, and runs the **dashboard and worker on your Mac**. Do the steps in order.

Estimated time: about 45 minutes. You'll use the Instagram app on your phone in step 1.

---

## Step 0: Tools on your Mac (5 min)

The repo needs Node 22, and your Mac has Node 20. Run each of these in the repo folder:

```bash
cd ~/mobile_apps/marketing-autopilot
```

```bash
nvm install 22 && nvm use 22
```

```bash
corepack enable && pnpm install
```

```bash
supabase login
```

The last command opens the browser so you can sign in to Supabase.

---

## Step 1: Make the Instagram account professional (2 min, phone)

Start with **one** test account. Add the others once the first post works.

1. In Instagram, open your profile and tap **☰**, then **Account type and tools**, then **Switch to professional account**.
2. Pick **Creator** or **Business** and finish the wizard. You can skip connecting a Facebook Page.

---

## Step 2: Create the Supabase project (10 min, browser)

1. Go to <https://supabase.com/dashboard>, choose **New project**, and name it `marketing-autopilot`. Pick the region nearest to you, and **save the database password**.
2. Once the project is ready, copy the **project ref** from the URL (`supabase.com/dashboard/project/<ref>`).
3. Back in the terminal, link the repo and push the migrations:

   ```bash
   supabase link --project-ref <ref>
   ```

   ```bash
   supabase db push
   ```

   When asked for the database password, use the one from step 2.1. The push should apply 3 migrations. If it complains about `pg_cron` or `vault`, go to **Database → Extensions**, enable **pg_cron** and **supabase_vault**, and run `supabase db push` again.
4. Go to **Authentication → URL Configuration**:
   - **Site URL:** `https://localhost:3000`
   - **Redirect URLs:** add `https://localhost:3000/auth/callback`
5. Go to **Project Settings → API Keys** and keep the tab open for step 5. You'll need the **Project URL**, the **Publishable key** (`sb_publishable_…`) and the **Secret key** (`sb_secret_…`).

---

## Step 3: Create the Meta app with Unified login (10 min, browser)

Meta stopped offering "API setup with Instagram login" to new apps in late 2026. New apps get **API setup with Unified login**, which runs on Facebook Login for Business. It needs the Instagram account to be owned by your business portfolio.

1. Go to <https://developers.facebook.com/apps> and choose **Create app**.
   - **Use cases:** filter by **Content management** and tick **Manage messaging & content on Instagram**. Nothing else.
   - **Business:** pick the business portfolio that owns the Instagram account.
   - **Requirements:** nothing to do. Finish and create the app.
2. On the app's **Dashboard**, click **Customize the Manage messaging & content on Instagram use case**, then **API setup with Unified login**.
3. In **1. Configure your app**, choose **Create new configuration** and keep the template defaults: a system-user access token that never expires, an Instagram account as the business asset, and permissions that include `instagram_content_publish`. Copy the **configuration ID**.
4. On the same page, under **Register a new redirect URL**, add exactly this and choose **Save**:

   ```
   https://localhost:3000/api/instagram/callback
   ```

5. In the left menu, open **App settings → Basic** and copy the **App ID** and **App secret**.
6. Leave the app in **Development** mode. You have a role on the app as its creator, so you can connect your own portfolio's accounts without App Review.

---

## Step 4: Get a Claude API key (2 min)

At <https://console.anthropic.com/settings/keys>, choose **Create key** and copy it. Make sure the account has billing or credits set up.

---

## Step 5: Fill in `.env` (3 min)

```bash
cp .env.example .env
```

```bash
open -e .env
```

Set these values and leave everything else as it is:

| Variable | Value |
|---|---|
| `NEXT_PUBLIC_SUPABASE_URL` | Project URL from step 2.5 (`https://<ref>.supabase.co`) |
| `SUPABASE_URL` | Same as above |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | `sb_publishable_…` |
| `SUPABASE_SERVICE_ROLE_KEY` | `sb_secret_…` |
| `APP_URL` | `https://localhost:3000` |
| `ALLOWED_EMAILS` | The email address you'll sign in with |
| `META_APP_ID` / `META_APP_SECRET` | From step 3.5 |
| `META_LOGIN_CONFIG_ID` | From step 3.3 |
| `ANTHROPIC_API_KEY` | From step 4 |
| `IG_DRY_RUN` | `1`, for the rehearsal first |

---

## Step 6: Start the dashboard and worker (2 min)

Use two terminal tabs.

**Tab 1, the dashboard.** This uses HTTPS on localhost so the Instagram redirect works:

```bash
pnpm --filter web dev --experimental-https
```

The first run may ask for your Mac password to trust a local certificate. When it's ready it shows `https://localhost:3000`.

**Tab 2, the worker:**

```bash
pnpm dev:worker
```

Wait until the log shows `worker started`.

---

## Step 7: Set up in the dashboard (10 min)

1. Open <https://localhost:3000>, enter your email, and click the link in the email you receive. Hosted Supabase sends a few emails per hour on the free tier; if one doesn't arrive, wait and try again.
2. On **Brand kit**, fill in the product facts, voice, banned claims, CTA and App Store link, then save. In **Glossary**, add `Flashblock` with **never translate**.
3. On **Accounts**, choose **Connect Instagram** and continue with Facebook. Pick your business portfolio and tick the Instagram account(s) to connect. You'll come back to the dashboard with each ticked account listed.
4. On the account, set its **locale** (for example `en-US`), **timezone** and **posting times**. Add one time about 1–2 hours from now, because slots start at least 60 minutes in the future.

---

## Step 8: Rehearsal (dry run, nothing is posted) (5 min)

1. On **Upload**, add one image, select the account and choose **Generate captions & upload**.
2. In Tab 2, the worker log shows the job. After about 20–60 s you'll see the variant in the **review queue**.
3. Read and edit the caption. To avoid waiting, also change the variant's slot to a couple of minutes from now.
4. Choose **Approve**. The status goes `approved → scheduled`.
5. At the slot time the status goes `publishing → published (dry run)`. Nothing was sent to Instagram.

---

## Step 9: First real post

1. In `.env`, set `IG_DRY_RUN=0`.
2. Restart the worker: in Tab 2 press `Ctrl+C`, then run `pnpm dev:worker`.
3. Repeat step 8 with a new image. When the slot time arrives, the variant shows **published** with a permalink. Open the link to see the post on Instagram.

---

## If something goes wrong

| Symptom | Fix |
|---|---|
| Meta says the redirect URL is blocked or invalid | The URI in step 3.4 must be exactly `https://localhost:3000/api/instagram/callback`, and `APP_URL` must be `https://localhost:3000`. If it still fails, also add it under **Facebook Login for Business → Settings → Valid OAuth Redirect URIs** |
| "No Instagram account was shared" | In the Meta login, tick the Instagram account. If it isn't listed, it isn't owned by the business portfolio, or it isn't a professional account (step 1) |
| Magic link opens `http://…` or fails | The Site URL and Redirect URL in step 2.4 must use `https://localhost:3000` |
| Variant goes **failed** with a media error | Instagram couldn't fetch the image. Check you're on hosted Supabase (not `127.0.0.1`), and use JPEG at 1080 px wide or less |
| Captions never appear | Check the worker log for an Anthropic error (key or billing) |
| `supabase db push` asks to "repair" migrations | Run `supabase migration list`, then message the build session with the output |

## After the first post works

- Connect the remaining IG accounts: make each one professional (step 1), add it to the business portfolio, then choose **Connect Instagram** again and tick all of them.
- Later: deploy the dashboard (Vercel) and the worker (Fly.io/Railway). That needs a real https domain added to the Meta redirect URIs and to Supabase. This is a separate step, ask when ready.
