import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useParams } from 'react-router-dom';
import { ArrowLeft, LayoutGrid } from 'lucide-react';
import { api, type Response, type Reveal, type Test } from '../../api';
import { paths } from '../../paths';
import { Button, Loading, Segmented, btn, useToast, ask } from '../../components/ui';
import { QuestionView, isAnswered } from '../../components/QuestionView';
import { useDeck } from './DeckLayout';
import { useCountUp, useMainScrolled } from '../../motion';
import { t as lt, tf } from '../../i18n';

export default function TestTake() {
  const { testId } = useParams();
  const { deck, reload } = useDeck();
  const toast = useToast();
  const [test, setTest] = useState<Test | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [responses, setResponses] = useState<Record<number, Response>>({});
  const [now, setNow] = useState(Date.now());
  const [submitting, setSubmitting] = useState(false);
  const [filter, setFilter] = useState<'all' | 'wrong'>('all');
  const [navOpen, setNavOpen] = useState(false);
  const sent = useRef(false);
  const key = `lumen-test-${testId}`;
  // Hooks must run unconditionally (before the early returns below).
  const scoreShown = useCountUp(Math.round(test?.score ?? 0), 900);
  const scrolled = useMainScrolled();

  useEffect(() => {
    api<Test>(`/tests/${testId}`)
      .then((t) => {
        setTest(t);
        if (!t.submitted_at) {
          try {
            setResponses(JSON.parse(localStorage.getItem(key) ?? '{}'));
          } catch {
            /* ignore */
          }
        }
      })
      .catch((e) => setLoadError((e as Error).message));
  }, [testId, key]);

  useEffect(() => {
    if (test && !test.submitted_at) localStorage.setItem(key, JSON.stringify(responses));
  }, [responses, test, key]);

  const submit = useCallback(async () => {
    if (!test || sent.current) return;
    sent.current = true;
    setSubmitting(true);
    try {
      const out = await api<Test>(`/tests/${test.id}/submit`, { body: { responses } });
      localStorage.removeItem(key);
      setTest(out);
      document.querySelector('main')?.scrollTo({ top: 0 });
      void reload();
    } catch (e) {
      sent.current = false;
      toast((e as Error).message, 'err');
    } finally {
      setSubmitting(false);
    }
  }, [test, responses, key, reload, toast]);

  const deadline = test?.time_limit_sec ? new Date(test.started_at).getTime() + test.time_limit_sec * 1000 : null;
  useEffect(() => {
    if (!test || test.submitted_at || !deadline) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [test, deadline]);
  useEffect(() => {
    if (deadline && test && !test.submitted_at && now >= deadline) {
      toast(lt('toast.times.up.submitting.your.test'));
      void submit();
    }
  }, [now, deadline, test, submit, toast]);

  // Leaving a timed test is a real decision — the clock keeps running. Guard both
  // in-app navigation (blocker) and tab close/refresh (beforeunload). Answers are
  // autosaved either way, so this is a warning, not a lock.
  const timedInProgress = !!test && !test.submitted_at && !!deadline && !sent.current;
  const blocker = useBlocker(timedInProgress && !submitting);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    void ask(lt('tt.leaveAsk'), {
      body: lt('tt.leaveBody'),
      ok: lt('tt.leaveOk'),
    }).then((yes) => (yes ? blocker.proceed() : blocker.reset()));
  }, [blocker]);
  useEffect(() => {
    if (!timedInProgress) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [timedInProgress]);

  if (loadError)
    return (
      <div className="mx-auto max-w-md px-6 py-24 text-center">
        <h1 className="title">{lt('tt.cantOpen')}</h1>
        <p className="mt-3 text-[13.5px] text-muted">{loadError}</p>
        <Link to={paths.tests(deck.id)} className={btn('primary', 'md', 'mt-6')}>
          {lt('tt.backToTests')}
        </Link>
      </div>
    );
  if (!test) return <Loading />;
  const answered = test.questions.filter((q) => isAnswered(q, responses[q.id] ?? null)).length;

  // ---------------- results
  if (test.submitted_at && test.results) {
    const results = new Map(test.results.map((r) => [r.questionId, r]));
    const correct = test.results.filter((r) => r.correct).length;
    const blank = test.results.filter((r) => r.unanswered).length;
    const score = test.score ?? 0;
    const shown = test.questions.filter((q) => filter === 'all' || !results.get(q.id)?.correct);
    return (
      <div className="mx-auto max-w-[760px] px-5 pb-10 pt-6">
        <Link to={paths.tests(deck.id)} className="inline-flex items-center gap-1.5 text-[13px] text-muted hover:text-ink">
          <ArrowLeft className="size-3.5" /> {lt('tt.allTests')}
        </Link>
        <div className="mt-6 flex flex-wrap items-end gap-x-8 gap-y-4 border-b border-line pb-8">
          <div>
            <div className="eyebrow">{lt('tt.score')}</div>
            <div className={`num mt-1 font-serif text-[80px] leading-[0.9] tracking-[-0.03em] ${score >= 80 ? 'text-good' : score >= 60 ? 'text-ink' : 'text-bad'}`}>
              {scoreShown}
              <span className="text-[40px] text-faint">%</span>
            </div>
          </div>
          <div className="num pb-2 text-[14px] leading-relaxed text-ink-2">
            <div>
              <span className="font-semibold text-good">{correct}</span> {lt('tt.correct')} · <span className="font-semibold text-bad">{test.results.length - correct - blank}</span> {lt('tt.wrong')}
              {blank > 0 && (
                <>
                  {' '}
                  · <span className="font-semibold">{blank}</span> {lt('tt.blank')}
                </>
              )}
            </div>
            <div className="mt-3 flex gap-2">
              <Link to={paths.practice(deck.id)} className={btn('primary', 'sm')}>
                {lt('tt.practiceWeak')}
              </Link>
              <Link to={paths.tests(deck.id)} className={btn('secondary', 'sm')}>
                {lt('tests.newTest')}
              </Link>
            </div>
          </div>
        </div>
        <div className="mt-6 flex items-center justify-between">
          <h2 className="font-serif text-[22px]">{lt('tt.review')}</h2>
          <Segmented
            size="sm"
            value={filter}
            onChange={setFilter}
            options={[
              { value: 'all', label: tf('tt.filterAll', { n: test.questions.length }) },
              { value: 'wrong', label: tf('tt.filterMissed', { n: test.results.length - correct }) },
            ]}
          />
        </div>
        <div className="mt-2">
          {shown.map((q) => {
            const r = results.get(q.id);
            return (
              <div key={q.id} className="border-b border-line py-8">
                <QuestionView
                  size="md"
                  q={q}
                  number={test.questions.indexOf(q) + 1}
                  deckId={deck.id}
                  response={r?.response ?? null}
                  onChange={() => {}}
                  reveal={r ? ({ ...r, feedback: r.unanswered ? lt('tt.notAnswered') : r.feedback } as Reveal) : null}
                />
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // ---------------- taking
  const left = deadline ? Math.max(0, Math.floor((deadline - now) / 1000)) : null;
  const confirmSubmit = async () => {
    if (answered < test.questions.length && !(await ask(lt('tt.submitAsk'), { body: tf('tt.unanswered', { n: test.questions.length - answered }), ok: lt('tt.submit') }))) return;
    void submit();
  };
  const jump = (n: number) => {
    setNavOpen(false); // collapse first so the sticky bar height matches the scroll margin
    document.getElementById(`tq-${n}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const jumpUnanswered = () => {
    const idx = test.questions.findIndex((q) => !isAnswered(q, responses[q.id] ?? null));
    if (idx >= 0) jump(idx + 1);
  };
  return (
    <div>
      <div className={`sticky top-0 z-20 border-b border-line bg-paper/95 backdrop-blur transition-shadow duration-300 ${scrolled ? 'shadow-sm' : ''}`}>
        <div className="mx-auto flex max-w-[760px] items-center gap-3 px-5 py-3 sm:gap-4">
          <span className="num text-[13px] text-ink-2">
            <span className="font-semibold text-ink">{answered}</span> {lt('tt.of')} {test.questions.length} {lt('tt.answered')}
          </span>
          {test.questions.length > 5 && (
            <button
              type="button"
              onClick={() => setNavOpen((o) => !o)}
              aria-expanded={navOpen}
              aria-label={lt('aria.question.navigator')}
              className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-[12.5px] font-medium transition ${navOpen ? 'bg-sunk text-ink' : 'text-muted hover:text-ink'}`}
            >
              <LayoutGrid className="size-3.5" /> <span className="hidden sm:inline">{lt('tt.questionsNav')}</span>
            </button>
          )}
          {left !== null && (
            <span className={`num ml-auto font-mono text-[15px] ${left < 60 ? 'text-bad' : 'text-ink'}`}>
              {Math.floor(left / 60)}:{String(left % 60).padStart(2, '0')}
            </span>
          )}
          <Button variant="primary" size="sm" className={left === null ? 'ml-auto' : ''} loading={submitting} onClick={confirmSubmit}>
            {lt('tt.submit')}
          </Button>
        </div>
        {navOpen && (
          <div className="border-t border-line bg-surface/80">
            <div className="mx-auto max-w-[760px] px-5 py-3">
              <div className="flex flex-wrap gap-1.5">
                {test.questions.map((q, i) => {
                  const ok = isAnswered(q, responses[q.id] ?? null);
                  return (
                    <button
                      key={q.id}
                      type="button"
                      onClick={() => jump(i + 1)}
                      aria-label={`Question ${i + 1}${ok ? lt('tt.commaAnswered') : lt('tt.commaUnanswered')}`}
                      className={`num size-8 rounded-md border text-[12px] font-medium transition ${ok ? 'border-ink/20 bg-ink text-on-ink' : 'border-line-strong bg-surface text-muted hover:border-ink hover:text-ink'}`}
                    >
                      {i + 1}
                    </button>
                  );
                })}
              </div>
              {answered < test.questions.length && (
                <button type="button" onClick={jumpUnanswered} className="mt-2.5 text-[12.5px] font-medium text-muted hover:text-ink">
                  {lt('tt.jumpUnanswered')}
                </button>
              )}
            </div>
          </div>
        )}
        <div className="h-0.5 bg-sunk">
          <div className="h-full bg-ink transition-[width]" style={{ width: `${(answered / test.questions.length) * 100}%` }} />
        </div>
      </div>
      <div className="mx-auto max-w-[760px] px-5 pb-24">
        {test.questions.map((q, i) => (
          <div key={q.id} id={`tq-${i + 1}`} className="scroll-mt-20 border-b border-line py-10">
            <QuestionView size="md" q={q} number={i + 1} deckId={deck.id} response={responses[q.id] ?? null} onChange={(r) => setResponses((a) => ({ ...a, [q.id]: r }))} reveal={null} />
          </div>
        ))}
        <div className="mt-8 flex justify-end">
          <Button variant="primary" size="lg" loading={submitting} onClick={confirmSubmit}>
            {lt('tt.submitTest')}
          </Button>
        </div>
      </div>
    </div>
  );
}
