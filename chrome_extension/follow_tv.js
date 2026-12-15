// AutoGlow Bridge - TV mode for a board's follow page (play.autodarts.com/boards/<id>/follow?agtv=1).
// Autodarts' follow page shows the same controls as the play page (Next, undo, board control,
// settings, the referee). On a TV they are clutter, and with the board owner's login a tap would
// change the running game. TV mode hides them and the banner, and ignores every tap, click and key.
// Club Stats' "follow the board" (web/studio/js/club.js, /club/live?follow=<board>) opens this page with
// agback (its own address) and agmid (the match it saw start): once that match is over, or none
// shows up, the TV goes back to Club Stats with left=<match>, so it doesn't come straight back here.
(() => {
  if (window.__autoglowFollowTv) return;
  window.__autoglowFollowTv = true;

  const KEY = 'autoglow-follow-tv';
  const LINGER_MS = 30000;      // the final score stays up this long
  const ABORT_MS = 3000;        // an aborted match goes back almost at once
  const NO_MATCH_MS = 60000;    // no live match on the page this long: back to Club Stats
  const ABORT_WORDS = ['abort', 'aborted', 'delete', 'deleted', 'stop', 'stopped', 'cancel', 'cancelled', 'canceled'];

  const onFollow = () => /^\/boards\/[^/]+\/follow\/?$/.test(location.pathname);
  if (!onFollow()) return;

  // The address options, kept for the tab: Autodarts' router may drop query parameters it doesn't know
  const q = new URLSearchParams(location.search);
  let opts = null;
  if (q.get('agtv') === '1') {
    const back = q.get('agback') || '';
    opts = { back: /^https?:\/\//.test(back) ? back : '', mid: q.get('agmid') || '' };
    try { sessionStorage.setItem(KEY, JSON.stringify(opts)); } catch { /* private window */ }
  } else {
    try { opts = JSON.parse(sessionStorage.getItem(KEY) || 'null'); } catch { opts = null; }
  }
  if (!opts) return;

  // --- Look: only the scores, the legs and the board -----------------------------------------------
  const css = `
    html.agtv, html.agtv * { cursor: none !important; }
    html.agtv body { pointer-events: none !important; user-select: none !important; }
    /* Every control is a <button>; the player names are role="button" divs and stay */
    html.agtv button { display: none !important; }
    /* The viewer count next to the statistics and settings buttons in the top bar */
    html.agtv header > div:has(button) { display: none !important; }
    /* Autodarts' notice banner above the page */
    html.agtv #root > div > div.shrink-0:has(> * button) { display: none !important; }
    /* The control bar under the board (board control, settings, undo, Next) */
    html.agtv [class*="safe-area-bottom"]:has(button) { display: none !important; }
  `;
  const style = document.createElement('style');
  style.id = 'autoglow-follow-tv';
  style.textContent = css;
  const addStyle = () => {
    document.documentElement.classList.add('agtv');
    if (!style.isConnected) (document.head || document.documentElement).appendChild(style);
  };
  addStyle();
  document.addEventListener('DOMContentLoaded', addStyle);

  // Nothing on the page reacts to the TV: no taps, clicks, wheel or keys (Autodarts has key shortcuts)
  const block = (ev) => {
    if (!onFollow()) return;
    ev.preventDefault();
    ev.stopImmediatePropagation();
  };
  for (const type of ['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click', 'dblclick', 'contextmenu',
    'touchstart', 'touchend', 'wheel', 'keydown', 'keyup', 'keypress']) {
    window.addEventListener(type, block, { capture: true, passive: false });
  }

  // --- Back to Club Stats --------------------------------------------------------------------------
  if (!opts.back) return;
  let timer = null;
  let seenLive = false;
  let matchId = opts.mid;

  const goBack = () => {
    try { sessionStorage.removeItem(KEY); } catch { /* ignore */ }
    const url = new URL(opts.back);
    if (matchId) url.searchParams.set('left', matchId);
    location.replace(url.href);
  };
  const backIn = (ms) => {
    clearTimeout(timer);
    timer = setTimeout(goBack, ms);
  };

  // Autodarts' match data, as page_hook.js relays it
  const isOver = (s) => s.finished === true || (Number.isInteger(s.winner) && s.winner >= 0) || s.gameFinished === true;
  const isAborted = (s, topic) => {
    const status = String(s.status || s.event || '').toLowerCase();
    return ABORT_WORDS.includes(status) || ABORT_WORDS.some((w) => topic.endsWith(`.${w}`)) ||
      ['aborted', 'isAborted', 'cancelled', 'canceled'].some((k) => s[k] === true);
  };
  const onMatch = (id, state, topic) => {
    if (!state || typeof state !== 'object') return;
    if (id) matchId = id;
    if (isAborted(state, topic)) backIn(ABORT_MS);
    else if (isOver(state)) backIn(LINGER_MS);
    else if (state.players || state.turns || state.gameScores || state.variant) {
      // A live match (also a rematch started while the final score was up): stay
      seenLive = true;
      clearTimeout(timer);
      timer = null;
    }
  };

  window.addEventListener('message', (ev) => {
    if (ev.source !== window || !ev.data || ev.data.source !== 'autoglow-bridge') return;
    const p = ev.data.payload || {};
    if (p.type === 'ws' && p.message && p.message.channel === 'autodarts.matches') {
      const topic = String(p.message.topic || '');
      onMatch(topic.split('.')[0], p.message.data, topic);
    } else if (p.type === 'http' && p.body) {
      const m = /\/gs\/v\d+\/matches\/([^/?]+)/.exec(String(p.url || ''));
      if (m) onMatch(m[1], p.body, '');
    }
  });

  // No live match turns up (it ended before the page loaded): back to Club Stats
  setTimeout(() => { if (!seenLive && !timer) goBack(); }, NO_MATCH_MS);
})();
