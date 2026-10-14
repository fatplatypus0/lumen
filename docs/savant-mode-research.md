# Savant Mode — design decisions from learning science

You asked me to settle the five open questions in `savant-mode-plan.md` by "learning how humans learn",
then build. This page records each decision and the evidence behind it, so you can see why Savant
behaves the way it does.

---

## The short version

| # | Question | Decision | Main evidence |
|---|---|---|---|
| 1 | What counts as "all right"? | **Rounds until a round has zero misses.** Round 1 asks about every learning point. Each later round asks *fresh* questions only about the points you missed (or got right by guessing), placed *after* other questions. A subtopic is mastered only when every point's latest answer is correct. | Mastery learning (Bloom; Kulik et al. 1990, d ≈ 0.52); successive relearning (Rawson & Dunlosky) |
| 2 | Escape hatch? | **No skip.** Instead, help escalates: after the 2nd miss on a point you get a re-teach card that explains it *differently*; from the 3rd miss you get an easier question format plus a direct link to the source page. | Bloom: what makes mastery learning work is corrective instruction that *differs* from the first teaching |
| 3 | Test-out? | **Yes, and every lesson starts with 2–3 "guess first" pre-questions.** These aren't graded. You can also choose "I know this — test out": if the full quiz comes back perfect, the subtopic is mastered without the lesson. Any miss opens the lesson first, then the rounds continue. | Pretesting effect (meta-analyses g ≈ 0.34–0.54) |
| 4 | Feedback timing? | **Immediate and explanatory while learning. Delayed in the chapter finale.** Every round ends with a short "what you missed" review, which gives you the feedback a second time, spaced out. | Butler & Roediger 2008; Butler, Karpicke & Roediger 2007 |
| 5 | Finale and later reviews? | **An interleaved chapter check under test conditions, then a fix-up round until everything is right.** After that come three spaced **relearning sessions (+1, +3 and +7 days)**. Missed points become flashcards. | Successive relearning (Rawson et al.); interleaving (Brunmair & Richter 2019) |

---

## Why each piece exists

### 1. Practice testing is the engine
Dunlosky et al. (2013) rated ten study techniques. Only two were rated **high utility**: *practice testing*
and *distributed (spaced) practice*. Rereading, highlighting and summarising were rated **low**. So in
Savant, most of your time goes on retrieving answers, not rereading. Lessons are short and designed to lead
into questions.

### 2. "Until I get everything right" = mastery learning, done properly
Bloom's mastery learning (formative test → corrective → retest until the criterion is met) gives
d ≈ 0.52 across 108 studies (Kulik, Kulik & Bangert-Drowns 1990). The effect is larger for students who
start out weaker. Two details matter, and Savant follows both:
- **The corrective must be different from the first teaching.** Re-showing the same paragraph is less
  effective. That is why re-teach cards use a new explanation and an analogy, and why the question format
  changes on a retry.
- **A higher criterion helps.** Much of the famous "2-sigma" tutoring result came from a 90% mastery
  criterion instead of 80%. Savant's criterion is 100% of points, which is your rule.

### 3. Why one correct answer per point per round is enough (and why you still come back)
Rawson, Dunlosky and colleagues found that answering a fact correctly several times *in a single session*
gives quickly diminishing returns. Three correct recalls **spread across three sessions** gave 68%
one-week retention, versus 26% for three correct recalls in one session. Learning to 1 correct recall and
then relearning in 3 later sessions beat learning to 7 correct recalls up front (≈72% vs ≈29%), for
similar effort. Relearning sessions also get fast: about 3 min per concept at first, about 1 min by the
third.

So Savant:
- requires each missed point to be answered correctly **on a new question** and **after a gap**. The
  re-ask goes in the next round, after other items, not straight after the miss, so you can't just echo
  the answer you just saw;
- doesn't make you grind the same point 3–5 times in one sitting;
- schedules **three short relearning sessions** for the chapter (+1 day, then +3, then +7). Each one is a
  quick test of the points, with anything missed re-asked until it's right.

### 4. Guess before you learn (pretesting)
Trying to answer a question *before* studying the material improves later memory of that material, even
when your guess is wrong, as long as the correct answer follows (Richland, Kornell & Kao 2009; Kornell,
Hays & Bjork 2009). Meta-analyses put the effect at about g = 0.34 (Boustani & Shanks 2022) to
g = 0.54 (St Hilaire et al. 2024). The benefit is mostly limited to the material that was pretested.
Questions placed between segments also reduce mind-wandering (Pan et al. 2020). So each subtopic opens
with 2–3 ungraded pre-questions on its **most important** points. Later quizzes ask about the same ideas
in a different form.

### 5. Short, self-paced lesson segments, key terms first
In Mayer's multimedia-learning research, *segmenting* (learner-paced chunks with a Continue button)
gave a median d ≈ 0.79 across 10 out of 10 experiments. *Pre-training* (learning the key terms and their
meanings before the explanation) also helps. Savant lessons therefore show **Key terms first**, then 2–5
short sections one at a time, then a worked example and common mistakes. Each section ends with an optional
**"Why?" prompt**: elaborative interrogation and self-explanation, both rated moderate utility by Dunlosky
et al.

### 6. The summary is something you *retrieve*, not reread
Reading a summary is restudy, which has low utility. Before Savant shows the summary, it asks you to
**write what you remember** (free recall, which is a form of practice testing). Then it shows the summary
so you can see what you left out. You can skip the writing, but doing it is the better choice.

### 7. Immediate, explanatory feedback, and test conditions in the finale
Feedback is essential after multiple-choice questions. Without it, students later "remember" the wrong
options (Butler & Roediger 2008). Feedback also helps when the answer was right but low-confidence.
In lab studies, *delayed* feedback sometimes wins, because it adds a spaced second exposure. Savant gets
both benefits:
- **while learning:** immediate feedback (the correct answer, why, why each wrong option is wrong, and the
  source quote), plus a **round review** listing your misses again at the end of the round;
- **in the chapter finale:** no feedback until the end (test conditions), then a full review.

### 8. Confidence ratings (hypercorrection)
Errors made **with high confidence** are corrected *more* readily after feedback than low-confidence
errors (Butterfield & Metcalfe 2001). Guesses that happen to be correct are fragile. So Savant has two
check buttons, **"Check — I'm sure"** and **"Check — not sure"**:
- a confident miss gets highlighted feedback ("Confident miss — this is a common trap"), which makes
  use of the hypercorrection effect;
- a correct answer marked *not sure* still counts for the round, but the point is marked **shaky**. It
  comes back in the next round *if there is one* (i.e. something else was missed), and either way it gets
  priority in later interleaved reviews, the chapter check, and becomes a flashcard at the end.

### 9. Mix in earlier subtopics (interleaving and cumulative review)
Interleaving gives g ≈ 0.42 overall (Brunmair & Richter 2019). It works best when the categories are
similar and you have to tell them apart, which is typical of subtopics within one chapter. From the second
subtopic onward, each Round 1 includes **up to 2 retrieval questions from earlier subtopics**, with shaky
points and previously missed points first. They follow the same "all right" rule. The chapter finale is
fully interleaved.

---

## How a subtopic plays out

```
 Pre-questions (2–3, ungraded, "guess first")      ── or ──  "Test out" → straight to Round 1
        ↓
 Lesson: key terms → short segments (Continue) → worked example → common mistakes
        ↓
 Recall: "write what you remember" → summary revealed
        ↓
 Round 1: one question per point (5–15 total) + up to 2 from earlier subtopics
        ↓   immediate feedback after each, confidence tap
 Round review: what you missed, explained again
        ↓
 Round 2..n: NEW questions on missed and shaky points only
        ↓   2nd miss on a point → re-teach card (different explanation)
        ↓   3rd+ miss → easier format + "open the source page"
 Every point right → subtopic mastered → next subtopic unlocks
```

After the last subtopic: **chapter check** (interleaved, test conditions) → fix-up round until everything
is right → chapter notes, flashcards for points you struggled with → relearning sessions at +1, +3 and
+7 days.

---

## References

- Bloom, B. S. (1984). The 2 sigma problem. *Educational Researcher*, 13(6), 4–16.
- Boustani, S., & Shanks, D. R. (2022). Modulation of the pretesting effect: A meta-analysis.
- Brunmair, M., & Richter, T. (2019). Similarity matters: A meta-analysis of interleaved learning and its moderators. *Psychological Bulletin*, 145(11).
- Butler, A. C., Karpicke, J. D., & Roediger, H. L. (2007). The effect of type and timing of feedback on learning from multiple-choice tests. *JEP: Applied*, 13(4).
- Butler, A. C., & Roediger, H. L. (2008). Feedback enhances the positive effects and reduces the negative effects of multiple-choice testing. *Memory & Cognition*, 36(3).
- Butterfield, B., & Metcalfe, J. (2001). Errors committed with high confidence are hypercorrected. *JEP: LMC*, 27(6).
- Dunlosky, J., Rawson, K. A., Marsh, E. J., Nathan, M. J., & Willingham, D. T. (2013). Improving students' learning with effective learning techniques. *Psychological Science in the Public Interest*, 14(1).
- Kornell, N., Hays, M. J., & Bjork, R. A. (2009). Unsuccessful retrieval attempts enhance subsequent learning. *JEP: LMC*, 35(4).
- Kulik, C.-L. C., Kulik, J. A., & Bangert-Drowns, R. L. (1990). Effectiveness of mastery learning programs: A meta-analysis. *Review of Educational Research*, 60(2).
- Mayer, R. E. (2021). *Multimedia Learning* (3rd ed.), segmenting and pre-training principles.
- Pan, S. C., Schmitt, A. G., Bjork, E. L., & Sana, F. (2020). Pretesting reduces mind wandering and enhances learning during online lectures. *JARMAC*, 9(4).
- Rawson, K. A., & Dunlosky, J. (2022). Successive relearning: An underexplored but potent technique for obtaining and maintaining knowledge. *Current Directions in Psychological Science*, 31(4).
- Richland, L. E., Kornell, N., & Kao, L. S. (2009). The pretesting effect. *JEP: Applied*, 15(3).
- St. Hilaire, K. J., et al. (2024). A meta-analysis of the pretesting effect.
- Vaughn, K. E., Dunlosky, J., & Rawson, K. A. (2016). Effects of successive relearning on recall: Does relearning override the effects of initial learning criterion? *Memory & Cognition*, 44(6).
