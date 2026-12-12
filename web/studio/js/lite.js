// AutoGlow TV pages (Studio output, Dashboard, Club Stats) - light mode for weak screens: TV browsers and
// any screen that turns out too slow. The WebGL camera picture alone takes more memory than an old TV's
// browser gets, so it stutters for seconds and then closes the page. Light mode leaves out WebGL, filters
// and endless animations (CSS: .lite) and shows smaller camera pictures at a calmer pace.
// ?lite=1 switches it on, ?lite=0 off (also on a TV).
// ?auto=1: opened from /tv (web/studio/start.html), which picks the mode per screen. Too slow here goes back
// there (it then tries the next mode), and the page tells it that it is alive and works.

const TV = /web0s|webos|netcast|tizen|smart-?tv|hbbtv|bravia|viera|vidaa|android ?tv|google ?tv|\baft[a-z0-9]+\b|crkey|roku/i;
const params = new URLSearchParams(location.search);
const asked = params.get('lite');
export const LITE = asked === '1' || (asked !== '0' && TV.test(navigator.userAgent));
const AUTO = params.get('auto') === '1' && window.self === window.top;

const MIN_FPS = 18;
const SAMPLE_MS = 3000;
const EVERY_MS = 10000;

// The page's call at its start. A screen that draws too slowly twice in a row opens the page again in
// light mode (a fresh page also gives back all the memory the heavy one took).
export function startLite(page) {
  if (LITE) document.documentElement.classList.add('lite');
  if (AUTO) tellTv();
  if (!AUTO && (LITE || asked === '0' || window.self !== window.top)) return;
  let slow = 0;
  const sample = () => {
    if (document.hidden) { setTimeout(sample, EVERY_MS); return; }
    const t0 = performance.now();
    let frames = 0;
    let hidden = false;
    const onHide = () => { hidden = true; };
    document.addEventListener('visibilitychange', onHide);
    const count = () => {
      frames++;
      const ms = performance.now() - t0;
      if (ms < SAMPLE_MS && !hidden) { requestAnimationFrame(count); return; }
      document.removeEventListener('visibilitychange', onHide);
      // A hidden page draws nothing: that says nothing about the screen
      const fps = frames / ms * 1000;
      slow = !hidden && fps < MIN_FPS ? slow + 1 : 0;
      if (slow < 2) { setTimeout(sample, slow ? 0 : EVERY_MS); return; }
      const go = () => {
        if (AUTO) {
          location.replace(`/tv?failed=${LITE ? 'lite' : 'page'}${params.get('debug') ? '&debug=1' : ''}`);
          return;
        }
        const q = new URLSearchParams(location.search);
        q.set('lite', '1');
        location.replace(`${location.pathname}?${q}`);
      };
      // Also to the AutoGlow log: a TV has no developer tools to see it
      fetch('/api/studio/output-log', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ camera: page, message: `Too slow here (${fps.toFixed(1)} fps): ${AUTO ? (LITE ? 'the video next' : 'trying the light page') : 'light mode'}`, secure: window.isSecureContext, webcodecs: typeof VideoDecoder !== 'undefined' })
      }).then(go, go);
    };
    requestAnimationFrame(count);
  };
  setTimeout(sample, 1500);
}

// /tv's record for this screen (start.html): alive every 10 s; after 45 s this mode counts as working
function tellTv() {
  const update = change => {
    try {
      const r = JSON.parse(localStorage.getItem('agTv')) || {};
      change(r);
      localStorage.setItem('agTv', JSON.stringify(r));
    } catch { /* no storage here: /tv then goes by order alone */ }
  };
  setInterval(() => update(r => { r.alive = Date.now(); }), 10000);
  setTimeout(() => update(r => { r.mode = LITE ? 'lite' : 'page'; r.ok = true; }), 45000);
}
