import { Rich } from './Rich';
import { Link } from 'react-router-dom';
import { ArrowRight, Check, X } from 'lucide-react';
import type { Question, Response, Reveal } from '../api';
import { pct } from '../api';
import { paths } from '../paths';
import { Status } from './ui';
import { t, tf } from '../i18n';

const LETTERS = 'ABCDEFGH';

export function isAnswered(q: Question, r: Response | null): boolean {
  if (!r) return false;
  if (q.type === 'mc') return typeof r.choice === 'number';
  if (q.type === 'tf') return typeof r.answer === 'boolean';
  if (q.type === 'multi') return (r.choices?.length ?? 0) > 0;
  return typeof r.answer === 'string' && r.answer.trim().length > 0;
}

type OptState = 'idle' | 'chosen' | 'correct' | 'missed' | 'wrong' | 'dim';
const ROW: Record<OptState, string> = {
  idle: 'border-line bg-surface hover:border-line-strong hover:bg-paper',
  chosen: 'border-ink bg-paper',
  correct: 'border-good/50 bg-good-bg',
  missed: 'border-good/50 border-dashed bg-surface',
  wrong: 'border-bad/40 bg-bad-bg',
  dim: 'border-line bg-surface opacity-60',
};
const KEY: Record<OptState, string> = {
  idle: 'border-line-strong text-muted',
  chosen: 'border-ink bg-ink text-on-ink',
  correct: 'border-good bg-good text-on-ink',
  missed: 'border-good text-good',
  wrong: 'border-bad bg-bad text-on-ink',
  dim: 'border-line text-faint',
};

export function QuestionView({
  q,
  deckId,
  response,
  onChange,
  reveal,
  onOverride,
  onReport,
  number,
  size = 'lg',
  animate = false,
}: {
  q: Question;
  deckId: number;
  response: Response | null;
  onChange: (r: Response) => void;
  reveal: Reveal | null;
  onOverride?: () => void;
  onReport?: () => void;
  number?: number;
  size?: 'lg' | 'md';
  /** Play reveal theater (shake on a wrong pick, checks that draw in). Practice turns this
   *  on; review surfaces that reveal many questions at once leave it off. */
  animate?: boolean;
}) {
  const locked = !!reveal;

  const state = (i: number): OptState => {
    const chosen = q.type === 'mc' ? response?.choice === i : !!response?.choices?.includes(i);
    if (!reveal) return chosen ? 'chosen' : 'idle';
    const right = q.type === 'mc' ? reveal.answer === i : Array.isArray(reveal.answer) && reveal.answer.includes(i);
    if (right) return chosen || q.type === 'mc' ? 'correct' : 'missed';
    return chosen ? 'wrong' : 'dim';
  };

  const options: { label: string; key: string; st: OptState; why?: string; pick: () => void }[] =
    q.type === 'tf'
      ? [true, false].map((v, i) => ({
          label: v ? t('qv.true') : t('qv.false'),
          key: v ? 'T' : 'F',
          st: !reveal ? (response?.answer === v ? 'chosen' : 'idle') : reveal.answer === v ? 'correct' : response?.answer === v ? 'wrong' : 'dim',
          pick: () => onChange({ answer: v }),
          why: undefined,
          i,
        }))
      : (q.options ?? []).map((o, i) => ({
          label: o,
          key: LETTERS[i],
          st: state(i),
          why: reveal?.option_explanations?.[i],
          pick: () => {
            if (q.type === 'mc') onChange({ choice: i });
            else {
              const cur = new Set(response?.choices ?? []);
              if (cur.has(i)) cur.delete(i);
              else cur.add(i);
              onChange({ choices: [...cur].sort() });
            }
          },
        }));

  return (
    <div>
      {/* Meta row (type · concept · level · Report): only where questions are numbered
          (tests & reviews). On focused question screens (Practice, Savant) it's just
          clutter above the stem — the question type is obvious from the controls. */}
      {number !== undefined && (
        <div className="flex items-center gap-2 text-[12px] text-muted">
          <span className="num font-mono font-medium text-ink">{String(number).padStart(2, '0')}</span>
          <span>{t('q.type.' + q.type)}</span>
          {q.concept && (
            <>
              <span className="text-faint">·</span>
              <span className="truncate text-ink-2">{q.concept}</span>
            </>
          )}
          <span className="text-faint">·</span>
          <span title={t('title.difficulty')}>
            {t('q.level')} {q.level}
          </span>
          {onReport && (
            <button onClick={onReport} className="ml-auto text-faint transition hover:text-ink">
              {t('q.report')}
            </button>
          )}
        </div>
      )}

      {q.figure && (
        <figure className={`${number !== undefined ? 'mt-3 ' : ''}mb-1`}>
          <img src={`/api/decks/${deckId}/figures/${q.figure.id}/image`} alt={q.figure.caption} loading="lazy" className="max-h-72 rounded-lg border border-line bg-surface object-contain" />
          <figcaption className="mt-1.5 text-[12px] text-muted">{q.figure.caption}</figcaption>
        </figure>
      )}
      <h2 className={`${number !== undefined ? 'mt-3 ' : ''}font-serif font-[430] leading-[1.3] tracking-[-0.01em] text-ink ${size === 'lg' ? 'text-[25px] md:text-[27px]' : 'text-[20px]'}`}>
        <Rich text={q.stem} />
      </h2>
      {q.type === 'multi' && !locked && (
        <p className="mt-2 text-[13px] text-muted">
          {t('q.selectPrefix')} {q.selectCount ? `${q.selectCount}` : t('q.allThatApply')}.
        </p>
      )}

      {q.type === 'short' || q.type === 'recall' ? (
        <div className="mt-5">
          <textarea
            className={`input font-serif text-[17px] ${q.type === 'recall' ? 'min-h-40' : 'min-h-28'} ${reveal ? (reveal.correct ? '!border-good/50 !bg-good-bg' : '!border-bad/40 !bg-bad-bg') : ''}`}
            aria-label={t('aria.your.answer')}
            placeholder={q.type === 'recall' ? t('ph.recall.write') : t('ph.type.your.answer')}
            disabled={locked}
            value={typeof response?.answer === 'string' ? response.answer : ''}
            onChange={(e) => onChange({ answer: e.target.value })}
            data-autofocus
          />
          {!locked && <div className="mt-1.5 text-[12px] text-faint">{q.type === 'recall' ? t('q.recallHint') : t('q.enterHint')}</div>}
          {reveal && (
            <div className="mt-3 text-[14px]">
              <span className="text-muted">{q.type === 'recall' ? t('q.modelAnswer') : t('q.expected')} </span>
              <span className="font-medium text-ink">
                <Rich text={String(reveal.answer)} />
              </span>
              {q.type === 'short' && reveal.accept && reveal.accept.length > 1 && (
                <span className="text-muted">
                  {' '}
                  {t('q.alsoAccepted')}{' '}
                  {reveal.accept
                    .filter((a) => a !== reveal.answer)
                    .slice(0, 3)
                    .join(', ')}
                </span>
              )}
            </div>
          )}
        </div>
      ) : (
        <div className={`mt-5 ${q.type === 'tf' ? 'grid grid-cols-2 gap-2.5' : 'space-y-2'}`}>
          {options.map((o) => (
            <button
              key={o.key}
              disabled={locked}
              onClick={o.pick}
              className={`flex w-full items-start gap-3 rounded-lg border px-4 py-2.5 text-left transition disabled:cursor-default ${ROW[o.st]} ${animate && o.st === 'wrong' ? 'shake' : ''}`}
            >
              <span
                className={`mt-px flex size-[22px] shrink-0 items-center justify-center border font-mono text-[11px] font-medium ${q.type === 'multi' ? 'rounded-[5px]' : 'rounded-full'} ${KEY[o.st]}`}
              >
                {o.st === 'correct' || o.st === 'missed' ? (
                  <Check className={`size-3 ${animate ? 'draw-check' : ''}`} strokeWidth={2.5} />
                ) : o.st === 'wrong' ? (
                  <X className="size-3" strokeWidth={2.5} />
                ) : (
                  o.key
                )}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[15px] leading-snug text-ink">
                  <Rich text={o.label} />
                </span>
                {o.why && (
                  <span className={`mt-1 block text-[13px] leading-snug ${o.st === 'correct' || o.st === 'missed' ? 'text-good' : 'text-muted'}`}>
                    <Rich text={o.why} />
                  </span>
                )}
              </span>
            </button>
          ))}
        </div>
      )}

      {reveal && <Feedback reveal={reveal} deckId={deckId} onOverride={onOverride} animate={animate} />}
    </div>
  );
}

export function Feedback({ reveal, deckId, onOverride, animate = false }: { reveal: Reveal; deckId: number; onOverride?: () => void; animate?: boolean }) {
  const src = reveal.source;
  const unanswered = reveal.feedback === 'Not answered.';
  const masteryPct = Math.round((reveal.concept?.mastery ?? 0) * 100);
  const meterColor = masteryPct >= 70 ? 'bg-good' : masteryPct >= 40 ? 'bg-mark-strong' : 'bg-bad';
  return (
    <div className="rise mt-6 border-t border-line pt-5">
      {/* verdict as a badge you see before you read; role=status announces it on reveal */}
      <div role="status" className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
        <span aria-hidden className={`flex size-8 shrink-0 items-center justify-center rounded-full ${reveal.correct ? 'bg-good text-on-ink' : 'bg-bad text-on-ink'}`}>
          {reveal.correct ? <Check className={`size-4 ${animate ? 'draw-check' : ''}`} strokeWidth={2.75} /> : <X className="size-4" strokeWidth={2.75} />}
        </span>
        <span className="font-serif text-[20px] leading-none text-ink">
          {reveal.correct ? (reveal.score < 1 ? t('q.verdict.partly') : t('q.verdict.correct')) : unanswered ? t('q.verdict.unanswered') : t('q.verdict.notQuite')}
        </span>
        {reveal.feedback && !unanswered && (
          <span className="text-[13.5px] text-ink-2">
            <Rich text={reveal.feedback} />
          </span>
        )}
        {!reveal.correct && onOverride && (
          <button onClick={onOverride} className="ml-auto rounded-full px-2.5 py-1 text-[12.5px] font-medium text-muted transition hover:bg-sunk hover:text-ink">
            {t('q.iWasRight')}
          </button>
        )}
      </div>
      {reveal.explanation && (
        <p className="mt-3 max-w-[62ch] text-[15px] leading-relaxed text-ink-2">
          <Rich text={reveal.explanation} />
        </p>
      )}

      {/* source quote: a quiet citation strip, not a card */}
      {src.material && (src.quote || src.page) && (
        <figure className="mt-5 flex gap-3">
          <span aria-hidden className="w-[3px] shrink-0 rounded-full bg-mark-strong" />
          <div className="min-w-0 flex-1">
            {src.quote && <blockquote className="font-serif text-[14.5px] italic leading-relaxed text-ink-2">“{src.quote}”</blockquote>}
            <figcaption className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[12px] text-faint">
              <span className="truncate">{src.material.name}</span>
              {src.page && (
                <span className="num">
                  p. {src.page}
                  {src.originalPage && src.originalPage !== src.page ? ` (original p. ${src.originalPage})` : ''}
                </span>
              )}
              <Link to={paths.file(deckId, src.material.id, { page: src.page })} className="ml-auto inline-flex items-center gap-1 font-medium text-ink-2 transition hover:text-ink">
                {t('q.openPage')}
                <ArrowRight className="size-3.5" strokeWidth={2} />
              </Link>
            </figcaption>
          </div>
        </figure>
      )}

      {/* concept standing: chip + mastery meter instead of a text row */}
      {reveal.concept && (
        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="inline-flex max-w-full items-center rounded-full bg-sunk px-3 py-1 text-[12px] font-medium text-ink-2">
            <span className="truncate">
              <Rich text={reveal.concept.name} />
            </span>
          </span>
          <span className="inline-flex items-center gap-2" title={tf('q.masteryTitle', { pct: pct(reveal.concept.mastery), name: reveal.concept.name })}>
            <span className="h-1.5 w-16 overflow-hidden rounded-full bg-line" aria-hidden>
              <span className={`block h-full rounded-full transition-[width] duration-500 ${meterColor}`} style={{ width: `${masteryPct}%` }} />
            </span>
            <span className="num text-[12px] text-muted">{pct(reveal.concept.mastery)}</span>
          </span>
          <Status label={reveal.concept.label} />
        </div>
      )}
    </div>
  );
}
