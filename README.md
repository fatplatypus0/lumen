<div align="center">
  <img src="docs/assets/logo.png" alt="Lumen logo" width="112">
  <h1>Lumen</h1>
  <p>
    <b>Turn PDFs and notes into an adaptive study system.</b><br>
    Page-by-page walkthroughs, adaptive practice, spaced-repetition flashcards, practice tests,<br>
    and study guides — every answer linked back to the page it came from.
  </p>
  <p>
    <a href="https://github.com/fatplatypus0/lumen/actions/workflows/ci.yml"><img src="https://github.com/fatplatypus0/lumen/actions/workflows/ci.yml/badge.svg" alt="CI"></a>
  </p>
  <p>
    <a href="#quick-start">Quick start</a> ·
    <a href="#features">Features</a> ·
    <a href="#appearance">Appearance</a> ·
    <a href="#ai-optional">AI</a> ·
    <a href="#stack">Stack</a> ·
    <a href="#deployment">Deployment</a> ·
    <a href="#star-history">Star history</a>
  </p>
  <img src="docs/assets/shots/today.png" alt="Lumen Today page: the daily plan across every deck" width="880">
</div>

## Contents

- [Quick start](#quick-start)
- [Features](#features)
- [Appearance](#appearance)
- [AI (optional)](#ai-optional)
- [Stack](#stack)
- [Tests](#tests)
- [Deployment](#deployment)
- [Star history](#star-history)
- [Project docs](#project-docs)

## Quick start

Requires **Node.js 22+**.

```bash
git clone https://github.com/fatplatypus0/lumen.git
cd lumen
npm ci
npm run build     # bundles the web UI into web/dist
npm start         # UI + API on http://localhost:3000
```

Development with hot reload — run both:

```bash
npm run dev:server   # Express on :3000
npm run dev:web      # Vite on :5173, proxies /api to :3000
```

The first run against an empty database seeds a demo deck — **Biology — Cells, Mitosis & DNA** with 26 questions, 12 flashcards, and a few days of practice history — so every screen has something to explore. It never re-seeds once you have decks of your own; opt out with `LUMEN_DISABLE_DEMO_SEED=1` or create it on demand with `npm run seed:demo`.

Data lives in `data/` (SQLite plus uploads). The variables you are most likely to touch:

| Variable | Default | What it does |
| --- | --- | --- |
| `PORT` | `3000` | Port the server listens on. |
| `LUMEN_DATA_DIR` | `data` | Where the database, uploads, and trash live. |
| `LUMEN_PASSWORD` | unset | Turns on the sign-in screen — required for any public deployment. |
| `TRUST_PROXY` | `1` | Hops of `X-Forwarded-For` to trust (Render sits one hop in front). |

Full environment reference: [`RENDER.md`](RENDER.md) and [`DEPLOY.md`](DEPLOY.md).

## Features

**Today.** One home for what is due across every deck — flashcards, chapter reviews, and a time-boxed plan that starts with retrieval, not re-reading. Exam countdowns and per-deck due counts keep the day honest.

**Adaptive practice.** An Elo-style concept mastery model combined with an FSRS-style forgetting curve (`server/memory.ts`) that targets weak concepts, resurfaces decaying retention, retries recent mistakes after a gap, and aims for roughly 75% success.

- Modes (Smart / New / Mistakes), difficulty, file scope, and concept focus.
- **Flow pacing** (opt-in): keep the session's hit rate in the 70–85% band — over 85% and Lumen steps difficulty up, under 70% and it steps down.
- Keyboard-first (1–4, Enter), an "I was right" override, and auto-retirement of bad questions.

<img src="docs/assets/shots/practice.png" alt="Adaptive practice: multiple-choice question with Flow chip and keyboard hints" width="880">

<p align="center">
  <img src="docs/assets/shots/practice-mobile.png" alt="Practice on a phone: chips, options, and check-answer controls" width="300">
</p>

**Flashcards.** FSRS spaced repetition with interval previews on the rating buttons, a browse/edit/suspend list, custom cards, a Match game, and Anki import/export. Cards that keep failing are auto-suspended as **leeches** with a prompt to rewrite them.

<img src="docs/assets/shots/flashcards.png" alt="Flashcards: card front, review stats, and Anki/CSV export" width="880">

**Sources & reader.** Upload PDFs, slides, office files, or plain text; scans are OCR'd with Tesseract so old textbooks participate like any other source. Every answer and citation links back to the exact page it came from.

<img src="docs/assets/shots/file-view.png" alt="Source reader with sections and Download, Walkthrough, Practice, Tutor actions" width="880">

**Walkthrough.** Read a source page by page in a split view, then prove each page with the book shut — 70% correct passes the check. Passed checks return on a widening 3/7/14/30-day ladder, warm-ups pull earlier pages back into mind, and synthesis runs mix questions across your verified pages.

<img src="docs/assets/shots/walk.png" alt="Walkthrough hub: per-source progress and Start walk buttons" width="880">

**Overview & Insights.** A retention-adjusted mastery ring, per-concept progress, predicted recall now vs. exam day, an error log with one-click practice, streaks, accuracy trends, and an exam-date planner with a daily target.

<img src="docs/assets/shots/overview.png" alt="Deck overview: readiness, concepts, and recent answers" width="880">
<img src="docs/assets/shots/insights.png" alt="Insights: questions answered, study days, activity heatmap, and review load" width="880">

**Library.** Every deck with progress, exam countdowns, backup/restore, and the standalone **Katana** PDF page cutter — pick "from page X to page Y" with live thumbnails, cut, and study only the cut file (citations keep the original page numbers).

<img src="docs/assets/shots/library.png" alt="Library with deck card, readiness, and backup actions" width="880">

**Practice tests.** Choose question count, types, time limit, difficulty, and scope; answers are autosaved and results come with full explanations. **Exam-Sprint** turns the Tests page into a day-by-day plan built only from what is already scheduled.

**Savant Mode.** Hand it a chapter and it splits into subtopics, each taken through Guess → Learn → Recall → Master with mastery rounds that keep serving new questions on missed points until a round is clean, spaced relearning that doesn't stop, and a final chapter check with integration questions.

**Study guides & page tutor.** Markdown guides with page citations (edit, copy, download, print), plus a Socratic **Tutor** bound to exactly one page that never answers — only asks the next best question, with citations verified verbatim against that page.

**Also built in.** Battle plan (an AI narrator for the Today page, hidden when no AI is configured) · Reminders via web push · Offline study through a service worker · Library-wide daily plan.

## Appearance

Light, Dark, or System — with three light themes (Paper, Snow, Sepia) and six dark themes (Gray, Graphite, Midnight, Espresso, Forest, AMOLED Black), scalable text size, and dimmable/invertible PDF pages for night reading. The choice syncs to the server, so it follows you across devices. Settings also holds language (English/Español), backup & restore, and daily preferences.

<img src="docs/assets/shots/settings.png" alt="Settings: backup, language, and appearance controls" width="880">

<img src="docs/assets/shots/today-dark.png" alt="Today page in dark mode" width="880">

## AI (optional)

Lumen works out of the box offline: a heuristic generator builds questions from definitions and key sentences. For richer material, connect up to **three OpenAI-compatible providers** (OpenAI, OpenRouter, Groq, Gemini, DeepSeek, or local Ollama) with automatic fallback — rate limits, server errors, timeouts, and bad keys each route to the next provider with sensible back-offs, and Settings shows per-provider health plus a full request log.

Local Ollama is auto-detected on your own machine (`LUMEN_OLLAMA_URL=off` disables discovery) and never runs on cloud deployments.

## Stack

- **Server:** Node + Express 5, better-sqlite3, pdfjs-dist (text extraction), pdf-lib (cutting), ts-fsrs.
- **Web:** React 19 + React Router 7, Tailwind CSS 4, pdf.js rendering, react-markdown.
- **Quality:** strict TypeScript, oxlint, Prettier, Vitest with a coverage gate, Playwright end-to-end plus axe accessibility passes over every screen.

## Tests

```bash
npm test              # unit + integration (Vitest, server/__tests__)
npm run test:coverage # same, with the coverage gate CI enforces
npm run typecheck     # strict TypeScript
npm run lint          # oxlint
npm run format:check  # prettier --check
npm run test:e2e      # Playwright: full study walkthrough, cutter, backup,
                      # Savant Mode, mobile, visual baselines, axe a11y
```

CI runs all of it on every push — see [`.github/workflows/ci.yml`](.github/workflows/ci.yml).

## Deployment

Lumen runs as a private, password-protected website. The maintainers host on **Render** — step-by-step guide in [`RENDER.md`](RENDER.md); [`DEPLOY.md`](DEPLOY.md) covers any host. Decks can live in Turso and uploads in Vercel Blob; `LUMEN_PASSWORD` locks the sign-in screen.

## Star history

<a href="https://github.com/fatplatypus0/lumen/stargazers">
  <img src="docs/assets/stars.svg" alt="Star history of fatplatypus0/lumen" width="880">
</a>

Regenerated daily from the GitHub API by [`scripts/star-graph.mjs`](scripts/star-graph.mjs) via [`.github/workflows/star-graph.yml`](.github/workflows/star-graph.yml) — no third-party badge services.

## Project docs

| Document | What is inside |
| --- | --- |
| [`docs/savant-mode-research.md`](docs/savant-mode-research.md) | Why Savant Mode is built the way it is |
| [`docs/savant-mode-plan.md`](docs/savant-mode-plan.md) | The Savant Mode build plan |
| [`docs/walkthrough-design.md`](docs/walkthrough-design.md) | Walkthrough mechanics and design rationale |
| [`RENDER.md`](RENDER.md) | Deploying to Render, step by step |
| [`DEPLOY.md`](DEPLOY.md) | Deploying anywhere else |
| [`CHANGELOG.md`](CHANGELOG.md) | What changed, in order |

All in-app links are built with `web/src/paths.ts`, so routes stay absolute and old URLs redirect to their replacements.
