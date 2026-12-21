# Hosting Lumen on Render (free)

Everything you need to put this exact codebase online on Render's free plan, step by step.
No code changes required — the repo already contains a `render.yaml` Blueprint that tells
Render how to build and run Lumen.

**Result:** a private website like `https://lumen-xxxx.onrender.com` that only opens with
your password. Your decks and progress live in **Turso** (a database in Ireland), so they
survive restarts.

**Time:** ~10 minutes. **Cost:** $0 (Render free + Turso free).

**You need three free accounts** (sign in with GitHub for all three):

- GitHub — the code lives at `github.com/fatplatypus0/lumen`
- [Render](https://render.com) — hosts the running app
- [Turso](https://app.turso.tech) — stores the database permanently

**How it fits together:**

```
Your browser ──► Render (Node server: web UI + API, Frankfurt region)
                      │
                      └──► Turso database (Ireland) — decks, questions, progress
```

---

## Step 1 — Create the database in Turso (5 minutes)

Skip this and your decks will be wiped every time the server restarts. Do it first.

1. Go to <https://app.turso.tech> and sign in with GitHub.
2. Click **Create Database**. Name it `lumen`, location **AWS EU West (Ireland)**
   (`aws-eu-west-1`) — closest to Ethiopia, and next to the Render service region below.
3. Open the database and copy its **URL**. It looks like:
   `libsql://lumen-yourname.aws-eu-west-1.turso.io`
4. Click **Create Token** (read & write, no expiry) and copy it — a long string starting
   with `eyJ…`. **You only see it once** — paste it somewhere safe (password manager or
   notes app) until Step 2.

## Step 2 — Create the Render service (3 minutes)

1. Go to <https://dashboard.render.com>, sign in with GitHub, and click
   **New → Blueprint**.
2. Connect the `fatplatypus0/lumen` repository and select branch **`main`**.
3. Render reads `render.yaml` from the repo root and proposes the service for you:
   a **free** Node web service in Frankfurt that builds with `npm ci && npm run build`
   and starts with `npm start` (health check at `/api/health`). Just confirm.
4. When prompted for environment variables, fill in:

   | Variable | Value | Notes |
   |---|---|---|
   | `LUMEN_PASSWORD` | any strong password you invent | **Important.** This is what you type to log in. Without it, anyone who finds your `*.onrender.com` URL can open the app. |
   | `TURSO_DATABASE_URL` | the `libsql://…` URL from Step 1 | This is what makes your data permanent. |
   | `TURSO_AUTH_TOKEN` | the `eyJ…` token from Step 1 | Same. |

   Leave `NODE_VERSION=22` as the Blueprint sets it.

   Optional, only if you want them now (all can be added later in
   **Settings → Environment**):
   - `LUMEN_DISABLE_DEMO_SEED=1` — skips the auto-created demo deck on first run
   - `LUMEN_LLM_API_KEY`, `LUMEN_LLM_BASE_URL`, `LUMEN_LLM_MODEL` (and optionally
     `LUMEN_LLM_LIGHT_MODEL` for cheaper grading tasks) — AI provider via
     environment. **Recommended instead:** add AI providers inside the app later
     (Settings → AI providers) — they're stored encrypted in your Turso database.

5. Click **Apply / Deploy**. The first build takes a few minutes (installs dependencies,
   builds the web UI). When it finishes, Render shows your URL:
   `https://lumen-xxxx.onrender.com`.

> **First visit takes ~1 minute.** Free services sleep after 15 minutes without traffic
> and need about a minute to wake up — Render shows a loading page meanwhile. This is
> normal, not an error.

## Step 3 — First visit

1. Open your `*.onrender.com` URL and log in with your `LUMEN_PASSWORD`.
2. Your library already contains a demo deck — **🧬 Biology — Cells, Mitosis & DNA** —
   seeded automatically on the very first run against the empty Turso database, with
   questions and flashcards ready to practice. Delete it like any deck (it only ever
   seeds a completely empty database, so it won't come back).
3. Optional but recommended: **Settings → AI providers** → add an OpenAI-compatible key
   (OpenAI, OpenRouter, Groq, Gemini, DeepSeek…) and use its **Test** button. With no
   key, Lumen still works — it uses a built-in offline generator that makes questions
   from definitions and key sentences in your sources.

That's it — you're hosting Lumen. 🎉

---

## How it behaves day to day

- **Sleeping:** after 15 minutes idle the service spins down; your next visit waits
  ~1 minute while it wakes. Spun-down time doesn't consume your allowance.
- **Auto-deploy:** every push to `main` rebuilds and redeploys automatically
  (`autoDeploy: true` in `render.yaml`). Watch it under the service's **Events/Logs** tabs.
- **Manual redeploy / rollback:** dashboard → your service → **Manual Deploy**, or open
  a previous deploy under **Deploys** and redeploy it to roll back.
- **Logs:** dashboard → your service → **Logs** — this is where to look first if
  anything misbehaves.
- **Environment changes** (Settings → Environment) apply on the next redeploy.

## What's saved where (read this — it explains the one free-tier quirk)

| Data | Stored in | Survives sleep/restart/redeploy? |
|---|---|---|
| Decks, questions, flashcards, progress, attempts, settings, AI keys | Turso database | ✅ Yes, permanently |
| Uploaded source files (your original PDFs) | Render's disk (ephemeral) | ❌ **No** — after a restart, opening the original PDF may say the file is missing. The extracted text, questions and cards **do survive** in Turso, so studying is unaffected; just re-upload the PDF if you need the original viewer again. |
| Everything, if Turso variables aren't set | Local SQLite on Render's disk | ❌ Nothing persists — your library resets whenever the service restarts. Always set the Turso variables. |

## Free-plan limits (what to expect)

- **$0** — Render free web service + Turso free database.
- **750 instance-hours/month** per workspace; sleep time doesn't count, so a personal
  study app stays far below the limit.
- **512 MB RAM** — fine for Lumen as-is.
- The tradeoff is the sleep/wake behavior described above. Render's paid plans
  (from ~$7/month) remove sleeping entirely — same Blueprint, just raise the plan.

## Custom domain (optional)

The `*.onrender.com` address is fine for personal use. If you own a domain:
dashboard → your service → **Settings → Custom Domains** → add it, then create the
CNAME record Render shows you at your registrar. HTTPS certificates are issued
automatically.

## Updating Lumen

Normal development: merge/push to `main` on GitHub → Render auto-deploys. If a deploy
breaks, roll back from the **Deploys** tab (see above) and check the failing build's
**Logs**.

## Troubleshooting

| Symptom | Likely cause & fix |
|---|---|
| First load spins for ~1 minute | Normal cold wake after idle sleep. Nothing to fix. |
| Library empty / decks gone after restart | Turso variables missing or mistyped. Check **Settings → Environment**: `TURSO_DATABASE_URL` must start with `libsql://`, `TURSO_AUTH_TOKEN` with `eyJ`. Save and redeploy. (Data saved before Turso was connected lived on ephemeral disk and is gone — expected.) |
| Password rejected | `LUMEN_PASSWORD` doesn't match. Changing it in Environment needs a redeploy to take effect. |
| Deploy failed / service down | Open the service's **Logs**. Confirm branch is `main` and the three env vars from Step 2 are set. A failed health check (`/api/health`) usually means the process crashed on boot — the log's last error tells you why. |
| Questions are basic / none generated | You're on the offline generator. Add a provider in **Settings → AI providers** and run its **Test** button. |
| Uploaded PDF won't open, but its questions still work | Ephemeral disk (see "What's saved where"). Re-upload the file. |
| "Demo deck" didn't appear | It only seeds a completely empty database, and only once. If you deployed with a pre-used Turso database, create your own deck from a source — or run the one-click sample from the Library page. |

## Moving away later

Nothing to migrate in the code — Lumen is host-agnostic. The same Turso database (and
its URL/token) can be repointed at any other host by setting the same environment
variables there. See `DEPLOY.md` for the original Vercel setup if your Vercel team is
ever un-paused.
