/**
 * Regenerate the app icons in web/public/icons from the Lumen column mark.
 * One-off tool — sharp is not a project dependency:
 *
 *   npm i --no-save sharp && node scripts/make-icons.mjs
 */
import { mkdir } from 'node:fs/promises';
import sharp from 'sharp';

const INK = '#161514';
const PAPER = '#f6f5f1';

// The column mark (same geometry as web/src/components/Layout.tsx), natural box 110x94.
const MARK = `
  <g fill="${INK}">
    <rect x="33" y="0" width="44" height="6"/>
    <rect x="20" y="12" width="70" height="6"/>
    <rect x="33" y="37" width="6" height="57"/>
    <rect x="46" y="37" width="6" height="46"/>
    <rect x="58" y="37" width="6" height="46"/>
    <rect x="71" y="37" width="6" height="46"/>
    <rect x="33" y="88" width="44" height="6"/>
  </g>
  <path d="M23 38A10 10 0 1 1 13 28H97A10 10 0 1 1 87 38" stroke="${INK}" stroke-width="6" fill="none"/>`;

/** Square tile: paper background, mark centered at `scale` of the canvas (plus stroke padding). */
function tile(size, scale, radius = 0) {
  const w = (118 / scale) * 1; // mark viewBox is 118x102 incl. stroke overhang
  const h = (102 / scale) * 1;
  const box = Math.max(w, h);
  const x = -(box - 110) / 2 - 4; // center the 110x94 content, -4 for stroke overhang
  const y = -(box - 94) / 2 - 4;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${x} ${y} ${box} ${box}">
    <rect x="${x}" y="${y}" width="${box}" height="${box}" rx="${(radius / size) * box}" fill="${PAPER}"/>
    ${MARK}
  </svg>`;
}

await mkdir(new URL('../web/public/icons', import.meta.url), { recursive: true });
const out = (name) => new URL(`../web/public/icons/${name}`, import.meta.url).pathname;
const png = (svg, size, name) => sharp(Buffer.from(svg), { density: 300 }).resize(size, size).png().toFile(out(name));

await Promise.all([
  png(tile(32, 0.72, 7), 32, 'favicon-32.png'),
  png(tile(180, 0.62), 180, 'apple-touch-icon.png'), // iOS rounds corners itself → full-bleed square
  png(tile(192, 0.62), 192, 'icon-192.png'),
  png(tile(512, 0.62), 512, 'icon-512.png'),
  png(tile(512, 0.45), 512, 'icon-512-maskable.png'), // extra padding: safe zone for maskable icons
]);
console.log('icons written to web/public/icons');
