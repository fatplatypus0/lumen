# Walkthrough — design decisions from learning science

Walkthrough is Lumen's page-by-page reading mode: open a source, read one page, then prove it with
the book shut. This page records why each piece behaves the way it does — the companion to
[`savant-mode-research.md`](savant-mode-research.md) for the guided-reading flow.

---

## The short version

| # | Question | Decision | Main evidence |
|---|---|---|---|
| 1 | How does reading become learning? | **Guess → read → prove, per page.** Before you read, you take an ungraded guess at the page's first question. After reading, you answer the page's questions closed-book. At least **70% correct** passes the check; anything less marks the page *shaky*. | Retrieval practice / testing effect (Roediger & Karpicke 2006); pretesting (Richland, Kornell & Kao 2009) |
| 2 | Can you look while proving? | **The page is not rendered during a run.** Showing it voids the run server-side — the run's recorded answers are deleted, so it can be neither resumed nor finished. Only closed-book runs count. | Desirable difficulties (Bjork); testing under conditions that match retrieval |
| 3 | When does a passed page come back? | **A widening recheck ladder: 3, 7, 14, then 30 days.** Each fresh pass pushes the next recheck further out; a page that fails comes back the next day. An expired proof stops counting as complete and surfaces in the hub as due. | Distributed practice (Cepeda et al. 2006) |
| 4 | How do separate pages connect? | **Synthesis runs** mix questions from your verified pages — "bridge" questions first (a concept questioned on two or more pages) — and any page that scores below 70% on them is downgraded to *shaky*, due tomorrow, with its missed questions queued for retry. | Interleaving (Brunmair & Richter 2019) |
| 5 | What happens right after a tick? | **Warm-ups** (three questions from earlier pages before new reading) and **"say it back"** (a from-memory explanation of the page in your own words). | Self-explanation (Chi et al. 1989); spacing of retrieval across sessions |
| 6 | What does a tick actually mean? | **Honest coverage.** Each page gets 2–4 suggested questions based on how much text it holds; pages with too little text refuse generation instead of inventing questions; question-free pages can be marked *read* but are never counted as tested. Passing means "≥70% of this page's questions", not "every idea on the page". | Dunlosky et al. (2013): practice testing works, but only for what it tests |

---

## Why each piece exists

### 1. The engine is retrieval, not re-reading
Dunlosky et al. (2013) rated ten common study techniques; only **practice testing** and
**distributed practice** came out *high utility* — rereading, highlighting and summarising rated
*low*. Walkthrough therefore never counts reading alone: the page starts pale and only turns green
when its questions have been answered from memory. The guess-before-you-read step adds pretesting —
trying (and often failing) to answer before studying makes the correct answer stick once you read it
(Richland, Kornell & Kao 2009; Kornell, Hays & Bjork 2009), and it primes you to read for the
answer instead of drifting.

### 2. Closed book, enforced rather than requested
A proof you took with the page open proves nothing, so Walkthrough doesn't render the page at all
while a run is open — the left half becomes a "book closed" panel. Peek and the run is voided
server-side: its attempts are deleted and its saved snapshot cleared, so the run can't be resumed
or quietly finished. The earlier standing of the page (if a previous honest run passed it) is left
untouched, so peeking costs you the current run, not your history. This is Bjork's *desirable
difficulty* applied to the interface: the harder retrieval is, the more it teaches — but only if
it's real.

### 3. The recheck ladder: verification, not trophies
A tick earned today means little in three weeks. Passed pages come back for a fresh closed-book
check on a widening ladder — **3, 7, 14, 30 days** — matching the shape of distributed practice
(Cepeda et al. 2006): each successful verification earns a longer next gap. The first pass sets the
clock at 3 days; every further pass moves it up a rung. A failed check returns the page *shaky* and
due **tomorrow** — a quick fix-up, not a long wait. The hub and the page rail always separate
"currently passed" from "passed earlier, recheck due", so a green count never lies.

### 4. Synthesis: the pages have to hold together
Reading page by page risks 50 isolated mini-memories. A **synthesis run** pulls a mixed set (max
10, minimum 3 questions) from pages you've already proved, putting **bridge questions** first —
questions whose concept is asked about on two or more pages force you to connect what you read
where. Scoring is per page: if a page's questions in the synthesis mostly fail (<70%), that page
doesn't hold together yet — it's downgraded to *shaky*, due tomorrow, while keeping its proof
history, and the exact questions you missed are offered as a closed-book retry the moment you
re-open it. Interleaving the pages like this is what turns sequential reading into an integrated
picture (Brunmair & Richter 2019).

### 5. Warm-ups and say-it-back
Starting a new stretch of pages offers three questions from pages you already passed — retrieval
from yesterday is what makes today's pages stick tomorrow, and it surfaces faded pages before they
expire. After each passed page, **"say it back"** asks for a short from-memory explanation before
the page reopens: self-explaining a text is one of the few strategies that reliably beats just
reading it (Chi et al. 1989). Both are optional and honest about their weight: warm-ups can be
skipped, and the explanation is self-rated in this version (see limits below).

### 6. Coverage you can trust
- **Suggested questions per page** scale with the page's text: 2 for short pages, 3 for medium,
  4 for long ones. Below ~80 readable characters a page is *low text*: generation refuses plainly
  ("you can still mark it read") rather than inventing questions from nothing.
- **Backfill** (the "Make questions for all missing pages" button) runs one page at a time, so you
  can stop and re-run it; AI-written questions fall back to the offline generator when no provider
  is reachable, and everything is deduplicated against questions you've already seen — including
  ones you reported and took out. Pages that keep resisting generation after 3 tries are counted
  as *hard pages* in the hub instead of silently staying empty.
- **Question-free pages** can only be *marked read*; they are reported separately everywhere
  ("read without questions"), never folded into the passed count.
- The 70% line is stated everywhere it applies, with the caveat attached: passing means at least
  70% of this page's questions — not that every idea on the page was tested.

---

## Integrity: the server never trusts a tally

Page standings are derived only from recorded attempts:

- **Finishing a run** re-reads the run's recorded answers from the database and scores them; a
  client-supplied score is ignored.
- **Saving a partial run** validates the snapshot against the page's current question list — the
  checked answers must be exactly the prefix already recorded as attempts in this run, so a
  snapshot can never skip ahead, resume a different question set, or invent progress.
- **Voiding a run** (peek, report, question changes) deletes that run's attempts, and stale
  snapshots whose questions have changed are cleared rather than resurrected.
- **Question→page attribution** is re-verified by matching each question's source quote against
  the page text on every load, so questions bucket onto the page that actually contains them —
  generator-claimed page numbers can't create phantom pages.

Walk answers also flow into the shared concept-mastery model (Elo-style θ × FSRS-style stability),
so walkthrough practice counts toward Overview and Practice like any other answers.

---

## Where Walkthrough fits

| | Walkthrough | Practice | Savant Mode |
|---|---|---|---|
| Unit | one page of one source | any question in the deck | one chapter, split into subtopics |
| Flow | read → closed-book page check → revisit | adaptive question selection, no reading flow | Guess → Learn → Recall → Master per subtopic |
| Needs AI? | no — works fully offline (AI only improves question backfill) | no | yes — lessons and recall grading are API-only |
| Best for | working through a document end to end, honestly | targeted drilling of weak concepts | being taught a chapter from scratch |

They share one question bank, one mastery model and one set of citations — a question answered in a
walkthrough is the same question Practice will later resurface.

## Known limits (this version)

- The written **recall gate** before the choices is for practice only — your selected answer
  decides the score, and the UI says so on every question.
- **"Say it back" is self-rated**: Lumen records that you did it, not whether it was good. (Savant
  Mode's AI recall check is the standard this could grow toward.)
- The **recheck ladder is fixed** (3/7/14/30), not fitted per page the way flashcards use FSRS —
  it's a deliberately simple schedule for a deliberately simple unit.
- Page ranges in the session planner are **groups of 10 pages, not inferred chapters** — the UI
  says so, because pretending otherwise would promise structure the extractor can't see.
