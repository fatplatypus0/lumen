import { Rich } from '../../components/Rich';
import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { Check, Crosshair, Flame, X, Zap } from 'lucide-react';
import { api, isBusy, pct, type WeakSpot } from '../../api';
import { paths } from '../../paths';
import { Info, Meter, Status, btn, stageTone, useToast } from '../../components/ui';
import { DatePicker } from '../../components/DatePicker';
import { useCountUp } from '../../motion';
import { useDeck } from './DeckLayout';
import { examInDays, examState } from '../../exam';
import { t, tf, tn } from '../../i18n';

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
  const toast = useToast();
  const masteryShown = useCountUp(Math.round(s.mastery * 100));
  const [history, setHistory] = useState<HistoryItem[]>([]);
  const [weak, setWeak] = useState<WeakSpot[]>([]);
  // Optimistic value: follows the pick while the PATCH is in flight so the countdown
  // updates at once; reverts (with an error toast) if the save fails.
  const [examDraft, setExamDraft] = useState<string | null>(null);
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
  const examIso = examDraft ?? deck.exam_date;
  const exam = examState(examIso);
  const daysLeft = exam.daysLeft; // null ⇔ no exam or exam already passed
  const dayDiff = daysLeft === null ? null : examInDays(daysLeft); // calendar days until the exam (0 = today)
  const perDay = daysLeft && daysLeft > 0 ? Math.max(10, Math.ceil((s.questions.total - s.questions.seen + toLearn * 4) / daysLeft)) : null;

  const headline =
    s.questions.total === 0
      ? preparing
        ? t('ov.statusReading')
        : t('ov.statusAdd')
      : s.questions.seen === 0
        ? t('ov.statusReady')
        : s.mastery >= 0.85
          ? t('ov.statusKnown')
          : tf('ov.toLearn', { n: toLearn, total: s.concepts.length });

  const setExam = async (v: string) => {
    const next = v || null;
    setExamDraft(next);
    try {
      await api(`/decks/${id}`, { method: 'PATCH', body: { exam_date: next } });
      toast(next ? t('tests.examSaved') : t('tests.examCleared'));
      await reload();
      setExamDraft((d) => (d === next ? null : d));
    } catch (e) {
      // Revert the optimistic value so the picker and the message agree, and say why.
      setExamDraft((d) => (d === next ? null : d));
      toast((e as Error).message, 'err');
    }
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
          <span className="font-medium text-bad">
            {t('ov.cantProcess')} {errors.length === 1 ? t('ov.aSource') : tf('ov.nSources', { n: errors.length })}.
          </span>{' '}
          <span className="text-ink-2">{errors.map((m) => `${m.name}: ${m.error}`).join(' · ')}</span>{' '}
          <Link to={paths.sources(id)} className="link">
            {t('ov.manageSources')}
          </Link>
        </div>
      )}
      {/* the final 48 hours get their own door: weakest material, rapid-fire, nothing new */}
      {dayDiff !== null && dayDiff <= 1 && s.questions.seen > 0 && (
        <div className="mb-8 flex flex-wrap items-center gap-x-4 gap-y-3 rounded-xl border border-mark-strong/50 bg-mark/25 px-5 py-4">
          <Zap aria-hidden className="size-5 shrink-0 text-ink" strokeWidth={2} />
          <div className="min-w-0 flex-1">
            <div className="text-[15px] font-semibold text-ink">{dayDiff === 0 ? t('ov.examToday') : tn('ov.examIn', dayDiff)}</div>
            <p className="mt-0.5 text-[12.5px] text-ink-2">{t('ov.examBlurb')}</p>
          </div>
          <Link to={paths.practice(id, { mode: 'cram' })} className={btn('primary', 'md')}>
            {t('ov.examCta')}
          </Link>
        </div>
      )}

      <div className="grid gap-10 lg:grid-cols-[1fr_300px] [&>*]:min-w-0">
        {/* readiness */}
        <section>
          <div className="eyebrow flex items-center gap-1.5">
            {t('ov.readiness')}
            <Info label={t('ov.readinessInfo')}>
              {t('ov.readinessBody1')} <b>{t('ov.todayWord')}</b>
              {t('ov.readinessBody2')}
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
                  {s.week.accuracy !== null ? tf('ov.answeredAt', { n: s.week.answered, pct: pct(s.week.accuracy) }) : tf('ov.answeredWeek', { n: s.week.answered })}
                </div>
              )}
            </div>
          </div>
          <Meter value={s.mastery} className="mt-6 max-w-xl" height="h-1.5" />
          {s.questions.seen > 0 && s.readiness.now > 0 && (
            <p className="mt-3 max-w-xl text-[12.5px] text-muted">
              {t('ov.retain1')} <b className="num text-ink-2">{pct(s.readiness.now)}</b> {t('ov.retain2')}
              {s.readiness.at_exam !== null && (
                <>
                  {' '}
                  {t('ov.retainAnd')} <b className="num text-ink-2">{pct(s.readiness.at_exam)}</b> {t('ov.retainExamDay')}
                </>
              )}
              {t('ov.retainTail')}
            </p>
          )}

          <div className="mt-7 flex flex-wrap gap-2">
            <Link to={paths.practice(id)} className={btn('primary', 'lg')}>
              {s.questions.seen ? t('ov.continuePractice') : t('ov.startPractice')}
            </Link>
            <Link to={paths.cards(id)} className={btn('secondary', 'lg')}>
              {s.cards.due ? (
                <>
                  {t('ov.reviewCards')} <span className="num rounded bg-mark px-1.5 text-[12px] font-semibold">{s.cards.due}</span>
                </>
              ) : (
                t('nav.flashcards')
              )}
            </Link>
            <Link to={paths.tests(id)} className={btn('ghost', 'lg')}>
              {t('ov.takeTest')}
            </Link>
          </div>
        </section>

        {/* exam */}
        <aside aria-label={t('aria.exam.date')} className="rounded-xl border border-line bg-surface p-5 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="eyebrow">{t('ov.examDate')}</span>
            {examIso && (
              <button className="inline-flex min-h-6 items-center rounded px-1 text-[12px] text-muted hover:text-ink" onClick={() => setExam('')}>
                {t('action.clear')}
              </button>
            )}
          </div>
          <DatePicker className="mt-2.5" value={examIso} onChange={(v) => void setExam(v)} ariaLabel={t('aria.exam.date')} />
          {!exam.set ? (
            <p className="mt-3 text-[12.5px] leading-relaxed text-muted">{t('ov.examHelper')}</p>
          ) : daysLeft === null ? (
            <p className="mt-3 text-[12.5px] text-muted">{t('ov.examPassed')}</p>
          ) : (
            <div className="mt-4">
              <div className="flex items-baseline gap-1.5">
                <span className="num font-serif text-[34px] leading-none">{daysLeft}</span>
                <span className="text-[13px] text-muted">{tn('ov.dayToGo', daysLeft)}</span>
              </div>
              {perDay && (
                <>
                  <div className="mt-4 flex justify-between text-[12.5px]">
                    <span className="text-muted">{t('nav.today')}</span>
                    <span className="num text-ink">
                      {s.today} / {perDay} {t('lib.questions')}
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
          [t('ov.streak'), `${s.streak}`, tn('ov.streakDay', s.streak)],
          [t('ov.accuracy7d'), s.week.accuracy === null ? '—' : pct(s.week.accuracy), ''],
          [t('ov.questionsSeen'), `${s.questions.seen}`, `${tf('ov.of', { n: s.questions.total })}${s.questions.retired ? tf('ov.retired', { n: s.questions.retired }) : ''}`],
          [t('ov.cardsDue'), `${s.cards.due}`, tf('ov.of', { n: s.cards.total })],
        ].map(([label, value, unit], i) => (
          <div key={label} className={`px-5 py-5 ${i % 2 ? 'border-l border-line' : ''} ${i >= 2 ? 'border-t border-line md:border-t-0' : ''} ${i === 2 ? 'md:border-l' : ''}`}>
            <div className="eyebrow">{label}</div>
            <div className="mt-2 flex items-baseline gap-1.5">
              {label === t('ov.streak') && s.streak > 0 && <Flame aria-hidden className="size-[18px] self-center text-mark-strong" strokeWidth={2} />}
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
              {t('ov.concepts')}
              <Info label={t('ov.masteryInfo')}>
                {t('ov.masteryBody1')} <b>{t('ov.decays')}</b> {t('ov.masteryBody2')}
              </Info>
            </h2>
            <span className="text-[12.5px] text-muted">{t('ov.weakestFirst')}</span>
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
            <p className="mt-4 text-[13.5px] text-muted">{preparing ? t('ov.conceptsPending') : t('ov.noConcepts')}</p>
          ) : filtered.length === 0 ? (
            <p className="mt-4 text-[13.5px] text-muted">{tf('ov.noMatch', { q: conceptQuery })}</p>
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
                    {t('ov.practiceArrow')}
                  </Link>
                </div>
              ))}
              {!showAllConcepts && !conceptQuery && filtered.length > visibleConcepts.length && (
                <button type="button" onClick={() => setShowAllConcepts(true)} className="mt-3 text-[12.5px] font-medium text-muted hover:text-ink">
                  {tf('ov.showAll', { n: filtered.length })}
                </button>
              )}
            </div>
          )}
        </section>

        <div className="space-y-10">
          {weak.length > 0 && (
            <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="flex items-center gap-2 font-serif text-[22px]">
                <Crosshair aria-hidden className="size-4.5 text-mark-strong" strokeWidth={2} /> {t('ov.weakSpots')}
              </h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{t('ov.weakBlurb')}</p>
              <ul className="mt-4 space-y-3">
                {weak.slice(0, 3).map((w) => (
                  <li key={w.id}>
                    <Link to={paths.practice(id, { concept: w.id })} className="group block">
                      <div className="flex items-baseline justify-between gap-3">
                        <span className="truncate text-[13px] text-ink group-hover:underline">{w.name}</span>
                        <span className="num shrink-0 text-[11.5px] text-muted">{pct(w.mastery)}</span>
                      </div>
                      <Meter value={w.mastery} className="mt-1.5" height="h-1" />
                      {w.forgetInDays != null && (
                        <span className={`mt-1 block text-[11px] ${w.forgetInDays <= 0 ? 'text-bad' : 'text-faint'}`}>
                          {w.forgetInDays <= 0 ? t('ov.fadingNow') : tf('ov.fadesIn', { n: Math.ceil(w.forgetInDays) })}
                        </span>
                      )}
                    </Link>
                  </li>
                ))}
              </ul>
              <Link to={paths.practice(id, { mode: 'weak' })} className={`${btn('secondary', 'sm')} mt-4`}>
                {t('ov.drillAll')}
              </Link>
            </section>
          )}
          {s.questions.mistakes > 0 && (
            <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="font-serif text-[22px]">{t('ov.errorLog')}</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
                <b className="num text-ink">{s.questions.mistakes}</b> {tn('ov.mistakeQ', s.questions.mistakes)} {t('ov.mistakeTail')}
              </p>
              <Link to={paths.practice(id, { mode: 'mistakes' })} className={`${btn('secondary', 'sm')} mt-3`}>
                {t('ov.fixThem')}
              </Link>
            </section>
          )}
          {s.calibration.n >= 10 && (
            <section className="rounded-xl border border-line bg-surface p-5 shadow-xs">
              <h2 className="font-serif text-[22px]">{t('ov.calibTitle')}</h2>
              <p className="mt-1 text-[12.5px] leading-relaxed text-muted">
                {t('ov.from')} {s.calibration.n} {t('ov.confRated')}
              </p>
              <dl className="mt-4 space-y-3">
                <div className="flex items-baseline justify-between text-[13px]">
                  <dt className="text-muted">{t('ov.feltSure')}</dt>
                  <dd className="num font-semibold">
                    {s.calibration.sure.accuracy === null ? '—' : pct(s.calibration.sure.accuracy)} {t('ov.right')}
                  </dd>
                </div>
                <div className="flex items-baseline justify-between text-[13px]">
                  <dt className="text-muted">{t('ov.feltUnsure')}</dt>
                  <dd className="num font-semibold">
                    {s.calibration.unsure.accuracy === null ? '—' : pct(s.calibration.unsure.accuracy)} {t('ov.right')}
                  </dd>
                </div>
              </dl>
              <p className="mt-3 border-t border-line pt-3 text-[12.5px] leading-relaxed text-ink-2">
                {s.calibration.gap === null ? t('ov.calibLow') : s.calibration.gap >= 0.25 ? t('ov.calibGood') : s.calibration.gap >= 0.1 ? t('ov.calibMid') : t('ov.calibBad')}
                {s.calibration.confidentMissRate !== null && s.calibration.confidentMissRate >= 0.4 && (
                  <>
                    {' '}
                    {pct(s.calibration.confidentMissRate)} {t('ov.missSureTail')}
                  </>
                )}
              </p>
              {s.calibration.brier !== null && <p className="mt-1.5 text-[12px] text-muted">{tf('ov.brier', { v: s.calibration.brier.toFixed(2) })}</p>}
            </section>
          )}
          <section>
            <h2 className="font-serif text-[22px]">{t('ov.recentAnswers')}</h2>
            {history.length === 0 ? (
              <p className="mt-3 text-[13.5px] text-muted">{t('ov.noAnswers')}</p>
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
              <h2 className="font-serif text-[22px]">{t('nav.sources')}</h2>
              <Link to={paths.sources(id)} className="text-[12.5px] text-muted hover:text-ink">
                {t('action.manage')}
              </Link>
            </div>
            <ul className="mt-3 border-t border-line">
              {deck.materials.map((m) => (
                <li key={m.id}>
                  <Link to={paths.file(id, m.id)} className="flex items-center gap-3 border-b border-line py-2.5 text-[13px] hover:text-ink">
                    <span className="min-w-0 flex-1 truncate text-ink-2">{m.name}</span>
                    <span className="num shrink-0 text-[12px] text-faint">{m.page_count ? `${m.page_count} pp.` : t('ov.textUnit')}</span>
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
      <div className="eyebrow">{t('ov.howWorks')}</div>
      <div className="mt-3 grid gap-5 sm:grid-cols-3">
        {[
          [t('ov.how1h'), t('ov.how1d')],
          [t('ov.how2h'), t('ov.how2d')],
          [t('ov.how3h'), t('ov.how3d')],
        ].map(([head, d]) => (
          <div key={head}>
            <div className="text-[13.5px] font-semibold">{head}</div>
            <p className="mt-1 text-[12.5px] leading-relaxed text-muted">{d}</p>
          </div>
        ))}
      </div>
      <div className="mt-4 flex flex-wrap gap-2">
        <Link to={paths.savant(deckId)} className={btn('primary', 'sm')} onClick={dismiss}>
          {t('ov.startSavant')}
        </Link>
        <Link to={paths.practice(deckId)} className={btn('ghost', 'sm')} onClick={dismiss}>
          {t('ov.jumpPractice')}
        </Link>
      </div>
    </div>
  );
}
