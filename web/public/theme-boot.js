// Apply the saved theme before first paint (logic mirrors src/theme.ts).
// window.__LUMEN_THEME__ is set by the server (the saved choice, prepended to this file
// when Lumen serves the built app); browser storage is the fallback everywhere else.
// Kept as an external file — not inline — so the Content-Security-Policy can stay
// script-src 'self' with no hashes or unsafe-inline.
(function () {
  try {
    var p = window.__LUMEN_THEME__ || JSON.parse(localStorage.getItem('lumen-theme') || '{}');
    var dark = p.mode === 'dark' || (p.mode === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    var d = document.documentElement;
    d.dataset.mode = dark ? 'dark' : 'light';
    d.dataset.theme = dark ? p.dark || 'graphite' : p.light || 'paper';
    d.dataset.pdf = p.pdf || 'original';
    d.dataset.textsize = p.textSize === 'large' || p.textSize === 'xlarge' ? p.textSize : 'standard';
  } catch (e) {}
})();
