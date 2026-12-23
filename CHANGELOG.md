# Changelog

Notable changes, newest first. Older history lives in the git log.

## Unreleased

- **Flow-state difficulty (opt-in)**: a **Flow** chip on Practice keeps your hit-rate in the **70–85% band** — over 85% and Lumen steps the difficulty up, under 70% and it steps down, judged live from the drill's own attempt stream (6+ answers to judge, one band at a time, clamped at Easy/Hard). Off by default: the scheduler and the manual difficulty filter are untouched.
- **Tier 3 — the AI that teaches**: a **grounded page tutor** (one source page in, one Socratic question out, citations verified verbatim against that page; offline warm-ups when AI is off), a **weekly battle plan** on Today (due load + weak points + exam dates → AI-written lines, cached per day), and **Ollama as a first-class local provider** — auto-discovered on local runs only, so deployed instances (Vercel / cloud DB) are provably unaffected.
- **Lint clean**: all 19 warnings across server and web resolved (0 warnings, 0 errors).
- **Error monitoring**: client-side `pageerror` / `unhandledrejection` are reported to a rate-limited `POST /api/client-errors` endpoint (logged server-side, nothing persisted); server process already logs fatal rejections/exceptions (PR #73).
- **README** refreshed to cover every shipped feature; **Katana cutter** and **backup/restore** now have browser e2e coverage.

## 2026-12-20 — Security hardening (PR #73)

- **npm audit: 17 → 0 vulnerabilities** — `@vercel/blob` 3.0 (drops the vulnerable zod chain) and a `katex ^0.19` override for the nested math-parser CVEs.
- **Login rate limit is rotation-proof** — keys on `req.ip` behind exactly one trusted proxy (`TRUST_PROXY` to adjust); rotating client `X-Forwarded-For` entries can no longer reset the 8-tries/10-minute brake.
- **Loud no-password posture** — boot log plus a red Setup-problem banner on every page when `LUMEN_PASSWORD` is unset (still a warning, not a hard requirement).
- Process-level `unhandledRejection` / `uncaughtException` handlers.

## 2026-12-19 — Quality and integration cycle (PRs #70–#72)

- **P0 (#70)**: ingest crash fix, frontend unit tests, Playwright E2E in CI.
- **P1 (#71)**: Web Push study reminders, Anki/link/YouTube import, OCR for scans, guided product tour, Exam-Sprint day-by-day plan.
- **P2 (#72)**: integration test harness, accessibility + mobile + study-flow e2e, security headers, daily goals, office (docx/pptx) OCR, CSV export.

## 2026-12-18 — Walkthrough polish and themes (PRs #62–#69)

- AMOLED Black theme, true `#000` page pixels (#69).
- Walkthrough documentation and monolith split (#68).
- Alternate walkthrough practice (#67), mobile access and session planning (#66), progress/scoring clarity (#65).
- Batch 8–10: navigation and study tools, responsive split view and accessibility completion, prepared-page resolution and a scale audit (#62–#64).

## Earlier

Founding features — decks, adaptive practice, FSRS flashcards, practice tests, study guides, Savant Mode, Katana cutter, offline PWA — landed before this changelog; see `git log`.
