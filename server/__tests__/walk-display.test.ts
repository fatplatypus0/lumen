import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { RecallScoringNotice, WalkPageCheckResult, WalkProgressSummary } from '../../web/src/pages/deck/WalkthroughSummary';

describe('walkthrough progress presentation', () => {
  it('keeps passed checks and untested read-only pages separate even when the walk is finished', () => {
    const html = renderToStaticMarkup(createElement(WalkProgressSummary, { total: 3, passed: 2, readOnly: 1, complete: true }));
    expect(html).toContain('2/3');
    expect(html).toContain('pages passed a current check');
    expect(html).toContain('1 marked read without questions');
    expect(html).toContain('read-only pages have not been tested');
    expect(html).toContain('2 of 3 pages have a current passed check; 1 marked read without questions');
  });

  it('does not say every page passed when all pages were only read', () => {
    const html = renderToStaticMarkup(createElement(WalkProgressSummary, { total: 2, passed: 0, readOnly: 2, complete: true }));
    expect(html).toContain('0/2');
    expect(html).toContain('2 marked read without questions');
    expect(html).not.toContain('all pages have a current passed check');
  });

  it('shows due and shaky checks separately from current passes', () => {
    const html = renderToStaticMarkup(createElement(WalkProgressSummary, { total: 4, passed: 1, readOnly: 1, recheckDue: 1, shaky: 1, complete: false, currentPage: 2 }));
    expect(html).toContain('1/4');
    expect(html).toContain('1 due for a recheck');
    expect(html).toContain('1 need another try');
    expect(html).toContain('resumes at page 2');
  });

  it('shows score, pass threshold and incomplete question coverage', () => {
    const html = renderToStaticMarkup(createElement(WalkPageCheckResult, { correct: 1, total: 1, passed: true, questions: 1, targetQuestions: 3, coverage: 'few' }));
    expect(html).toContain('Page check passed');
    expect(html).toContain('100%');
    expect(html).toContain('at least 70%');
    expect(html).toContain('suggested target 3');
    expect(html).toContain('more questions needed');
    expect(html).toContain('doesn’t guarantee every idea was tested');
  });

  it('does not round a score below the passing threshold up to 70%', () => {
    const html = renderToStaticMarkup(createElement(WalkPageCheckResult, { correct: 6996, total: 10000, passed: false, questions: 10000, targetQuestions: 4, coverage: 'covered' }));
    expect(html).toContain('Needs another look');
    expect(html).toContain('69.9%');
  });

  it('does not imply an estimated target when there is little readable text', () => {
    const html = renderToStaticMarkup(createElement(WalkPageCheckResult, { correct: 0, total: 1, passed: false, questions: 1, targetQuestions: 0, coverage: 'low_text' }));
    expect(html).toContain('Needs another look');
    expect(html).toContain('too little readable text to estimate a question target');
  });

  it('warns when the active question count differs from the last check', () => {
    const html = renderToStaticMarkup(createElement(WalkPageCheckResult, { correct: 1, total: 1, passed: true, questions: 2, targetQuestions: 2, coverage: 'covered' }));
    expect(html).toContain('number of active questions has changed since this check');
  });

  it('explains that typed recall is ungraded and the selected answer determines the score', () => {
    const html = renderToStaticMarkup(createElement(RecallScoringNotice));
    expect(html).toContain('not graded');
    expect(html).toContain('selected answer determines the score');
  });
});
