// AutoGlow Club Stats on a TV (/club/live): the club's numbers while no tournament runs. It rotates
// through the scenes set on the Club Stats page (/api/club-screen): leaderboards, player of the month,
// spotlights, records, rivalry, who is on fire, the club in numbers, where the club hits, results,
// milestones and the fun stats. The numbers come from the club PC (/api/club/showcase), pictures and
// nicknames from the Studio players. Parts: club-scenes.js (the HTML), club-board.js (dartboard and
// heat map), club-i18n.js (English / German), tournament-dom.js (changing the page smoothly).
// ?from=tournament: the tournament TV sent it here (Dashboard › idle mode); it goes back when a
// tournament opens. ?follow=<board id> (or ?follow=1 for this PC's board): while a match runs on the
// board, the TV shows its Autodarts follow page in the Bridge's TV mode (chrome_extension/follow_tv.js),
// which comes back here with ?left=<match> when it's over. ?preview=1: the Club Stats page's preview, which also shows unsaved edits.
// ?preview=1&still=<scene>: one scene as a small still picture for that page's running order.

import './tv-compat.js';
import { patch, reset } from './tournament-dom.js';
import { makeTicker } from './tournament-ticker.js';
import { LITE, startLite } from './lite.js';
import { setLang, t, fmt, clock as clockText, today } from './club-i18n.js';
import { paintHeat } from './club-board.js';
import * as S from './club-scenes.js';

const DATA_MS = 30000;
const SETTINGS_MS = 3000;
const ROSTER_MS = 30000;
const BACK_MS = 5000;
const EASE = 'cubic-bezier(.2, .8, .2, 1)';
const $ = id => document.getElementById(id);
startLite('Club Stats');
const sc = $('sc');
const query = new URLSearchParams(location.search);
const preview = query.has('preview');
const still = query.get('still') || '';
const fromTournament = query.get('from') === 'tournament';
const follow = query.get('follow') || '';
const FOLLOW_MS = 1000; // a match on the board shows on the TV within about a second
const BOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THEMES = ['autodarts', 'arena', 'mono', 'gazette', 'blueprint', 'pop', 'worldcup'];
const NAMES = {
  leaders: 'Leaderboard', potm: 'Player of the month', spotlight: 'Spotlight', records: 'Club records', rivalry: 'Rivalry', fire: 'On fire',
  counters: 'The club in numbers', heatmap: 'Where the club hits', results: 'Recent results', milestones: 'Milestones', fun: 'Fun stats'
};
const DEFAULTS = {
  theme: 'arena', accent: '', lang: 'auto', title: '', subtitle: '', logo: '', event_logo: '', clock: true, photos: true, scenes: [],
  leaders_stats: ['average', 't180', 'checkout_pct', 'best_checkout'], leaders_period: 'month', leaders_rows: 8, potm_stat: 'average', potm_period: 'month',
  spotlight_players: [], spotlight_count: 2, spotlight_period: 'season', spotlight_tiles: ['average', 'checkout_pct', 't180', 'best_checkout'], spotlight_form: true, spotlight_heat: true,
  records_list: ['checkout', 'best_leg', 't180', 'average', 'streak'], records_period: 'all', rivalry_mode: 'most', rivalry_period: 'all', fire_items: ['rating', 'streak', 'jump'], fire_period: 'week',
  counters_items: ['darts', 't180', 'games'], counters_period: 'month', heat_period: 'month', results_count: 6, milestones_items: ['games', 'first180', 't180', 'darts', 'tonplus'],
  fun_items: [], fun_count: 3, fun_period: 'month', inactive_weeks: 4, min_games: 3, ticker: true, ticker_speed: 'normal', ticker_items: {}, ticker_text: '', text: 'normal', calm: false, safe: 0
};

const cfg = S.ctx.cfg;
let saved = {};          // the settings from the server
let draft = null;        // unsaved edits from the Club Stats page (preview only)
let studioDraft = null;  // the look being picked right now (preview only)
let savedHold = '';      // what every TV holds ("" = the rotation)
let holdId = -1;
let peekHold = null;     // the preview only: a scene shown for a moment
let lang = '';
let ticker = null;
const calm = () => document.documentElement.classList.contains('calm');

// --- Settings ---------------------------------------------------------------------------------------
let fitted = '';
function fit() {
  const k = 1 - (2 * (cfg.safe || 0)) / 100;
  const [w, h] = cfg.text === 'large' ? [166.4, 93.6] : [192, 108];
  const root = document.documentElement;
  root.style.setProperty('--sw', w);
  root.style.setProperty('--sh', h);
  root.style.fontSize = `${Math.min((innerWidth * k) / w, (innerHeight * k) / h)}px`;
  const key = `${root.style.fontSize}|${w}`;
  if (key !== fitted) {
    fitted = key;
    if (ticker) ticker.relayout();
  }
}

const accentRgb = () => getComputedStyle(document.documentElement).getPropertyValue('--accent-rgb').trim();

function resolveCfg() {
  const before = JSON.stringify(cfg);
  const oldTheme = cfg.theme;
  const src = Object.assign({}, DEFAULTS, saved, draft || {}, studioDraft || {});
  if (THEMES.indexOf(src.theme) < 0) src.theme = 'arena';
  if (THEMES.indexOf(query.get('theme')) >= 0) src.theme = query.get('theme');
  Object.keys(cfg).forEach(k => delete cfg[k]);
  Object.assign(cfg, src);
  const root = document.documentElement;
  root.dataset.theme = cfg.theme;
  root.classList.toggle('calm', !!cfg.calm || LITE);
  root.classList.toggle('no-pics', cfg.photos === false);
  const hex = /^#?([0-9a-f]{6})$/i.exec(cfg.accent || '');
  if (hex) root.style.setProperty('--accent-rgb', [0, 2, 4].map(i => parseInt(hex[1].slice(i, i + 2), 16)).join(', '));
  else root.style.removeProperty('--accent-rgb');
  const l = setLang(cfg.lang);
  const langChanged = l !== lang;
  lang = l;
  $('offline').textContent = t('Reconnecting…');
  fit();
  if (before === JSON.stringify(cfg) && !langChanged) return;
  header();
  if (still) return;
  if (dataQuery() !== lastQuery) loadDataSoon();
  else if (S.ctx.data) refresh(true);
  // Other words or another font: the ticker's line is laid out again at once
  if ((langChanged || oldTheme !== cfg.theme) && ticker) ticker.relayout();
}

async function loadSettings() {
  try {
    const r = await fetch('/api/club-screen', { cache: 'no-store' });
    if (r.ok) {
      const body = await r.json();
      const all = body.data || body;
      const hold = all.hold || {};
      delete all.hold;
      saved = all;
      resolveCfg();
      if (hold.id !== holdId) {
        const first = holdId < 0;
        holdId = hold.id;
        if (savedHold !== (hold.scene || '')) {
          savedHold = hold.scene || '';
          if (!first) restartRound();
        }
      }
    }
  } catch (err) { /* keeps the last settings */ }
  setTimeout(loadSettings, SETTINGS_MS);
}

async function loadRoster() {
  try {
    const r = await fetch('/api/studio', { cache: 'no-store' });
    if (r.ok) {
      const body = await r.json();
      const st = body.data || body;
      S.ctx.roster = new Map((st.players || []).map(p => [p.id, p]));
    }
  } catch (err) { /* the names still show, without pictures */ }
  setTimeout(loadRoster, ROSTER_MS);
}

// --- The numbers ------------------------------------------------------------------------------------
let lastQuery = '';
let dataTimer = null;
function dataQuery() {
  const p = {
    inactive: (cfg.inactive_weeks || 0) * 7, min: cfg.min_games, lp: cfg.leaders_period, pp: cfg.potm_period, ps: cfg.potm_stat, sp: cfg.spotlight_period,
    rp: cfg.records_period, vp: cfg.rivalry_period, vm: cfg.rivalry_mode, fp: cfg.fire_period, cp: cfg.counters_period, hp: cfg.heat_period, np: cfg.fun_period, rn: cfg.results_count
  };
  return Object.keys(p).map(k => `${k}=${encodeURIComponent(p[k] == null ? '' : p[k])}`).join('&');
}
function loadDataSoon() {
  clearTimeout(dataTimer);
  dataTimer = setTimeout(loadData, 300);
}
async function loadData() {
  clearTimeout(dataTimer);
  const q = dataQuery();
  try {
    const r = await fetch(`/api/club/showcase?${q}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(r.status);
    const body = await r.json();
    const d = body.data || body;
    if (d.status && d.status !== 'ok') throw new Error(d.error || d.status);
    const first = !S.ctx.data;
    S.ctx.data = d;
    lastQuery = q;
    $('offline').hidden = true;
    if (first) {
      tellState();
      next();
    } else refresh(q !== lastShownQuery);
    lastShownQuery = q;
  } catch (err) {
    $('offline').hidden = false;
  }
  dataTimer = setTimeout(loadData, DATA_MS);
}
let lastShownQuery = '';

// --- The rotation -----------------------------------------------------------------------------------
let round = [];
let pos = -1;
let cur = null;
let timer = null;
let spotPos = 0;
let funPos = 0;

// The slides one scene shows this round; spotlight and fun stats move on a few each round
function sceneSlides(id, secs) {
  const D = S.ctx.data;
  if (!D) return [];
  if (id === 'leaders') {
    return (cfg.leaders_stats || []).filter(st => ((D.leaders || {})[st] || []).length).map(st => ({ id, key: `leaders:${st}`, secs, html: () => S.leaders(st) }));
  }
  if (id === 'spotlight') {
    let list = D.spotlight || [];
    const pick = cfg.spotlight_players || [];
    if (pick.length) list = pick.map(m => list.find(p => p.member === m)).filter(Boolean);
    if (!list.length) return [];
    const n = Math.min(cfg.spotlight_count || 1, list.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      const member = list[(spotPos + i) % list.length].member;
      const find = () => (S.ctx.data.spotlight || []).find(x => x.member === member);
      out.push({ id, key: `spot:${member}`, secs, html: () => (find() ? S.spotlight(find()) : ''), heat: () => (find() || {}).heat });
    }
    spotPos = (spotPos + n) % list.length;
    return out;
  }
  if (id === 'fun') {
    const keys = (cfg.fun_items || []).filter(k => ((D.fun || {})[k] || {}).leaders && D.fun[k].leaders.length);
    if (!keys.length) return [];
    const n = Math.min(cfg.fun_count || 1, keys.length);
    const out = [];
    for (let i = 0; i < n; i++) {
      const k = keys[(funPos + i) % keys.length];
      out.push({ id, key: `fun:${k}`, secs, html: () => S.fun(k) });
    }
    funPos = (funPos + n) % keys.length;
    return out;
  }
  if (id === 'heatmap') return D.heat && D.heat.n ? [{ id, key: 'heatmap', secs, html: S.heatmap, heat: () => S.ctx.data.heat }] : [];
  const fn = { potm: S.potm, records: S.records, rivalry: S.rivalry, fire: S.fire, counters: S.counters, results: S.results, milestones: S.milestones }[id];
  return fn && fn() ? [{ id, key: id, secs, html: fn }] : [];
}

function buildRound() {
  const hold = peekHold != null ? peekHold : savedHold;
  if (hold) {
    const s = (cfg.scenes || []).find(x => x.id === hold);
    const held = s ? sceneSlides(hold, s.secs) : [];
    if (held.length) return held;
  }
  return (cfg.scenes || []).filter(s => s.on !== false).flatMap(s => sceneSlides(s.id, s.secs));
}

function next() {
  clearTimeout(timer);
  for (let tries = 0; tries < 60; tries++) {
    pos += 1;
    if (pos >= round.length) {
      round = buildRound();
      pos = 0;
    }
    if (!round.length) break;
    const sl = round[pos];
    const html = sl.html();
    if (!html) continue;
    show(sl, html);
    timer = setTimeout(next, sl.secs * 1000);
    return;
  }
  show(null, S.empty());
  timer = setTimeout(next, 10000);
}

// Start over: a held scene, a peek from the preview, or new scenes
function restartRound() {
  round = buildRound();
  pos = -1;
  next();
}

// New numbers or settings: the slide on screen is drawn again in place
function refresh(settingsChanged) {
  tellState();
  if (settingsChanged) {
    const fresh = buildRound();
    const at = cur ? fresh.findIndex(s => s.key === cur.key) : -1;
    if (at < 0) {
      round = fresh;
      pos = -1;
      next();
      return;
    }
    round = fresh;
    pos = at;
  }
  if (!cur) {
    if (round.length || buildRound().length) restartRound();
  } else {
    const html = cur.html();
    if (!html) next();
    else {
      patch(sc, html);
      settle();
    }
  }
  updateTicker();
  dots();
}

// --- Showing a slide ----------------------------------------------------------------------------------
const wipe = $('wipe');
function show(sl, html) {
  const key = sl ? sl.key : 'empty';
  cur = sl;
  dots();
  progress(sl);
  tellNow();
  if (sc.dataset.key === key) {
    patch(sc, html);
    settle();
    return;
  }
  const sceneChange = (sc.dataset.scene || '') !== (sl ? sl.id : 'empty');
  const fill = () => {
    sc.dataset.key = key;
    sc.dataset.scene = sl ? sl.id : 'empty';
    reset(sc);
    patch(sc, html);
    enter();
  };
  if (!sc.dataset.key) return fill();
  if (calm()) {
    const out = sc.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: 'ease-in', fill: 'forwards' });
    out.onfinish = () => {
      fill();
      out.cancel();
      sc.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 800, easing: EASE });
    };
    return;
  }
  if (sceneChange) {
    // A new scene: a band in the accent colour sweeps across with its name, the scene changes behind it
    wipe.querySelector('b').textContent = sl ? t(NAMES[sl.id]) : '';
    wipe.hidden = false;
    const k = 'skewX(-12deg)';
    const w = wipe.animate([
      { transform: `translateX(-135%) ${k}` }, { transform: `translateX(-12%) ${k}`, offset: 0.42 },
      { transform: `translateX(-8%) ${k}`, offset: 0.6 }, { transform: `translateX(135%) ${k}` }
    ], { duration: 1300, easing: 'cubic-bezier(.65, 0, .35, 1)' });
    w.onfinish = () => { wipe.hidden = true; };
    setTimeout(fill, 560);
    return;
  }
  // The next slide of the same scene: the old one leaves to the left, the new one comes from the right
  const out = sc.animate([{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'translateX(-4rem)' }], { duration: 320, easing: 'ease-in', fill: 'forwards' });
  out.onfinish = () => {
    fill();
    out.cancel();
    sc.animate([{ opacity: 0, transform: 'translateX(5rem)' }, { opacity: 1, transform: 'none' }], { duration: 600, easing: EASE });
  };
}

// What comes in moves: numbers count up, bars grow, the podium rises, lines draw themselves
function countUp(el, delay) {
  const to = Number(el.dataset.count);
  const places = Number(el.dataset.places) || 0;
  const plus = el.hasAttribute('data-plus');
  if (!isFinite(to)) return;
  const put = v => { el.textContent = `${plus && v >= 0 ? '+' : ''}${fmt(v, places)}`; };
  put(0);
  const t0 = performance.now() + delay;
  const step = now => {
    const k = Math.max(0, Math.min(1, (now - t0) / 1200));
    put(to * (1 - Math.pow(1 - k, 3)));
    if (k < 1) el._raf = requestAnimationFrame(step);
  };
  el._raf = requestAnimationFrame(step);
}

function enter() {
  settle();
  if (calm()) return;
  sc.querySelectorAll('[data-count]').forEach((el, i) => countUp(el, 350 + Math.min(i, 12) * 70));
  sc.querySelectorAll('[data-grow], [data-grow-r]').forEach((el, i) => {
    el.animate([{ transform: 'scaleX(0)' }, { transform: el.style.transform || 'none' }], { duration: 1100, delay: 450 + Math.min(i, 12) * 80, easing: EASE, fill: 'backwards' });
  });
  sc.querySelectorAll('[data-rise]').forEach((el, i) => {
    el.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 900, delay: 250 + i * 140, easing: EASE, fill: 'backwards' });
  });
  sc.querySelectorAll('[data-draw]').forEach(el => {
    try {
      const len = el.getTotalLength();
      el.style.strokeDasharray = `${len}`;
      el.animate([{ strokeDashoffset: `${len}` }, { strokeDashoffset: '0' }], { duration: 1800, delay: 600, easing: EASE, fill: 'backwards' });
    } catch (err) { /* drawn as it is */ }
  });
}

// After a slide is drawn: the heat map on its canvas, and long names made smaller until they fit (the
// CSS ellipsis is the last resort)
const FIT = '.pm-n, .sp-n, .rv-n, .fn-n, .pd-n, .sh-h, .rs-p b, .lr-n, .rc-who b, .fc-n, .ms-t b, .tl small, .rc-l';
function settle() {
  const c = sc.querySelector('.db-heat');
  if (c && cur && cur.heat) paintHeat(c, cur.heat(), accentRgb());
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
  sc.querySelectorAll(FIT).forEach(el => {
    el.style.fontSize = '';
    const over = el.scrollWidth / (el.clientWidth || 1);
    if (over > 1.01) el.style.fontSize = `${(Math.max(0.55, 0.98 / over) * parseFloat(getComputedStyle(el).fontSize) / rem).toFixed(2)}rem`;
  });
}

// The scenes of this round as dots, the one on screen long; a line runs for as long as it stays
function dots() {
  const ids = [];
  round.forEach(s => { if (ids.indexOf(s.id) < 0) ids.push(s.id); });
  patch($('dots'), ids.length > 1 ? ids.map(id => `<i class="${cur && cur.id === id ? 'on' : ''}" data-k="d-${id}"></i>`).join('') : '');
}
function progress(sl) {
  const bar = $('bar');
  bar.style.animation = 'none';
  void bar.offsetWidth;
  bar.style.animation = sl ? `ftbar ${sl.secs}s linear forwards` : 'none';
}

// --- Header, ticker -------------------------------------------------------------------------------------
function header() {
  const logo = cfg.logo === 'event' ? (cfg.event_logo ? `/api/dashboard/logo/${encodeURIComponent(cfg.event_logo)}` : '')
    : cfg.logo ? `/api/club-screen/logo/${encodeURIComponent(cfg.logo)}` : '';
  const players = S.ctx.data ? (S.ctx.data.players || []).length : 0;
  patch($('hd'), `<div class="hd-logo">${logo ? `<img src="${S.esc(logo)}" alt="">` : S.icon('target')}</div>
    <div class="hd-t"><h2>${S.esc(cfg.title || t('Club Stats'))}</h2><div class="hd-s">${S.esc(cfg.subtitle || today())}</div></div>
    ${players ? `<div class="hd-p">${S.icon('users')}<b>${players}</b></div>` : ''}${cfg.clock ? `<div class="hd-c">${S.esc(clockText())}</div>` : ''}`);
}

function updateTicker() {
  const items = cfg.ticker ? S.tickerItems() : [];
  ticker.update(items, cfg);
  $('stage').classList.toggle('with-tk', items.length > 0);
}

// --- The Club Stats page around the preview ----------------------------------------------------------------
const tell = m => { if (preview && !still && parent !== window) parent.postMessage(m, location.origin); };
// The scene on screen, how far through its slides, and what every TV holds
function tellNow() {
  const own = cur ? round.filter(s => s.id === cur.id) : [];
  const i = own.indexOf(cur);
  tell({ type: 'club-now', scene: cur ? cur.id : '', from: i / own.length, to: (i + 1) / own.length, secs: cur ? cur.secs : 0, hold: savedHold });
}
// The settings and numbers its small pictures are drawn from, and how many slides each scene has now
function tellState() {
  if (!preview || still) return;
  const at = [spotPos, funPos];
  const slides = {};
  cfg.scenes.forEach(s => { slides[s.id] = sceneSlides(s.id, s.secs).length; });
  [spotPos, funPos] = at;
  tell({ type: 'club-state', cfg: Object.assign({}, cfg), data: S.ctx.data, roster: S.ctx.roster, slides });
}
// One of those pictures: drawn again whenever the page passes on new settings or numbers
function startStill() {
  document.documentElement.classList.add('still');
  addEventListener('message', e => {
    const m = e.data || {};
    if (e.origin !== location.origin || m.type !== 'club-state') return;
    saved = Object.assign({}, m.cfg, { clock: false });
    S.ctx.data = m.data;
    S.ctx.roster = m.roster;
    resolveCfg();
    header();
    spotPos = funPos = 0;
    cur = sceneSlides(still, 1)[0] || null;
    patch(sc, cur ? cur.html() : S.empty());
    settle();
  });
}

// --- Back to the tournament ---------------------------------------------------------------------------
async function checkTournament() {
  try {
    const r = await fetch('/api/tournament/local', { cache: 'no-store' });
    const body = await r.json();
    const T = (body.data || body).tournament;
    if (T && !T.casual && T.status !== 'finished') {
      // Back to the tournament TV with its own address options (?layout=, ?theme=)
      const back = query.get('back') || '';
      location.replace(`/tournament/live${/^\?[\w=&%.:-]*$/.test(back) ? back : ''}`);
      return;
    }
  } catch (err) { /* try again */ }
  setTimeout(checkTournament, BACK_MS);
}

// --- Follow the board ----------------------------------------------------------------------------------
// While this PC's board plays a match, the TV shows it on Autodarts' follow page. left: the match the
// follow page came back from, which AutoGlow may still report for a moment
async function checkBoard() {
  try {
    const r = await fetch('/api/autodarts/status', { cache: 'no-store' });
    const body = await r.json();
    const st = body.data || body;
    const mid = st.match && st.match.in_game ? String(st.match.active_match_id || '') : '';
    // The board asked for, else the one the match started on, else this PC's board
    const board = [follow, st.match && st.match.board_id, st.connection && st.connection.board_id].map(b => String(b || '')).find(b => BOARD_ID.test(b)) || '';
    if (mid && mid !== query.get('left') && BOARD_ID.test(board)) {
      const back = new URL(location.href);
      back.searchParams.delete('left');
      const to = new URL(`https://play.autodarts.com/boards/${board}/follow`);
      to.searchParams.set('agtv', '1');
      to.searchParams.set('agmid', mid);
      to.searchParams.set('agback', back.href);
      location.replace(to.href);
      return;
    }
  } catch (err) { /* try again */ }
  setTimeout(checkBoard, FOLLOW_MS);
}

// --- Start ----------------------------------------------------------------------------------------------
ticker = makeTicker($('tk'));
addEventListener('resize', fit);
resolveCfg();
if (preview) $('hint').hidden = true;
document.addEventListener('dblclick', () => {
  if (document.fullscreenElement) document.exitFullscreen();
  else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {});
});
setTimeout(() => $('hint').classList.add('gone'), 4000);
if (!still) setInterval(header, 10000);
if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => ticker.relayout());

if (preview && !still && 'BroadcastChannel' in window) {
  // The Club Stats page: unsaved edits, a scene shown for a moment, what every TV holds; a click on
  // the preview opens the scene on screen in the editor
  const ch = new BroadcastChannel('autoglow-clubstats-draft');
  ch.onmessage = e => {
    const m = e.data || {};
    if (m.type === 'draft') draft = m.settings;
    else if (m.type === 'clear') draft = null;
    else if (m.type === 'hold') {
      savedHold = m.scene || '';
      restartRound();
      return;
    } else if (m.type === 'peek') {
      peekHold = m.scene == null ? null : m.scene;
      restartRound();
      return;
    } else return;
    resolveCfg();
  };
  document.addEventListener('click', () => { if (cur) ch.postMessage({ type: 'edit', scene: cur.id }); });
  // The look picked on any page of this browser while it is the same everywhere
  new BroadcastChannel('autoglow-studio-draft').onmessage = e => {
    const m = e.data || {};
    if (m.type === 'draft') studioDraft = m.settings.look_sync === false ? null : { theme: m.settings.theme, accent: m.settings.accent };
    else if (m.type === 'clear') studioDraft = null;
    else return;
    resolveCfg();
  };
}

if (still) startStill();
else Promise.all([loadSettings(), loadRoster()]).then(() => {
  header();
  loadData();
});
if (fromTournament && !preview) checkTournament();
if (follow && !preview) checkBoard();
