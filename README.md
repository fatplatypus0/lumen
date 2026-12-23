# Lumen

Turn PDFs and notes into an adaptive study set: page-by-page walkthroughs, adaptive practice, spaced-repetition flashcards, practice tests, and study guides. Every answer links back to the page it came from. There is also a built-in page cutter, **Katana**.

## Run it

```bash
npm install
npm run build        # builds the web UI into web/dist
npm start            # serves UI + API on http://localhost:3000
```

Development with hot reload: `npm run dev:server` + `npm run dev:web` (Vite on :5173 proxies `/api` to :3000).

Checks (all run automatically in CI on every push, see `.github/workflows/ci.yml`):

```bash
npm run test:coverage # unit + integration tests with the coverage gate (Vitest, server/__tests__)
npm run typecheck     # strict TypeScript
npm run lint          # oxlint
npm run format:check  # prettier --check (npm run format rewrites files in place)
npm run build         # web UI bundle — CI also enforces the load budget (npm run load)
npm run test:e2e      # Playwright suite, including visual baselines (see Tests)
```

Data lives in `data/` (SQLite `lumen.db` plus uploaded files). Override it with `LUMEN_DATA_DIR`. A sample PDF is in `samples/`.

### Environment (local run / self-hosting)

| Variable | Default | What it does |
|---|---|---|
| `PORT` | `3000` | Port the local server listens on. |
| `LUMEN_DATA_DIR` | `data` | Where the database, uploads and trash live. |
| `TRUST_PROXY` | `1` | Hops of `X-Forwarded-For` to trust (Render/Vercel sit exactly one hop in front). Set `false` when Lumen is directly exposed; a number trusts that many proxies. |
| `LUMEN_WRITE_RATE_LIMIT` | `240` | Ceiling of state-changing requests per client per minute (the flood guard). |
| `LUMEN_AUTO_BACKUP_DIR`, `LUMEN_AUTO_BACKUP_KEEP` | off, `7` | Local daily auto-backup: folder to write `.lumen` files into and how many to keep. |
| `LUMEN_DISABLE_DEMO_SEED` | unset | `1` skips the auto-created demo deck on first run. |
| `LUMEN_ALLOW_LOCAL_LINKS`, `LUMEN_YT_BASE` | unset | **Test seams** for the automated suite (local fixture URLs) — never set in production. |
| `PW_CHROME_PATH` | unset | **Test seam** for Playwright: path to an existing Chromium binary when the browser CDN is unreachable (CI installs Playwright's own build and leaves it unset). |
| `LD_LIBRARY_PATH` | unset | Shared-library path for that Chromium binary — set it together with `PW_CHROME_PATH`. |

**Demo deck:** on the first run against an empty database (no decks at all), Lumen automatically seeds a ready-made study deck — “Biology — Cells, Mitosis & DNA” (🧬) with 26 questions, 12 flashcards and a few days of practice history — so every screen has something to explore. It never re-seeds once you have decks of your own; delete it like any deck. Opt out with `LUMEN_DISABLE_DEMO_SEED=1`, or create it on demand in an existing library with `npm run seed:demo`.

## Put it online

Lumen runs as a private, password-protected website with decks in **Turso** and PDFs in **Vercel Blob**. The maintainers host on **Render** — step-by-step guide: [`RENDER.md`](RENDER.md). Vercel works too: [`DEPLOY.md`](DEPLOY.md).

| Variable | Where it's used |
|---|---|
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Cloud database. When unset, Lumen uses `data/lumen.db` locally. |
| `BLOB_STORE_ID` (or the older `BLOB_READ_WRITE_TOKEN`) | Added automatically when a Blob store is connected; Public and Private stores both work. When unset, files go to `data/files/`. |
| `LUMEN_PASSWORD` | Turns on the sign-in screen (required on Vercel). |
| `LUMEN_SECRET` | Optional but recommended online: any long random string used to encrypt saved AI keys at rest. Without it the password (or a local key file) is used — so changing the password means re-entering AI keys. |
| `CRON_SECRET` | Optional. Any long random string; enables the daily `/api/cron/sweep` job (see `vercel.json`) that resumes interrupted background work even when nobody visits. |
| `LUMEN_JOB_BUDGET_MS` | Optional. How long one background run may work before handing off (default 230000). |
| `BLOB_ACCESS` | Optional, advanced. `public` or `private` forces the Blob store's access mode instead of the automatic first-upload probe. |
| `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Optional. Web-push signing keys for Reminders; otherwise a pair is generated once and stored in the database (subject defaults to `mailto:lumen@localhost`). |

API keys for AI providers are **encrypted (AES-256-GCM) before they are stored**, so the database alone doesn't reveal them. Login attempts are rate-limited in the database (8 wrong tries per 10 minutes), which also holds across serverless restarts.

## AI (optional)

Lumen works offline: a heuristic generator makes questions from definitions and key sentences. For much better questions, connect any **OpenAI-compatible** endpoint, such as OpenAI, OpenRouter, Groq, Gemini, DeepSeek, or a local Ollama.

### Up to 3 providers with automatic fallback

In **Settings → AI providers** you can add up to three providers: a primary and two fallbacks. Reorder them with the arrow buttons. Every AI request goes down the chain:

| What went wrong | What Lumen does |
|---|---|
| Rate limit (429) | Next provider right away; the limited one sits out its `Retry-After` (at least 30 s) |
| Server error (5xx) or dropped connection | One quick retry, then the next provider |
| Timeout | Next provider; the slow one sits out 60 s |
| Bad key (401/403) or unknown model (404) | Next provider; that one sits out 10 min |
| Empty reply or invalid JSON | Next provider |

A provider that is "sitting out" moves to the back of the line but is never skipped entirely, so you still get an answer if it's the only one up. Saving settings resets this. If every provider fails because of bad keys or models, Lumen falls back to the offline generator for that file.

The settings page shows each provider's health, a **Test** button per provider, **Test the whole chain** (shows which provider answered and why the others didn't), and a log of recent requests including which ones were rescued by a fallback.

If no providers are saved, Lumen uses environment variables as a single provider:

```bash
LUMEN_LLM_API_KEY=sk-...  LUMEN_LLM_BASE_URL=https://api.openai.com/v1  LUMEN_LLM_MODEL=gpt-4o-mini  npm start
```

`LUMEN_LLM_LIGHT_MODEL` optionally names a cheaper model for the light tasks (answer grading, re-teach, explanations).

Older single-key settings are migrated to provider 1 automatically.

### Ollama, detected automatically (local runs)

Run Lumen on your own machine with [Ollama](https://ollama.com) installed and it joins the chain by itself: at boot (and every 30 s after) Lumen asks `http://127.0.0.1:11434/v1/models` which models are served, and a reachable Ollama appears as a keyless provider named **Ollama** at the *end* of the chain — configured providers keep priority, and with nothing else configured Ollama is what answers (the startup banner says `AI: Ollama (local)` and Settings shows the detected model).

- `LUMEN_OLLAMA_URL` points at another endpoint (a LAN box, a custom port) and opts in anywhere; `LUMEN_OLLAMA_URL=off` disables discovery entirely (the test suite uses this to stay hermetic).
- `LUMEN_OLLAMA_MODEL` picks which served model is used (default: the first one).
- **Deployed instances are untouched**: on Vercel — or any host configured with a cloud database — discovery never runs at all: no probe, no chain entry, no Settings row, byte-for-bit the behavior that existed before.

To check the fallback logic yourself: run `npx tsx scripts/mock-llm.ts 4010` (a fake provider that can rate-limit, error, hang, or return junk on purpose), start Lumen with an empty `LUMEN_DATA_DIR` on port 3100, then run `bash scripts/test-fallback.sh`.

## Features

- **Katana.** Pick "from page X to page Y" with live thumbnails (click start, then end; shift-click extends), cut, and view **only the cut file**.
  - Inside a deck the cut becomes its own file that you can study on its own. Citations keep the original page numbers.
  - `/cutter` is a standalone, fully client-side tool with Download and Save to deck.
  - You can also choose a page range for each PDF while uploading.
- **Savant Mode.** Give it a chapter (a whole PDF or a page range) and it splits it into subtopics, then takes you through them one at a time. Each subtopic goes **Guess → Learn → Recall → Master**:
  - 2–3 ungraded warm-up guesses, a lesson broken into short steps, and a "write what you remember" recall with a summary.
  - **Mastery rounds** of 5–15 questions depending on the subtopic's size. You keep getting **new** questions on the points you missed until a round has no mistakes; only then does the next subtopic unlock. From the 2nd miss on a point it is explained a different way, and from the 3rd you get easier formats plus a page hint.
  - Sure/not-sure confidence on every answer, earlier subtopics mixed into later rounds, and "test out" if you already know a subtopic.
  - A final **chapter check** (no hints) with AI-generated **integration questions** that combine points from different subtopics, a fix-up round, chapter notes saved to Guide, and flashcards for every point (struggled ones due immediately).
  - **Spaced relearning that doesn't stop**: the first review is always the next day (that's what *verifies* same-day mastery — points and subtopics get a "verified" badge only after a correct later-day recall), then gaps of ≈15% of the time left to your exam date, or an expanding 1/3/7/14/30/60-day ladder without one. Relearning questions prefer short-answer recall over recognition.
  - **Hypercorrection**: miss a question you were *sure* about and that point is re-taught immediately and leads the next review session. A **teach-back** step on the finish screen grades a from-memory explanation of the whole chapter against every learning point.
  - **API only** when an AI provider is set up: if the AI fails (for example a used-up free daily quota), Savant shows the exact reason with Try again, instead of quietly using the offline generator. Each lesson says which model wrote it, and **Rewrite this lesson** rebuilds it from scratch.
  - Why it works this way: [`docs/savant-mode-research.md`](docs/savant-mode-research.md).
- **Walkthrough.** Read a source page by page in a split view (the PDF or its extracted text), then prove each page with the book shut:
  - Before you read, take an **ungraded guess** at the page's first question; while you prove it the page is not rendered at all — showing it ends the run, and only closed-book runs count. **70% correct passes the check**; reading alone leaves the page pale.
  - Passed checks come due again on a widening **3/7/14/30-day ladder** (a failed check returns the next day), **warm-ups** pull three earlier pages back into mind before new reading, and **"say it back"** asks for a from-memory explanation of each page.
  - **Synthesis runs** mix questions across your verified pages — bridge questions first (concepts asked on two or more pages) — and mark any page that doesn't hold together shaky, with its missed questions queued for a retry.
  - Pages without questions can be **marked read, honestly labeled untested**; missing pages can be filled with generated questions (AI when configured, offline generator as fallback), and **alternate practice** never changes your check. The hub shows where you left off, which pages need questions, and which keep resisting generation.
  - Why it works this way: [`docs/walkthrough-design.md`](docs/walkthrough-design.md).
- **Practice.** An adaptive scheduler (Elo-style concept mastery × an FSRS-style forgetting curve, `server/memory.ts`) that:
  - Targets weak concepts, resurfaces concepts whose predicted retention has decayed, retries recent mistakes after a gap, and aims for about 75% success.
  - Auto-retires questions that students who know the concept keep failing (bad items, not hard material).
  - Interleaves topics.
  - Offers modes (Smart / New / Mistakes), difficulty, file scope, and concept focus.
  - **Flow-state difficulty (opt-in)**: flip the **Flow** chip to keep the session's hit-rate in the **70–85% band** — over 85% and Lumen steps the difficulty up, under 70% and it steps down (6+ answers to judge, one step at a time, clamped at Easy/Hard). The window is the drill's own attempt stream, so it survives a reload; off by default, and neither the scheduler nor the manual filter changes.
  - Supports keyboard input (1–4, Enter), an "I was right" override, and reporting bad questions.
- **Flashcards.** FSRS spaced repetition with interval previews on the rating buttons, a browse/edit/suspend list, custom cards, and a Match game. Cards that keep failing are auto-suspended as **leeches** with a prompt to rewrite them or relearn the idea (repetition alone won't fix a bad card).
- **Practice tests.** Choose the question count, types, time limit, difficulty and scope. Answers are autosaved, and results come with full explanations.
- **Study guide / summary.** Markdown with page citations. Edit, copy, download as .md, or print to PDF.
- **Page tutor (Socratic).** Open any source file → **Tutor**: a chat bound to exactly one page that never answers — only asks the next best question, with citations verified verbatim against that page's text (a quote that isn't really on the page is dropped). Flipping the page starts a fresh session; without AI you get the offline generator's warm-up questions for the same page instead.
- **Overview.** Mastery ring (retention-adjusted), per-concept progress, predicted recall now vs. exam day, confidence calibration ("do you know what you know?"), an **error log** ("clear your mistakes" one-click practice), streaks, 7-day accuracy, and an exam-date planner with a daily target.
- **Library daily plan.** The home page totals what's due today across every deck — flashcards and Savant chapter reviews — with per-deck due counts and exam countdowns, so the day starts with retrieval, not re-reading.
- **Battle plan.** The Today page gets an AI narrator: due load + weak points + exam dates become a few lines like "Tue: 40 min on membrane transport, skip organelles (mastered)" — generated once a day against its exact inputs (or on demand), and hidden entirely when no AI is configured.
- **Anki interop.** Import `.apkg` decks from a source page and export any deck's flashcards back to Anki (Flashcards → Anki).
- **Exam-Sprint.** On the Tests page, set the exam date and get a day-by-day plan to exam day built only from what is already scheduled — cards due each day, the new-card ramp, practice thresholds. Exam day itself adds nothing new.
- **OCR for scans.** Text-poor pages of scanned PDFs are rendered and read with Tesseract, so old textbooks participate like any other source (including office files: docx/pptx).
- **Reminders.** Optional browser push nudges between 06:00 and 23:30 in your own timezone (Settings → Reminders).
- **Offline.** A service worker caches the app shell, and your last session is cached in the browser, so once you've opened Lumen online the study screens reopen without a connection (queued reviews sync later; uploads and AI need the network).

## Stack

- **Server:** Node + Express 5, better-sqlite3, pdfjs-dist (text extraction), pdf-lib (cutting), ts-fsrs.
- **Web:** React 19 + React Router 7, Tailwind CSS 4, pdf.js rendering, react-markdown.

## Savant Mode: AI recall check

At the **Recall** step you write down everything you remember, then press **Check my recall**. The AI (your configured provider, never an offline guess) grades it against the lesson's learning points and the source pages and shows:
your score per point (right / partly / missing / wrong), every mistake quoted from what you wrote with the correction and why it's a common mix-up, the facts you left out, and one thing to focus on before the quiz. The feedback is saved, so a reload keeps it. You can add more and re-check, or skip to the plain summary. If the AI is down you get a clear error and can still see the summary.

## Tests

- `npm test` — unit and integration tests (Vitest, `server/__tests__/`).
- `npm run test:e2e` — builds the UI, then runs the Playwright suite in `e2e/`: a full study walkthrough, theme and tour flows, the Katana cutter, backup/restore, Savant Mode, a mobile viewport, and an axe accessibility pass over all 15 screens plus the open command palette, deck menu, ask dialog, theme menu, toast and mobile drawer states, and every colour theme (WCAG 2.1/2.2 A/AA + best-practice). Needs `npx playwright install chromium` once.
- `python3 scripts/ui_smoke.py` — extra browser crawl that **clicks every reachable link on every main page** and fails on any "page not found", then checks practice, flashcards, cutting (asserting the exact page count of the result), the standalone cutter, tests, guides and a mobile viewport (`pip install playwright`, server running). `scripts/savant_api_test.py` and `scripts/savant_ui_test.py` cover Savant Mode end to end against a throwaway server on :3100.

## Appearance

Light, Dark or System (follows the device — also the first-visit default), with three light themes (Paper, Snow, Sepia) and six dark themes (Gray, Graphite, Midnight, Espresso, Forest, AMOLED Black — pure #000 page pixels). Pick from the sun/moon button in the header or **Settings → Appearance**, where text size (Standard / Large / Extra large) can be scaled too. In dark mode, PDF pages can be shown as-is, dimmed, or inverted for night reading. The choice is saved in the browser and synced to the server.

Themes are plain CSS: each `[data-theme="…"]` block in `web/src/index.css` sets the same colour tokens. To add a theme, copy a block, change the colours and add an entry to `THEMES` in `web/src/theme.ts`.

## Routes

| URL | Screen |
|---|---|
| `/` | Today — what's due across every deck, with the daily plan |
| `/library` | Library — all decks with progress and exam countdowns |
| `/new` | New deck |
| `/cutter` | Katana — standalone PDF page cutter, runs in the browser |
| `/settings` | Settings: appearance, language, daily goals, reminders, AI providers, backup |
| `/deck/:id` | Overview: readiness, concepts, recent answers |
| `/deck/:id/practice` | Adaptive practice (`?file=` to practice one source, `?concept=`) |
| `/deck/:id/insights` | Insights: accuracy, streaks, per-concept trends |
| `/deck/:id/savant`, `/deck/:id/savant/:courseId` | Savant Mode: chapter setup and the per-subtopic course |
| `/deck/:id/walk` | Walkthrough hub: every source with its page-by-page standing |
| `/deck/:id/walk/:materialId` | Walkthrough split view: read, check, revisit one source |
| `/deck/:id/cards` | Flashcards: review, browse, match game |
| `/deck/:id/tests`, `/deck/:id/tests/:testId` | Practice tests and results |
| `/deck/:id/guide` | Study guides and summaries |
| `/deck/:id/sources` | Sources; cuts are listed under their original |
| `/deck/:id/sources/:fileId` | Reader (`?page=`), Katana (`?cut=1`), cut result (`?fresh=1`) |
| `/*` | NotFound — any URL that isn't listed above |

All in-app links are built with `web/src/paths.ts`, so they're always absolute. Old URLs (`/deck/:id/drill`, `/files/...`) redirect to the new ones.
