import { Rich } from '../../components/Rich';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Crosshair, Flame, X, Zap } from 'lucide-react';
import { api, isBusy, pct, type WeakSpot } from '../../api';
import { paths } from '../../paths';
import { Info, Meter, Status, btn, stageTone } from '../../components/ui';
import { useCountUp } from '../../motion';
import { useDeck } from './DeckLayout';
import { t } from '../../i18n';

interface HistoryItem {
  id: number;
  stem: string;
  correct: number;
  created_at: string;
}

export default function Overview() {
  const { deck, reload } = useDeck();
  const s = deck.stats;
  const id = deck.id;
  const masteryShown = useCountUp(Math.round(s.mastery * 100));
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [weak, setWeak] = useState<WeakSpot[]>([]);
  useEffect(() => {
    api<HistoryItem[]>(`/decks/${id}/history`)
      .then((h) => setHistory(h.slice(0, 6)))
      .catch(() => {});
    api<WeakSpot[]>(`/decks/${id}/weakspots`)
      .then(setWeak)
      .catch(() => {});
    // eslint-disable-next-line react/exhaustive-effect-dependencies -- questions.seen is the intentional trigger: refresh history after reviews
  }, [id, s.questions.seen]);

  const errors = deck.materials.filter((m) => m.status === 'error');
  const preparing = deck.materials.some(isBusy) && s.questions.total === 0;
  const toLearn = s.concepts.filter((c) => c.mastery < 0.85).length;
  const daysLeft = deck.exam_date ? Math.ceil((new Date(deck.exam_date + 'T23:59:59').getTime() - Date.now()) / 86400000) : null;
  const perDay = daysLeft && daysLeft > 0 ? Math.max(10, Math.ceil((s.questions.total - s.questions.seen + toLearn * 4) / daysLeft)) : null;

  const headline =
    s.questions.total === 0
      ? preparing
        ? 'Lumen is reading your sources.'
        : 'Add a source to get started.'
      : s.questions.seen === 0
        ? 'Ready when you are.'
        : s.mastery >= 0.85
          ? 'You know this material.'
          : `${toLearn} of ${s.concepts.length} concepts still to learn.`;

  const setExam = async (v: string) => {
    await api(`/decks/${id}`, { method: 'PATCH', body: { exam_date: v || null } });
    void reload();
  };

  const concepts = useMemo(() => [...s.concepts].sort((a, b) => a.mastery - b.mastery || b.importance - a.importance), [s.concepts]);
  const [conceptQuery, setConceptQuery] = useState('');
  const [showAllConcepts, setShowAllConcepts] = useState(false);
  const filtered = useMemo(() => {
    const q = conceptQuery.trim().toLowerCase();
    return q ? concepts.filter((c) => c.name.toLowerCase().includes(q) || (c.summary ?? '').toLowerCase().includes(q)) : concepts;
  }, [concepts, conceptQuery]);
  const visibleConcepts = showAllConcepts || conceptQuery ? filtered : filtered.slice(0, 12);

  return (
    <div className="mx-auto max-w-6xl px-5 pb-20 pt-8 md:px-8">
      <OnboardCard show={s.questions.total > 0 && s.questions.seen === 0} deckId={id} />
      {errors.length > 0 && (
        <div className="mb-6 rounded-lg border border-bad/25 bg-bad-bg px-4 py-3 text-[13px]">
          <span className="font-medium text-bad">Couldn’t process {errors.length === 1 ? 'a source' : `${errors.length} sources`}.</span>{' '}
          <span className="text-ink-2">{errors.map((m) => `${m.name}: ${m.error}`).join(' · ')}</span>{' '}
          <Link to={paths.sources(id)} className="link">
            Manage sources
          </Link>
        </div>
      )}
      {/* the final 48 hours get their own door: weakest material, rapid-fire, nothing new */}
      {daysLeft !== null && daysLeft >= 0 && daysLeft <= 2 && s.questions.seen > 0 && (
        <div className="mb-8 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-mark-strong/50 bg-mark/25 px-5 py-4">
          <Zap aria-hidden className="size-5 shrink-0 text-ink" strokeWidth={2} />
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-ink">{daysLeft === 0 ? 'Exam day is here.' : `Exam in ${daysLeft} day${daysLeft === 1 ? '' : 's'}.`}</div>
            <p className="mt-0.5 text-[12.5px] text-ink-2">Switch to exam-day mode — your weakest material first, rapid-fire, nothing new.</p>
          </div>
          <Link to={paths.practice(id, { mode: 'cram' })} className={btn('primary', 'md')}>
            Exam-day mode
          </Link>
        </div>
      )}

      <div className="grid gap-10 lg:grid-cols-[1fr_300px] [&>*]:min-w-0">
        {/* readiness */}
        <section>
          <div className="eyebrow flex items-center gap-1.5">
            Readiness
            <Info label="What readiness means">
              How much of this deck you’d get right <b>today</b>: what you’ve mastered, discounted by how much has faded since you last reviewed it. It drops when you stay away — that’s your memory’s
              normal forgetting. Reviewing brings it back up and makes it fade slower each time.
            </Info>
          </div>
          <div className="mt-2 flex flex-wrap items-end gap-x-6 gap-y-2">
            <div className="num font-serif text-[76px] font-[400] leading-[0.9] tracking-[-0.03em]">
              {masteryShown}
              <span className="text-[40px] text-faint">%</span>
            </div>
            <div className="max-w-md pb-1.5">
              <div className="text-[17px] font-medium leading-snug">{headline}</div>
              {s.questions.seen > 0 && (
                <div className="mt-1 text-[13.5px] text-muted">
                  {s.week.answered} answered this week{s.week.accuracy !== null && <> at {pct(s.week.accuracy)} accuracy</>}.
                </div>
              )}
            </div>
          </div>
          <Meter value={s.mastery} className="mt-6 max-w-xl" height="h-1.5" />
          {s.questions.seen > 0 && s.readiness.now > 0 && (
            <p className="mt-3 max-w-xl text-[12.5px] text-muted">
              If you stopped studying today, you’d remember about <b className="num text-ink-2">{pct(s.readiness.now)}</b> of it right now
              {s.readiness.at_exam !== null && (
                <>
                  {' '}
                  and <b className="num text-ink-2">{pct(s.readiness.at_exam)}</b> by exam day
                </>
              )}
              . Reviews below keep that curve up.
            </p>
          )}

          <div className="mt-7 flex flex-wrap gap-2">
            <Link to={paths.practice(id)} className={btn('primary', 'lg')}>
              {s.questions.seen ? 'Continue practice' : 'Start practice'}
            </Link>
            <Link to={paths.cards(id)} className={btn('secondary', 'lg')}>
              {s.cards.due ? (
                <>
                  Review flashcards <span className="num rounded bg-mark px-1.5 text-[12px] font-semibold">{s.cards.due}</span>
                </>
              ) : (
                'Flashcards'
              )}
            </Link>
            <Link to={paths.tests(id)} className={btn('ghost', 'lg')}>
              Take a practice test
            </Link>
          </div>
        </section>

        {/* exam */}
        <aside aria-label={t('aria.exam.date')} className="rounded-xl border border-line bg-surface p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="eyebrow">Exam date</span>
            {deck.exam_date && (
              <button className="inline-flex min-h-6 items-center rounded px-1 text-[12px] text-muted hover:text-ink" onClick={() => setExam('')}>
                Clear
              </button>
            )}
          </div>
          <input type="date" className="input mt-2.5" value={deck.exam_date ?? ''} onChange={(e) => setExam(e.target.value)} aria-label={t('aria.exam.date')} />
          {daysLeft === null ? (
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">Set a date and Lumen will suggest how much to practice each day.</p>
          ) : daysLeft < 0 ? (
            <p className="mt-3 text-[12.5px] text-muted">That date has passed.</p>
          ) : (
            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="num font-serif text-[34px] leading-none">{daysLeft}</span>
                <span className="text-[13px] text-muted">day{daysLeft === 1 ? '' : 's'} to go</span>
              </div>
              {perDay && (
                <>
                  <div className="mt-4 flex justify-between text-[12.5px]">
                    <span className="text-muted">Today</span>
                    <span className="num text-ink">
                      {s.today} / {perDay} questions
                    </span>
                  </div>
                  <Meter value={s.today / perDay} tone={s.today >= perDay ? 'good' : 'ink'} className="mt-1.5" />
                </>
              )}
            </div>
          )}
        </aside>
      </div>

      {/* stat strip */}
      <div className="mt-12 grid grid-cols-2 border-y border-line md:grid-cols-4">
        {[
          ['Streak', `${s.streak}`, s.streak === 1 ? 'day' : 'days'],
          ['Accuracy · 7 days', s.week.accuracy === null ? '—' : pct(s.week.accuracy), ''],
          ['Questions seen', `${s.questions.seen}`, `of ${s.questions.total}${s.questions.retired ? ` · ${s.questions.retired} retired` : ''}`],
          ['Cards due', `${s.cards.due}`, `of ${s.cards.total}`],
        ].map(([label, value, unit], i) => (
          <div key={label} className={`px-5 py-5 ${i % 2 ? 'border-l border-line' : ''} ${i >= 2 ? 'border-t border-line md:border-t-0' : ''} ${i === 2 ? 'md:border-l' : ''}`}>
            <div className="eyebrow">{label}</div>
            <div className="mt-2 flex items-baseline gap-1.5">
              {label === 'Streak' && s.streak > 0 && <Flame aria-hidden className="size-[18px] self-center text-mark-strong" strokeWidth={2} />}
              <span className="num font-serif text-[28px] font-[500] leading-none tracking-[-0.015em]">{value}</span>
              {unit && <span className="text-[12.5px] text-muted">{unit}</span>}
            </div>
          </div>
        ))}
      </div>

      <div className="mt-12 grid gap-10 lg:grid-cols-[1fr_320px] [&>*]:min-w-0">
        <section>
          <div className="flex items-baseline justify-between gap-4">
            <h2 className="flex items-center gap-2 font-serif text-[22px]">
              Concepts
              <Info label="How concept mastery works">
                Each bar is one idea from your sources, scored by your answers — and it <b>decays over time</b> until you review again, so yesterday’s 90% can be today’s 70%. Weakest first, because
                that’s where the next mark is.
              </Info>
            </h2>
            <span className="text-[12.5px] text-muted">Weakest first</span>
          </div>
          {concepts.length > 8 && (
            <input
              type="search"
              value={conceptQuery}
              onChange={(e) => setConceptQuery(e.target.value)}
              placeholder={`Search ${concepts.length} concepts…`}
              aria-label={t('aria.search.concepts')}
              className="input mt-3 h-9 max-w-xs text-[13px]"
            />
          )}
          {concepts.length === 0 ? (
            <p className="mt-4 text-[13.5px] text-muted">{preparing ? 'Concepts will appear as soon as your sources are processed.' : 'No concepts yet.'}</p>
          ) : filtered.length === 0 ? (
            <p className="mt-4 text-[13.5px] text-muted">No concepts match “{conceptQuery}”.</p>
          ) : (
            <div className="mt-4 border-t border-line">
              {visibleConcepts.map((c) => (
                <div key={c.id} className="group grid grid-cols-[1fr_auto] items-center gap-x-6 border-b border-line py-3 sm:grid-cols-[1fr_96px_120px_64px]">
                  <div className="min-w-0">
                    <div className="truncate text-[14px] font-medium">
                      <Rich text={c.name} />
                    </div>
                    {c.summary && (
                      <div className="truncate text-[12.5px] text-muted">{c.summary.replace(new RegExp(`^${c.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s+(is|are)\\s+`, 'i'), '')}</div>
                    )}
                  </div>
                  <Status label={c.label} className="hidden sm:inline-flex" />
                  <div className="hidden items-center gap-2 sm:flex">
                    <Meter value={c.mastery} tone={stageTone(c.label)} />
                    <span className="num w-8 text-right text-[11.5px] text-muted">{pct(c.mastery)}</span>
                  </div>
                  <Link
                    to={paths.practice(id, { concept: c.id })}
                    className="justify-self-end text-[12.5px] font-medium text-muted transition hover:text-ink focus-visible:opacity-100 sm:opacity-0 sm:group-focus-within:opacity-100 sm:group-hover:opacity-100"
                  >
                    Practice →
                  </Link>
                </div>
              ))}
              {!showAllConcepts && !conceptQuery && filtered.length > visibleConcepts.length && (
                <button type="button" onClick={() => setShowAllConcepts(true)} className="mt-3 text-[12.5px] font-medium text-muted hover:text-ink">
                  Show all {filtered.length} concepts →
                </button>
              )}
            </div>
          )}
        </section>

        <div className="space-y-10">
          {weak.length > 0 && (
            <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="flex items-center gap-2 font-serif text-[22px]">
                <Crosshair aria-hidden className="size-4.5 text-mark-strong" strokeWidth={2} /> Weak spots
              </h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">Concepts you’ve practiced that aren’t sticking — the highest-leverage place to spend your next session.</p>
              <ul className="mt-4 space-y-3">
                {weak.slice(0, 3).map((w) => (
                  <li key={w.id}>
                    <Link to={paths.practice(id, { concept: w.id })} className="group block">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-[13px] text-ink group-hover:underline">{w.name}</span>
                        <span className="num shrink-0 text-[11.5px] text-muted">{pct(w.mastery)}</span>
                      </div>
                      <Meter value={w.mastery} className="mt-1.5" height="h-1" />
                    </Link>
                  </li>
                ))}
              </ul>
              <Link to={paths.practice(id, { mode: 'weak' })} className={`${btn('secondary', 'sm')} mt-4`}>
                Drill them all
              </Link>
            </section>
          )}
          {s.questions.mistakes > 0 && (
            <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="font-serif text-[22px]">Clear your error log</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
                <b className="num text-ink">{s.questions.mistakes}</b> question{s.questions.mistakes === 1 ? '' : 's'} you got wrong on the last try. Turning errors into corrects is the highest-value
                practice there is — most people never go back.
              </p>
              <Link to={paths.practice(id, { mode: 'mistakes' })} className={`${btn('secondary', 'sm')} mt-3`}>
                Fix them now
              </Link>
            </section>
          )}
          {s.calibration.n >= 10 && (
            <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="font-serif text-[22px]">Do you know what you know?</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">From {s.calibration.n} confidence-rated answers in Savant Mode.</p>
              <dl className="mt-4 space-y-3">
                <div className="flex items-baseline justify-between text-[13px]">
                  <dt className="text-muted">When you felt sure</dt>
                  <dd className="num font-semibold">{s.calibration.sure.accuracy === null ? '—' : pct(s.calibration.sure.accuracy)} right</dd>
                </div>
                <div className="flex items-baseline justify-between text-[13px]">
                  <dt className="text-muted">When you felt unsure</dt>
                  <dd className="num font-semibold">{s.calibration.unsure.accuracy === null ? '—' : pct(s.calibration.unsure.accuracy)} right</dd>
                </div>
              </dl>
              <p className="mt-3 border-t border-line pt-3 text-[12.5px] leading-relaxed text-ink-2">
                {s.calibration.gap === null
                  ? 'Rate a few more answers to see how well-calibrated you are.'
                  : s.calibration.gap >= 0.25
                    ? 'Well calibrated: your confidence is a reliable signal. Trust it when deciding what to review.'
                    : s.calibration.gap >= 0.1
                      ? 'Fairly calibrated, but “sure” still misses sometimes — double-check the ideas you feel only mostly sure about.'
                      : 'Your confidence barely predicts your accuracy — feeling sure isn’t evidence here. Let the questions, not the feeling, decide what you review.'}
                {s.calibration.confidentMissRate !== null && s.calibration.confidentMissRate >= 0.4 && (
                  <> {pct(s.calibration.confidentMissRate)} of your misses felt sure — those get re-taught immediately and re-tested the next day.</>
                )}
              </p>
            </section>
          )}
          <section>
            <h2 className="font-serif text-[22px]">Recent answers</h2>
            {history.length === 0 ? (
              <p className="mt-3 text-[13.5px] text-muted">Nothing yet. Your answers will show up here.</p>
            ) : (
              <ul className="mt-4 space-y-3">
                {history.map((h) => (
                  <li key={h.id} className="flex gap-2.5 text-[13px] leading-snug">
                    {h.correct ? <Check className="mt-0.5 size-3.5 shrink-0 text-good" strokeWidth={2.5} /> : <X className="mt-0.5 size-3.5 shrink-0 text-bad" strokeWidth={2.5} />}
                    <span className="line-clamp-2 text-ink-2">
                      <Rich text={h.stem} />
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section>
            <div className="flex items-baseline justify-between">
              <h2 className="font-serif text-[22px]">Sources</h2>
              <Link to={paths.sources(id)} className="text-[12.5px] text-muted hover:text-ink">
                Manage
              </Link>
            </div>
            <ul className="mt-3 border-t border-line">
              {deck.materials.map((m) => (
                <li key={m.id}>
                  <Link to={paths.file(id, m.id)} className="flex items-center gap-3 border-b border-line py-2.5 text-[13px] hover:text-ink">
                    <span className="min-w-0 flex-1 truncate text-ink-2">{m.name}</span>
                    <span className="num shrink-0 text-[12px] text-faint">{m.page_count ? `${m.page_count} pp.` : 'text'}</span>
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- first-visit guide
/**
 * Shown once (per browser), on a fresh deck before any practice: the three-step loop that
 * makes Lumen work. Without this, a new user lands on a page of zeros with seven tabs.
 */
function OnboardCard({ show, deckId }: { show: boolean; deckId: number }) {
  const KEY = 'lumen-onboarded';
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(KEY) === '1';
    } catch {
      return false;
    }
  });
  if (!show || dismissed) return null;
  const dismiss = () => {
    setDismissed(true);
    try {
      localStorage.setItem(KEY, '1');
    } catch {
      /* ignore */
    }
  };
  return (
    <div className="relative mb-8 rounded-xl border border-line bg-surface p-5 shadow-xs md:p-6">
      <button type="button" onClick={dismiss} aria-label={t('aria.dismiss.3')} className="absolute right-3 top-3 rounded-md p-1.5 text-muted hover:bg-sunk hover:text-ink">
        <X className="size-4" />
      </button>
      <div className="eyebrow">How Lumen works</div>
      <div className="mt-3 grid gap-5 sm:grid-cols-3">
        {[
          ['1 · Learn', 'Savant teaches the material chapter by chapter and checks you understood each piece.'],
          ['2 · Practice', 'Questions adapt to your mistakes. Getting it wrong here is the fastest way to learn it.'],
          ['3 · Remember', 'Flashcards come back right before you’d forget — a few minutes daily beats cramming.'],
        ].map(([head, d]) => (
          <div key={head}>
            <div className="text-[13.5px] font-semibold">{head}</div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{d}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link to={paths.savant(deckId)} className={btn('primary', 'sm')} onClick={dismiss}>
          Start with Savant
        </Link>
        <Link to={paths.practice(deckId)} className={btn('ghost', 'sm')} onClick={dismiss}>
          Jump straight to practice
        </Link>
      </div>
    </div>
  );
}
