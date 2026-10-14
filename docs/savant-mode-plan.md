# Savant Mode — plan

> Give Lumen a unit or chapter. It breaks the chapter into subtopics and teaches them **one at a time**. You read a lesson, get a summary, then take a quiz of **5–15 questions** depending on the subtopic's size. **You don't move on until you've got everything right.** Once you have, the next subtopic unlocks, and so on until the chapter is finished.

---

## 1. The loop

```
 Chapter ──► Outline (subtopics, in book order) ──► you review/edit it
                │
                ▼
 ┌──────────── Subtopic k ─────────────────────────────────────────────┐
 │  1. LEARN    lesson written only from these pages, with page links  │
 │  2. SUMMARY  5–8 line recap ("what you must remember")              │
 │  3. QUIZ     5–15 questions, sized to the subtopic                  │
 │  4. GATE     every point answered correctly?                        │
 │                 no ─► re-teach what you missed ─► fresh questions ─┐ │
 │                 yes ─► Mastered ✓                                  │ │
 │                ▲───────────────────────────────────────────────────┘ │
 └─────────────────────────────────────────────────────────────────────┘
                │ next subtopic unlocks
                ▼
 … until the last subtopic ──► Chapter finale: mixed review + chapter summary + flashcards
```

---

## 2. Choosing the chapter

| Way in | How |
|---|---|
| **A page range from a book** (main case) | "Start Savant" → pick pages with the existing **cutter** (from page __ to page __). That creates the cut file, and Savant runs on that file only. |
| **A file already in the deck** | Sources → ⋯ → "Start Savant on this file". |
| **Pasted notes** | Paste text → Savant. |

Guard rails:
- **Over ~60 pages:** suggest splitting the chapter in two.
- **Scanned PDF with no text:** explain that it needs OCR. OCR is out of scope for now.

---

## 3. Finding the subtopics (the outline)

This is what everything else is built on, so it has to be right **and editable**.

**With AI:** one call reads the chapter and returns an ordered outline as JSON:

```json
{ "subtopics": [ { "title": "4.2 Organelles", "page_from": 3, "page_to": 4,
                   "points": ["Nucleus stores DNA and controls the cell", "Mitochondria make ATP", "..."] } ] }
```

Rules given to the model:
- Follow the book's own headings when they exist.
- Produce 3–12 subtopics that cover the whole chapter in order, with no gaps or overlaps.
- Each subtopic gets **learning points**: the specific facts or ideas you must know. Points are the unit of mastery (§5).

**Offline (no AI):**
- Use the PDF's bookmarks/outline (pdf.js `getOutline`) when present.
- Otherwise use heading detection. `heuristic.ts` already finds headings like "4.2 Organelles" and uses larger fonts as a hint.
- Learning points come from the definitions and key sentences found in each section.

**Outline review screen** (before you start):
- Rename, reorder, **merge** two subtopics, **split** one at a page, delete, or mark one "skip".
- Each subtopic shows its page range and the predicted quiz size.
- Validation: very small subtopics (fewer than ~120 words) are auto-merged into their neighbour.

---

## 4. Teaching: lesson + summary

Generated **only from that subtopic's pages** ("stick to the source"). Every claim links to its page, opening the existing reader at that page.

**Lesson layout:**
1. *In one sentence*: what this subtopic is about.
2. Explanation in plain language. Key terms are **bold**, with a definition on hover.
3. A worked example or analogy.
4. Common mistakes or confusions.
5. "From the source": 1–3 short quotes with page links.

Buttons under the lesson:
- **Explain it simpler**
- **Another example**
- **Go deeper**
- **Show the pages**, which opens the original PDF pages beside the lesson.

**Summary card:** 5–8 lines of what you need to remember, written so you could revise from it alone. Lumen keeps every summary, and the chapter finale combines them into **chapter notes** (print or PDF).

Lessons are created when you reach a subtopic. **The next subtopic is prepared in the background while you're doing the quiz**, so there's no waiting.

---

## 5. The quiz and the "all right" rule

### Quiz size, 5–15 questions

One question per learning point, kept between 5 and 15.

| Subtopic size | Typical points | Questions |
|---|---|---|
| < 300 words | 3–5 | **5** (some points get two questions) |
| 300–700 words | 5–8 | **6–8** |
| 700–1,200 words | 8–11 | **9–11** |
| 1,200+ words | 12+ | **12–15** (capped at 15) |

The quiz mixes the existing question types: multiple choice, true/false, select-all and short answer (short answers are graded by AI). Each subtopic starts with recall questions and moves to "apply it" questions.

### What "get all right" means

There are two possible rules. **This is the main decision for you; see §10.**

**A. Mastery by point (recommended).** The subtopic is passed when **every learning point is answered correctly**.
- A point you got right first time is done.
- A point you **missed** must be answered correctly **twice in a row, using different questions**. That proves you know it rather than remembering the last answer.
- The next round asks only about the points you missed, so you never redo what you already know.
- Progress shows as "**7 / 9 points mastered**".

**B. Strict perfect round.** You must score **N/N in a single round**. Any mistake means a **whole new round** of fresh questions on everything.
- It's harsher and slower, and it needs a bigger pool of questions.
- It can be offered as a "Strict" toggle.

### Rules that keep the loop honest and not frustrating

| Problem | Rule |
|---|---|
| Memorising answers instead of learning | **The same question is never asked twice.** Retries use a *different* question on the same point, with options shuffled and the question type changed (e.g. multiple choice → short answer). |
| Running out of questions | Each point gets **3 variants** up front. More are generated automatically if they run out; the existing top-up system already does this. |
| Being stuck on the same point | After 2 misses on a point, **re-teach it**: a short, different explanation of only that point, with its source quote. After 4 misses you can open the source page side by side with the question. |
| Never escaping a loop | Mode A doesn't block forever, because it keeps teaching differently. Optionally, a "flag and continue" appears after 6 misses; it's **off by default** because you asked for strict. Flagged points come back in the finale. |
| Immediate feedback vs. test conditions | **Immediate feedback** after each answer (correct answer, why each option is right or wrong, source quote), because this is learning mode. The finale runs under test conditions. |

### Optional: "I already know this"

Take the subtopic's quiz *before* the lesson. Full marks means it's mastered and skipped. Otherwise the lesson opens, with what you missed highlighted.

---

## 6. Moving through the chapter

**Chapter map** (sidebar, or a drawer on mobile). Each subtopic is shown as:
- 🔒 locked;
- **Learning**;
- **Quiz · round 2 · 2 points left**;
- **✓ Mastered**, with the date and the number of rounds taken.

Rules:
- **Locked order** by default. You can't open subtopic 4 until 3 is mastered, but you can re-read mastered lessons any time.
- **Resume exactly where you left off**, including mid-round: the session is saved after every answer.
- The header shows the chapter progress bar ("Subtopic 3 of 7 · 43 %") and time spent.

---

## 7. Chapter finale

When the last subtopic is mastered:

1. **Chapter check.** A mixed, test-style quiz of 10–20 questions across all subtopics, with no hints. Mixing topics together helps memory last longer than studying one block at a time.
2. **Chapter summary.** All subtopic summaries combined into one page of notes, plus a printable PDF.
3. **Weak spots become flashcards.** Every point you missed at least once is added to the deck's spaced-repetition flashcards, so it comes back for review later.
4. **Review reminder.** A short "Savant review" of the chapter appears in the deck after 3, 7 and 21 days.
5. A completion screen listing subtopics, rounds, accuracy and time.

---

## 8. How it fits into Lumen

**Reused as-is:**
- the cutter and PDF reader;
- `QuestionView` (all question types and feedback);
- grading (including AI-graded short answers);
- concept mastery tracking;
- flashcards;
- **the 3-provider AI fallback chain**;
- the offline generator;
- themes.

**New database tables:**

```
savant_courses   id, deck_id, material_id, title, rule ('points'|'strict'), status, created_at, completed_at
savant_topics    id, course_id, idx, title, page_from, page_to, words, status (locked|learning|quiz|mastered|skipped),
                 lesson_md, summary_md, quiz_size, rounds, started_at, mastered_at
savant_points    id, topic_id, text, concept_id, state (new|missed|mastered), streak, misses, flagged
savant_rounds    id, topic_id, n, question_ids, results, created_at
questions        + savant_point_id (nullable)   — variants live in the normal questions table
attempts         context = 'savant'             — answers still update your overall mastery
```

**API:**

```
POST /api/decks/:id/savant              {materialId | from,to | text}  → course (outline is built in the background)
GET  /api/savant/:id                    course + outline + progress
PUT  /api/savant/:id/outline            edit outline (rename/reorder/merge/split/skip)
POST /api/savant/:id/start
GET  /api/savant/topics/:id/lesson      created on first open, prefetched for the next topic
POST /api/savant/topics/:id/explain     {mode: simpler|example|deeper|point:<id>}
POST /api/savant/topics/:id/round       next round (only missed points in mode A)
POST /api/savant/answers                {questionId, response} → feedback + gate state
POST /api/savant/topics/:id/test-out
GET  /api/savant/:id/finale             chapter check + combined notes
```

**Screens:**
- A new deck tab, **Savant**, listing your courses and a "Start a chapter" button.
- `/deck/:id/savant/:courseId` takes you through Setup → Outline review → Lesson → Summary → Quiz → Gate → … → Finale.
- It uses the same reading style as the study guide, with the quiz in the same style as Practice.

**AI calls and cost, for a 30-page chapter** (~15k words, ~7 subtopics):

| Call | Count | Notes |
|---|---|---|
| Outline | 1 | sees the whole chapter |
| Lesson + summary | 7 | one per subtopic, prefetched |
| Question pool (points × 3 variants) | 7 | one per subtopic |
| Re-teach / extra variants | only when needed | small |
| **Total** | **~15–25 calls, ~80–120k tokens** | about one cent with `gemini-3.5-flash`. If Gemini rate-limits, the fallback chain takes over. |

**Without AI:**
- Savant still works: headings make the outline, lessons are **organised excerpts** with key definitions, and questions come from the offline generator.
- It will be labelled clearly as lower quality.
- Savant is much better with AI on, and yours is on.

---

## 9. Build phases

| Phase | What you get | Checked by |
|---|---|---|
| **1. Core loop** | Start from a cut or a file, AI and offline outline, outline editing, lesson + summary, 5–15 question quiz, **mode-A gate**, unlocking the next subtopic, chapter map, resume after closing | A browser test on the 8-page sample: it expects about 7 subtopics (4.1–4.7), answers wrong on purpose, checks the next subtopic stays **locked**, masters it, checks the next one **unlocks**, then reloads mid-round and checks it resumes |
| **2. Teaching quality** | Re-teach after misses, simpler / example / deeper, source pages side by side, "I already know this", strict-mode toggle | Tests that force misses with the fake AI provider |
| **3. Finale and long-term memory** | Chapter check, combined chapter notes (PDF), weak points become flashcards, 3/7/21-day review reminders, completion screen | Finish-to-end test on the sample |
| **4. Polish** | Mobile layout, keyboard flow (Enter to continue, number keys to answer), time and accuracy stats, all 8 themes checked | Screenshots |

---

## 10. Decisions for you

1. **The "all right" rule.** **A. mastery by point** (recommended: missed points must be answered correctly twice with different questions), or **B. strict** (a perfect round, or a whole new round)? Strict could be a toggle.
2. **Escape hatch.** Keep "flag and continue after 6 misses" **off** (strict), or allow it?
3. **"I already know this"** (test out of a subtopic): include it, or always make you read first?
4. **Feedback timing.** After each question (recommended), or only at the end of each round?
5. **Finale.** Include the mixed chapter check and the 3/7/21-day reviews, or end when the last subtopic is mastered?
