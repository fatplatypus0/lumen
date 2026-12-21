# Put Lumen online (GitHub → Vercel, with Turso + Vercel Blob)

When you're done you'll have a private website, e.g. `https://lumen-yourname.vercel.app`, that only opens with your password. Your decks live in **Turso** (the database) and your PDFs in **Vercel Blob**, so nothing is lost when Vercel restarts the server.

Everything below fits in the free plans. Vercel's free "Hobby" plan is for personal, non‑commercial use. That matches a study app just for you.

You'll need about 20 minutes and:

- a GitHub account
- a Vercel account (sign in with GitHub)
- a Turso account (sign in with GitHub)
- `git` and Node.js 22+ installed on your computer (Node is only needed if you want to run Lumen locally; the repo pins 22 in `.nvmrc`, CI and the Dockerfile)

---

## While Vercel is paused: free test hosting on Render

> **Full step-by-step guide: [`RENDER.md`](RENDER.md)** — Turso setup, env vars, what's saved where, troubleshooting. The summary below is the short version.

If your Vercel team is paused (e.g. the Hobby fair-use Edge Requests pause), you can test Lumen on **Render's free web service** in about five minutes. The repo root has a `render.yaml` Blueprint, so Render does the setup for you:

1. Create a free account at <https://render.com> (sign in with GitHub).
2. In the dashboard choose **New → Blueprint**, select the `lumen` repository, and pick the branch you want to deploy (e.g. `arena/cced862c-lumen` for work in progress, or `main` once merged).
3. Render reads `render.yaml`: it installs with `npm ci`, builds the UI (`npm run build`), and starts the server (`npm start`, health check at `/api/health`).
4. When prompted, set **`LUMEN_PASSWORD`** — strongly recommended, since the `*.onrender.com` URL is public and anyone with it could otherwise open the app. You can also paste `TURSO_DATABASE_URL` / `TURSO_AUTH_TOKEN` here (see the caveat below).
5. Click **Deploy**. When it finishes you get `https://lumen-xxxx.onrender.com` → sign in with your password → **Try it with a sample chapter**.

Free-tier caveats (per Render's docs):

- The service **spins down after 15 minutes** without traffic and takes about a minute to wake on the next visit (Render shows a loading page meanwhile). It shares **750 free instance-hours per month** per workspace; spun-down time doesn't count.
- The filesystem is **ephemeral**: the local SQLite database and uploaded files are wiped on spin-down, restart, or redeploy. To keep decks and progress between restarts, paste your Turso variables in step 4 (uploads stay local-only unless `BLOB_READ_WRITE_TOKEN` is also set). For testing the UI, the defaults are fine.
- Every push to the deployed branch auto-deploys (`autoDeploy`).

Prefer a container host (Koyeb, Fly.io, …)? The repo's `Dockerfile` builds the same app (`npm run build` + `npm start`, port from `PORT`, default 3000).

When the Vercel pause lifts, just return to the steps below — nothing about Lumen changes, only the host.

---

## 1. Push the code to GitHub

1. On GitHub, click **New repository**. Name it `lumen`, select **Private**, and **don't** add a README or .gitignore. Click **Create repository**.
2. On your computer, open a terminal in the unzipped `lumen` folder and run:

```bash
git init -b main
git add .
git commit -m "Lumen"
git remote add origin https://github.com/YOUR-USERNAME/lumen.git
git push -u origin main
```

`.gitignore` already keeps out `node_modules`, the build output, local data (`data/`), backups (`*.lumen`) and any `.env` files. Your API keys never go to GitHub.

## 2. Create the database (Turso)

**Using the website (easiest):**

1. Go to <https://app.turso.tech> and sign in with GitHub.
2. Click **Create Database**. Set the name to `lumen` and the location to **AWS EU West (Ireland)**, `aws-eu-west-1`. That's the closest to Ethiopia, and it matches the server region set in `vercel.json` (`dub1`, Dublin).
3. Open the database and copy its **URL**. It looks like `libsql://lumen-yourname.aws-eu-west-1.turso.io`.
4. Click **Create Token** (read & write, no expiry) and copy it. It's a long string starting with `ey…`. You'll only see it once.

**Or using the Turso CLI:**

```bash
turso auth login
turso db create lumen --location aws-eu-west-1
turso db show lumen --url        # → TURSO_DATABASE_URL
turso db tokens create lumen     # → TURSO_AUTH_TOKEN
```

You don't need to create any tables. Lumen creates them on first start.

## 3. Import the project into Vercel

1. Go to <https://vercel.com/new> and import your `lumen` GitHub repository. (If it isn't listed, click **Adjust GitHub App Permissions** and give Vercel access to it.)
2. Leave **Framework Preset**, **Build** and **Output** settings alone. `vercel.json` sets them.
3. Open **Environment Variables** and add these:

| Name | Value |
|---|---|
| `TURSO_DATABASE_URL` | the `libsql://…` URL from step 2 |
| `TURSO_AUTH_TOKEN` | the token from step 2 |
| `LUMEN_PASSWORD` | the password you'll sign in with. Make it long, e.g. a sentence |
| `LUMEN_SECRET` | recommended: any long random string (e.g. from a password generator). It encrypts your saved AI keys, and means changing the password later won't make you re-enter them |
| `CRON_SECRET` | recommended: another long random string. It lets the daily scheduled sweep (already configured in `vercel.json`) resume interrupted uploads/lessons even while you're away |

4. Click **Deploy** and wait about 1–2 minutes.

When you open the site now, you'll see a red **"Setup problem: no file storage"** banner. That's expected, because file storage comes next.

## 4. Add file storage (Vercel Blob)

1. In your Vercel project, open the **Storage** tab, click **Create**, then **Blob**.
2. Name it `lumen-files`. If asked for a region, choose **Dublin (dub1)**.
3. **Public** or **Private** both work. Lumen checks which one your store is the first time you sign in.
   - **Public:** big PDFs load straight from Vercel's file network. Files have long random names that are never listed anywhere.
   - **Private:** every file needs a signed link that Lumen creates for you.
4. Connect the store to the project for Production and Preview.
   - Vercel adds `BLOB_STORE_ID` and `BLOB_WEBHOOK_PUBLIC_KEY`, and gives each request a short-lived login token (OIDC).
   - Older connections add `BLOB_READ_WRITE_TOKEN` instead. Lumen works with either.
5. Go to **Deployments**, click **⋯** next to the latest deployment, then **Redeploy**. Environment changes only apply after a redeploy.

## 5. First sign‑in

1. Open your site (the domain is on the project's overview page) and sign in with `LUMEN_PASSWORD`.
2. Go to **Settings → AI providers** and add your Gemini key again. Your local copy's keys are not uploaded. Suggested setup:
   - Provider 1: Gemini, model `gemini-3.5-flash`
   - Provider 2: Gemini, model `gemini-3.5-flash-lite` (the daily-limit backup)
3. Pick your theme. It's saved in the database, so it follows you to any device.
4. Click **Try the sample**, or create a deck from a PDF.

The green/red Gemini status in Settings and Savant Mode works exactly as it does locally.

---

## Updating later

Make changes, then:

```bash
git add . && git commit -m "what changed" && git push
```

Vercel rebuilds and deploys automatically in about a minute. Your decks and files are untouched, because they live in Turso and Blob, not in the code.

## Good to know

- **Long jobs.** A Vercel function can run for at most 5 minutes. If a very large PDF or a Savant course needs longer, Lumen saves its progress and continues on the next request.
  - While Lumen is showing something being prepared (the library, a deck or a Savant course), the page checks in every 2–3 seconds, so in practice it keeps going on its own. Any click in the app nudges it too.
  - If you close the tab, the job pauses and resumes the next time you open Lumen. Nothing is redone from the start.
- **Big PDFs.** Files go straight from your browser to Blob storage, so the size isn't limited by Vercel's 4.5 MB request cap. Files over 8 MB upload in parts.
- **Sign out** is in Settings → Account. You stay signed in for about 6 months per browser.
- **Changing the password.** Edit `LUMEN_PASSWORD` in Vercel → Settings → Environment Variables, then redeploy. All existing sessions are signed out. (Saved AI keys stay readable as long as `LUMEN_SECRET` is set; without it, enter them again in Settings after a password change.)
- **Backup/restore buttons** are hidden online. Your data is already in Turso and Blob, and Turso keeps point‑in‑time history.
- **Running locally** still works the old way: `npm ci && npm run build && npm start`, then open <http://localhost:3000>.
  - Locally Lumen uses the `data/` folder, has no password and keeps the backup buttons.
  - Local and online data are separate.

## If something goes wrong

| What you see | Fix |
|---|---|
| Red **Setup problem** banner | It names the missing piece: Turso URL/token or Blob store. Add it in Vercel, then **Redeploy**. |
| **"Lumen is locked"** screen | `LUMEN_PASSWORD` isn't set in Vercel. Add it and redeploy. |
| Banner says **"Lumen can't write to your Vercel Blob store: …"** | The store is connected, but Vercel's login for it isn't reaching Lumen. In the Blob store's **Projects** tab, use **⋯ → Update Project Connection** and include Production. Then redeploy. |
| **"Deployment Blocked … commit email could not be matched to a GitHub account"** | On the Hobby plan Vercel only deploys commits whose **author email** belongs to your GitHub account. Commit with the email from your GitHub settings (or your `ID+username@users.noreply.github.com` address): `git config user.email "you@example.com"`. Already-pushed commits can be fixed with a new, correctly-authored commit on top. |
| Anything else | Vercel project → **Logs**. Lumen prefixes its messages with `[ingest]`, `[savant]` or `[llm]`. |
