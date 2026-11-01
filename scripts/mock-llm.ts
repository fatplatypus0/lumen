/**
 * Mock OpenAI-compatible server for testing provider fallback.
 *   npx tsx scripts/mock-llm.ts [port=4010]
 * The first path segment picks the behaviour, e.g. base URL http://127.0.0.1:4010/429/v1
 *   ok | 429 | 500 | 401 | 404 | slow (hangs 45 s) | empty | badjson | down (closes the socket)
 *   delay (savant answers after 2.5 s)
 *   savant (plausible Savant Mode outline / lesson / question JSON built from the prompt)
 * GET /stats returns hit counts per mode; POST /reset clears them.
 */
import http from 'node:http';

const port = Number(process.argv[2] ?? 4010);
const hits: Record<string, number> = {};

http
  .createServer(async (req, res) => {
    const [, mode = 'ok'] = (req.url ?? '/').split('/');
    if (req.url === '/stats') return res.end(JSON.stringify(hits));
    if (req.url === '/reset') {
      for (const k of Object.keys(hits)) delete hits[k];
      return res.end('{}');
    }
    let raw = '';
    for await (const c of req) raw += c;
    hits[mode] = (hits[mode] ?? 0) + 1;
    const body = JSON.parse(raw || '{}') as { model?: string; response_format?: unknown };
    const reply = (content: string) => {
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
    };
    switch (mode) {
      case '429':
        res.writeHead(429, { 'retry-after': '20', 'content-type': 'application/json' });
        return res.end(JSON.stringify({ error: { message: 'Rate limit reached for requests' } }));
      case '500':
        res.writeHead(500);
        return res.end(JSON.stringify({ error: { message: 'Internal error' } }));
      case '401':
        res.writeHead(401);
        return res.end(JSON.stringify({ error: { message: 'Incorrect API key provided' } }));
      case '404':
        res.writeHead(404);
        return res.end(JSON.stringify({ error: { message: `The model ${body.model} does not exist` } }));
      case 'slow':
        await new Promise((r) => setTimeout(r, 45_000));
        return reply('ready');
      case 'empty':
        return reply('');
      case 'badjson':
        return reply('Sure! Here are your questions: not json at all');
      case 'down':
        return req.socket.destroy();
      case 'savant':
        return reply(savantReply(body as { messages?: { content: string }[] }));
      case 'delay': // like savant, but each answer takes 2.5 s (tests serverless time-budget hand-off)
        await new Promise((r) => setTimeout(r, 2500));
        return reply(savantReply(body as { messages?: { content: string }[] }));
      default:
        return reply(body.response_format ? JSON.stringify({ ok: true, from: body.model }) : `ready (${body.model})`);
    }
  })
  .listen(port, '127.0.0.1', () => console.log(`mock LLM on http://127.0.0.1:${port}`));

/** Fake-but-valid answers for the Savant Mode prompts, derived from the source text in the prompt. */
function savantReply(body: { messages?: { content: string }[] }): string {
  const user = body.messages?.map((m) => m.content).join('\n') ?? '';
  if (user.includes('<<<STUDENT ANSWER')) {
    // recall check: first point right, second partly, third wrong, rest missing
    const n = (user.split('LEARNING POINTS the student must know')[1] ?? '').split('\n').filter((l) => /^\d+\. \[/.test(l)).length;
    const answer = (user.split('<<<STUDENT ANSWER\n')[1] ?? '').split('\nSTUDENT ANSWER>>>')[0];
    const st = ['correct', 'partial', 'wrong'];
    return JSON.stringify({
      overall: 'You have the core idea, but two points are missing and one is mixed up.',
      points: Array.from({ length: n }, (_, i) => ({
        n: i + 1,
        status: st[i] ?? 'missing',
        note: `Note for point ${i + 1}: the mitochondrion makes ATP, about $36$ per glucose via $\\ce{C6H12O6 + 6O2 -> 6CO2 + 6H2O}$.`,
      })),
      errors: [
        { you_wrote: answer.split(/\s+/).slice(0, 6).join(' '), correction: 'Ribosomes, not the nucleus, build proteins.', why: 'Both are involved in making proteins, so they are easy to mix up.' },
      ],
      focus: 'Review the difference between the nucleus and ribosomes.',
    });
  }
  if (user.includes('Split this chapter into its natural SUBTOPICS')) {
    const heads = [...user.matchAll(/^(\d+\.\d+ [A-Z][^\n]{2,60})$/gm)].map((m) => m[1]);
    const pages = [...user.matchAll(/\[Page (\d+)\]\n([^]*?)(?=\n\[Page|$)/g)];
    const pageOf = (h: string) => Number(pages.find((p) => p[2].includes(h))?.[1] ?? 1);
    return JSON.stringify({ title: 'Cells', subtopics: heads.map((h) => ({ title: h.replace(/^\d+\.\d+ /, ''), first_words: h, page_from: pageOf(h), page_to: pageOf(h) })) });
  }
  if (user.includes('Design a COMPLETE lesson') && !user.includes('LEARNING POINTS:')) {
    const src = (user.split('SOURCE TEXT (this subtopic only):')[1] ?? '').split('Design a COMPLETE lesson')[0];
    const page = Number(src.match(/\[Page (\d+)\]/)?.[1] ?? 1);
    const sents = src
      .replace(/\[Page \d+\]/g, ' ')
      .replace(/\s+/g, ' ')
      .split(/(?<=\.)\s+/)
      .filter((x) => x.length > 30)
      .slice(0, 5);
    const pts = sents.slice(0, Math.max(3, Math.min(5, sents.length)));
    return JSON.stringify({
      points: pts.map((t, i) => ({ label: t.split(' ').slice(0, 3).join(' '), text: t, importance: i === 0 ? 3 : 2, page, front: `Explain: ${t.split(' ').slice(0, 4).join(' ')}…`, back: t })),
      lesson: {
        hook: 'Why does this matter? Because everything else in the chapter builds on it.',
        key_terms: pts.slice(0, 3).map((t) => ({ term: t.split(' ').slice(0, 2).join(' '), meaning: t.slice(0, 90) })),
        sections: pts.slice(0, 3).map((t, i) => ({ heading: `Idea ${i + 1}`, body: `**${t.split(' ')[0]}** — ${t}`, why: `Why is it true that ${t.slice(0, 50).toLowerCase()}…?`, page })),
        example: { title: 'A quick example', body: `Imagine a lab sample. ${pts[0] ?? ''}` },
        mistakes: ['Confusing the two main terms -> they differ in one key property.'],
      },
      summary: pts,
    });
  }
  if (user.includes('LEARNING POINTS:')) {
    const block = user.split('LEARNING POINTS:')[1].split('For EACH learning point')[0];
    const pts = [...block.matchAll(/^(\d+)\. (.+)$/gm)].map((m) => ({ n: Number(m[1]), text: m[2] }));
    const page = Number(user.match(/\[Page (\d+)\]/)?.[1] ?? 1);
    const questions = pts.flatMap((p) => [
      {
        point: p.n,
        type: 'mc',
        level: 1,
        stem: `Which statement is supported by the text (point ${p.n})?`,
        options: [p.text, 'The opposite of that is true.', 'This only happens in plants.', 'This only applies to viruses.'],
        answer: 0,
        explanation: p.text,
        option_explanations: ['Correct.', 'No.', 'No.', 'No.'],
        page,
        quote: p.text.slice(0, 120),
      },
      { point: p.n, type: 'tf', level: 2, stem: `True or false: ${p.text}`, answer: true, explanation: p.text, page, quote: p.text.slice(0, 120) },
      {
        point: p.n,
        type: 'mc',
        level: 3,
        stem: `A student is asked about point ${p.n} in a new scenario. Which idea applies?`,
        options: ['None of these ideas', p.text.slice(0, 80), 'An unrelated process', 'A made-up rule'],
        answer: 1,
        explanation: p.text,
        page,
        quote: p.text.slice(0, 120),
      },
    ]);
    return JSON.stringify({ questions });
  }
  if (user.includes('Re-teach this one point')) return '**In short:** think of it like a factory.\n\nThe likely confusion was mixing up two terms. Remember: *one key difference*.';
  return 'A simpler explanation, written by the mock.';
}
