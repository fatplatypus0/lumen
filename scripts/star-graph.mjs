/**
 * Regenerates docs/assets/stars.svg — a self-hosted star-history chart for the README.
 *
 * Why not star-history.com? This sandbox (and the README) can only rely on hosts we
 * control or github.com itself, so the graph is generated from the GitHub API and
 * committed as a plain SVG. .github/workflows/star-graph.yml runs this daily and
 * commits the result when it changes.
 *
 * Usage:  GITHUB_TOKEN=<token> node scripts/star-graph.mjs
 * Auth is optional for public repos but recommended (rate limits).
 */
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const REPO = 'fatplatypus0/lumen';
const OUT = new URL('../docs/assets/stars.svg', import.meta.url);

// The gh CLI (preinstalled on GitHub Actions runners and in this sandbox) handles
// auth and TLS; plain fetch() can't pass certificate checks behind the sandbox proxy.
function gh(args, extraEnv = {}) {
  return JSON.parse(execFileSync('gh', ['api', ...args], { encoding: 'utf8', env: { ...process.env, ...extraEnv } }));
}

// --- data ------------------------------------------------------------------
const created = new Date(gh([`repos/${REPO}`]).created_at);
const stars = [];
for (let page = 1; ; page++) {
  const batch = gh(['-H', 'Accept: application/vnd.github.star+json', `repos/${REPO}/stargazers?per_page=100&page=${page}`]);
  for (const s of batch) stars.push(new Date(s.starred_at));
  if (batch.length < 100) break;
}
stars.sort((a, b) => a - b);

// Axis window: repo creation → end of the current month (snapped so the SVG only
// changes when a star lands or the month turns — no daily commit churn).
const now = new Date();
const monthEnd = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1) - 1;
const t0 = created.getTime();
const t1 = Math.max(monthEnd, stars.length ? stars[stars.length - 1].getTime() : 0, t0 + 86400000);

// --- scales ----------------------------------------------------------------
const W = 800;
const H = 420;
const ml = 64;
const mr = 28;
const mt = 78;
const mb = 54;
const plotW = W - ml - mr;
const plotH = H - mt - mb;

function niceTicks(max) {
  if (max <= 0) return [0];
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  const step = (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 5 ? 5 : 10) * mag;
  const ticks = [];
  for (let v = 0; v <= max + 1e-9; v += step) ticks.push(Math.round(v * 1e9) / 1e9);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

const yTicks = niceTicks(stars.length);
const yTop = Math.max(yTicks[yTicks.length - 1], 1);

const xTicks = [];
for (let d = Date.UTC(created.getUTCFullYear(), created.getUTCMonth(), 1); d <= t1; d = Date.UTC(new Date(d).getUTCFullYear(), new Date(d).getUTCMonth() + 1, 1)) {
  if (d >= t0) xTicks.push(d);
}

const px = (t) => ml + ((t - t0) / (t1 - t0)) * plotW;
const py = (v) => H - mb - (v / yTop) * plotH;

const monthFmt = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });
const xLabel = (t) => {
  const d = new Date(t);
  const label = monthFmt.format(d);
  return d.getUTCFullYear() !== now.getUTCFullYear() || d.getUTCMonth() === 0 ? `${label} ${d.getUTCFullYear()}` : label;
};

// --- geometry --------------------------------------------------------------
// one step up per star; run flat at zero from repo creation to the first star
const running = stars.length ? [[px(t0), py(0)]] : [];
for (let i = 0; i < stars.length; i++) running.push([px(stars[i].getTime()), py(i + 1)]);
if (!running.length) running.push([px(t0), py(0)], [px(t1), py(0)]);
else if (running[running.length - 1][0] < px(t1) - 0.5) running.push([px(t1), py(stars.length)]);

const linePath = running.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
const areaPath = `${linePath} L${running[running.length - 1][0].toFixed(1)},${py(0).toFixed(1)} L${running[0][0].toFixed(1)},${py(0).toFixed(1)} Z`;

const dots =
  stars.length && stars.length <= 300 ? running.map(([x, y]) => `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.5" fill="#e3b341" stroke="#ffffff" stroke-width="1.5"/>`).join('\n  ') : '';

const grid = yTicks
  .map(
    (v) => `<line x1="${ml}" y1="${py(v).toFixed(1)}" x2="${W - mr}" y2="${py(v).toFixed(1)}" stroke="#232628"/>
  <text x="${ml - 10}" y="${(py(v) + 4).toFixed(1)}" text-anchor="end" class="tick">${v}</text>`,
  )
  .join('\n  ');

const xLabels = xTicks.map((t) => `<text x="${px(t).toFixed(1)}" y="${H - mb + 22}" text-anchor="middle" class="tick">${xLabel(t)}</text>`).join('\n  ');

const starCount = stars.length;
const starWord = starCount === 1 ? 'star' : 'stars';

// --- svg -------------------------------------------------------------------
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="Star history of ${REPO}: ${starCount} ${starWord}">
  <defs>
    <linearGradient id="area" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#e3b341" stop-opacity="0.28"/>
      <stop offset="100%" stop-color="#e3b341" stop-opacity="0.02"/>
    </linearGradient>
    <style>
      .title { font: 600 20px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #e8e8ea; }
      .sub { font: 400 13px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #98989e; }
      .tick { font: 400 11px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #98989e; }
      .note { font: 400 13px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #8a8a90; }
      .foot { font: 400 11px ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif; fill: #8a8a90; }
    </style>
  </defs>
  <rect x="0.5" y="0.5" width="${W - 1}" height="${H - 1}" rx="8" fill="#111112" stroke="#2a2a2c"/>
  <path d="M12 2.6l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L4.8 7.9l5-.7z" transform="translate(${ml - 26} 24) scale(1.15)" fill="#e3b341"/>
  <text x="${ml}" y="41" class="title">Star history</text>
  <text x="${ml}" y="63" class="sub">${REPO} · ${starCount} ${starWord}</text>
  ${grid}
  <line x1="${ml}" y1="${H - mb}" x2="${W - mr}" y2="${H - mb}" stroke="#2f2f33"/>
  ${xLabels}
  <path d="${areaPath}" fill="url(#area)"/>
  <path d="${linePath}" fill="none" stroke="#e3b341" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>
  ${dots ? `  ${dots}` : ''}
  ${starCount === 0 ? `<text x="${(ml + W - mr) / 2}" y="${py(0) - 14}" text-anchor="middle" class="note">No stars yet — this line climbs with every star</text>` : ''}
  <text x="${W - mr}" y="${H - 16}" text-anchor="end" class="foot">generated by scripts/star-graph.mjs</text>
</svg>
`;

writeFileSync(OUT, svg);
console.log(`wrote ${OUT.pathname} — ${starCount} ${starWord}, window ${created.toISOString().slice(0, 10)} → ${new Date(t1).toISOString().slice(0, 10)}`);
