// AutoGlow 2 - Club Stats page: what the TVs show while nothing else is going on (/club/live): the club
// players' numbers as scenes in a rotation. Pictures instead of notes: a click on a scene shows it in the
// preview with its options below; a click on the preview opens the scene that is on screen. Changes save
// by themselves (/api/club-screen) and every TV follows within a few seconds. "On all TVs now" holds one
// scene on every TV. The event preset at the top keeps all of it together with the Studio, Dashboard and
// Overlay (web/js/features/event-presets.js).

import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { toast } from '../core/toast.js';
import { icon, avatar, loadSettings as loadStudio } from './studio-core.js';
import { lookPicker, popover, section, segmented } from './studio-parts.js';
import { presetBar } from './event-presets.js';

const $ = id => document.getElementById(id);
const SAVE_DELAY_MS = 700;
const STATUS_MS = 15000;
const SAFE_FRAME_MS = 1500;
const SCENE_PEEK_MS = 8000;  // a scene clicked here shows in the preview this long
const draftChannel = 'BroadcastChannel' in window ? new BroadcastChannel('autoglow-clubstats-draft') : null;

// id: [name, icon, what it shows]
const SCENE_INFO = {
  leaders: ['Leaderboard', 'bars', 'The best of the month, one number per slide'],
  potm: ['Player of the month', 'trophy', 'The best player of the month, big'],
  spotlight: ['Spotlight', 'user', 'One player and their numbers, taking turns'],
  records: ['Club records', 'flag', 'The best ever: highest checkout, fewest darts …'],
  rivalry: ['Rivalry', 'swords', 'The two players who meet the most'],
  fire: ['On fire', 'flame', 'Rising rating, win streaks, a jump in average'],
  counters: ['In numbers', 'gauge', 'Darts, 180s and games of the whole club'],
  heatmap: ['Heat map', 'target', 'Where the club hits the board'],
  results: ['Results', 'list', 'The latest games'],
  milestones: ['Milestones', 'check', 'Reached and coming up'],
  fun: ['Fun stats', 'zap', 'Bed & breakfast, Shanghai, Madhouse …']
};
const STATS = {
  average: 'Average', first9: 'First 9', checkout_pct: 'Checkout rate', win_pct: 'Win rate', t180: '180s', t140: '140+', t100: '100+',
  best_checkout: 'Highest checkout', best_leg: 'Best leg', rating: 'Club rating', treble_pct: 'Treble rate', double_pct: 'Double rate',
  games: 'Games', wins: 'Wins', rating_gain: 'Rating gain', bnb: 'Bed & breakfast', busts: 'Busts', bullseye: 'Bullseyes',
  offboard: 'Off the board', shanghai: 'Shanghais'
};
const LEADER_STATS = ['average', 'first9', 'checkout_pct', 'win_pct', 't180', 't140', 't100', 'best_checkout', 'best_leg', 'rating', 'treble_pct', 'double_pct', 'games'];
const POTM_STATS = ['average', 'rating_gain', 'wins', 'win_pct', 't180', 'games'];
const TILE_STATS = [...LEADER_STATS, 'bnb', 'busts', 'bullseye', 'offboard', 'shanghai'];
const RECORDS = { checkout: 'Highest checkout', best_leg: 'Fewest darts · 501', t180: 'Most 180s in a match', average: 'Best match average', first9: 'Best first 9 in a match', streak: 'Longest win streak' };
const FIRE = { rating: 'Rating climber', streak: 'Win streak', jump: 'Average up' };
const COUNTERS = { darts: 'Darts thrown', games: 'Games played', t180: '180s', tons: 'Ton+ visits', checkouts: 'Checkouts', legs: 'Legs played' };
const MILESTONES = { games: 'Games played', first180: 'First 180', t180: '180s', darts: 'Darts thrown', tonplus: 'First ton-plus checkout' };
const FUN = {
  bnb: 'Bed & breakfast', shanghai: 'Shanghai', bed: 'Three in a bed', offboard: 'Off the board', busts: 'Bust king', madhouse: 'Madhouse',
  double_trouble: 'Double trouble', marathon: 'Marathon leg', neighbours: 'Wrong neighbour', bullseye: 'Bullseye club', bagnuts: 'Bag of nuts', nightowl: 'Night owl'
};
const FUN_NOTES = {
  bnb: 'A visit of exactly 26 – the classic 20, 1, 5', shanghai: 'Single, double and treble of one number in one visit',
  bed: 'All three darts in the same double or treble', offboard: 'Darts that missed the board', busts: 'Busted visits',
  madhouse: 'Legs finished on double 1', double_trouble: 'Most darts at a double in one leg', marathon: 'Most darts needed to win a leg',
  neighbours: 'Single 1s and 5s – right next to the 20', bullseye: 'Bullseyes hit', bagnuts: 'A visit of exactly 45', nightowl: 'The latest game of the night'
};
const PERIOD = { week: 'Week', month: 'Month', season: 'Season', all: 'All time', last_month: 'Last month' };
const TICKER_ITEMS = [
  ['records', 'Records', 'flag', 'A club record set this week'],
  ['leaders', 'Leaders', 'bars', 'The top three of the first leaderboard'],
  ['results', 'Results', 'list', 'The last four games'],
  ['milestones', 'Milestones', 'check', 'Milestones just reached'],
  ['fun', 'Fun stats', 'zap', 'Who leads the fun stats']
];
const SPEEDS = [{ value: 'slow', label: '›', title: 'Slow' }, { value: 'normal', label: '››', title: 'Normal' }, { value: 'fast', label: '›››', title: 'Fast' }];
const HOLDS = [
  { value: '', icon: 'refresh', title: 'Rotation: the TVs run by themselves' },
  ...Object.entries(SCENE_INFO).map(([id, [name, ico]]) => ({ value: id, icon: ico, title: `Hold ${name} on every TV` }))
];
const INACTIVE = [0, 1, 2, 3, 4, 6, 8, 12];

let S = null;               // the settings, as the server has them plus edits on their way
let pending = {};
let saveTimer = null;
let page = null;
let statusTimer = null;
let tab = 'scenes';
let sel = 'leaders';        // the scene whose options show under the rotation
let members = [];           // the club players (/api/club/members)
let shown = null;           // who the TVs show and how many are hidden (/api/club/showcase)

// --- Saving -------------------------------------------------------------------------------------
const saveListeners = new Set();
const emit = state => saveListeners.forEach(fn => fn(state));

function draft() {
  draftChannel?.postMessage({ type: 'draft', settings: S });
}

function change(values) {
  Object.assign(S, values);
  Object.assign(pending, values);
  draft();
  emit('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, SAVE_DELAY_MS);
  page?.refresh();
}

async function flush() {
  clearTimeout(saveTimer);
  if (!Object.keys(pending).length) return;
  const body = pending;
  pending = {};
  emit('saving');
  try {
    const fresh = await api('/api/club-screen', { body });
    Object.assign(S, fresh, pending);
    emit(Object.keys(pending).length ? 'dirty' : 'saved');
    if ('inactive_weeks' in body || 'min_games' in body) page?.dots.refresh();
  } catch (err) {
    pending = { ...body, ...pending };
    emit('error');
    toast.error(err.message);
  }
}

addEventListener('pagehide', () => {
  if (Object.keys(pending).length) navigator.sendBeacon?.('/api/club-screen', new Blob([JSON.stringify(pending)], { type: 'application/json' }));
});

function saveMark() {
  const text = { dirty: 'Editing', saving: 'Saving', saved: 'Saved', error: 'Not saved' };
  const el = h('span', { class: 'stu-save', 'data-state': 'saved', 'aria-live': 'polite', title: 'Changes save by themselves' },
    h('span', { class: 'stu-save-icon', 'aria-hidden': 'true' }), h('span', {}, text.saved));
  saveListeners.add(state => {
    el.dataset.state = state;
    el.lastChild.textContent = text[state];
    el.classList.remove('is-pop');
    if (state === 'saved') { void el.offsetWidth; el.classList.add('is-pop'); }
  });
  return el;
}

// --- A scene shown in the preview only, for a moment (null: back to what the TVs hold) ----------------
let peekTimer = null;
function peekScene(scene) {
  clearTimeout(peekTimer);
  draftChannel?.postMessage({ type: 'peek', scene });
  if (scene !== null) peekTimer = setTimeout(() => peekScene(null), SCENE_PEEK_MS);
}
// A change to the scene being edited: kept, and that scene shown in the preview
const edit = values => { change(values); peekScene(sel); };

// --- Small parts -----------------------------------------------------------------------------------
function tile(label, key, ico, note) {
  const on = S[key] !== false;
  const b = h('button', { type: 'button', class: `stu-tile${on ? ' is-on' : ''}`, 'aria-pressed': String(on), title: note || label, 'data-fk': `tile-${key}` },
    icon(ico, 22), h('span', {}, label));
  b.addEventListener('click', () => change({ [key]: !on }));
  return b;
}

// Pick some of a list. ordered: the picked ones carry their place (the order they show in); max: the
// oldest pick makes room for a new one
function picks(key, labels, { ordered = false, max = 99, notes = {} } = {}) {
  const cur = S[key] || [];
  return h('div', { class: 'stu-row cls-chips' }, ...Object.entries(labels).map(([k, label]) => {
    const at = cur.indexOf(k);
    const b = h('button', { type: 'button', class: `stu-btn stu-chip dsh-tchip${at >= 0 ? ' is-on' : ''}`, 'aria-pressed': String(at >= 0), title: notes[k] || '', 'data-fk': `${key}-${k}` },
      ordered && at >= 0 ? h('small', { class: 'cls-nr' }, String(at + 1)) : null, label);
    b.addEventListener('click', () => {
      let next = at >= 0 ? cur.filter(x => x !== k) : [...cur, k];
      if (next.length > max) next = next.slice(next.length - max);
      edit({ [key]: next });
    });
    return b;
  }));
}
const only = (list, labels) => Object.fromEntries(list.map(k => [k, labels[k]]));
const periods = (key, list) => segmented(list.map(v => ({ value: v, label: PERIOD[v] })), S[key], v => edit({ [key]: v }), 'Period');
const counts = (key, list, label) => segmented(list.map(v => ({ value: String(v), label: String(v) })), String(S[key]), v => edit({ [key]: Number(v) }), label);
const sw = (label, key) => {
  const box = h('input', { type: 'checkbox', class: 'stu-switch', checked: S[key] !== false, 'data-fk': `sw-${key}` });
  box.addEventListener('change', () => edit({ [key]: box.checked }));
  return h('label', { class: 'stu-switch-row' }, box, label);
};

// --- Who is on the TVs, as dots -------------------------------------------------------------------
function statusChips() {
  const root = h('div', { class: 'stu-dots dsh-dots', 'aria-live': 'polite' });
  root.refresh = async () => {
    let chips;
    try {
      shown = await api(`/api/club/showcase?inactive=${(S.inactive_weeks || 0) * 7}&min=${S.min_games}`);
      const n = (shown.players || []).length;
      chips = [[n === 1 ? '1 player on the TVs' : `${n} players on the TVs`, n > 0]];
      if (shown.hidden) chips.push([`${shown.hidden} hidden`, false, `No game for ${S.inactive_weeks} weeks; back as soon as they play again`]);
      chips.push([`${shown.games || 0} games`, (shown.games || 0) > 0]);
    } catch (err) {
      shown = null;
      chips = [['AutoGlow not reachable', false]];
    }
    const key = JSON.stringify(chips);
    if (root.dataset.key === key) return;
    root.dataset.key = key;
    root.replaceChildren(...chips.map(([label, ok, note]) => h('span', { class: 'stu-dot', 'data-state': ok ? 'ok' : 'wait', title: note || '' }, h('i'), label)));
    // Who is hidden shows on the Players tab and in the spotlight's choice
    if (tab === 'players' || (tab === 'scenes' && sel === 'spotlight')) page?.refresh();
  };
  return root;
}

function tvButton() {
  const btn = h('button', { type: 'button', class: 'stu-btn', 'data-pop': '', title: 'The address to open on the TVs' }, icon('tv', 16), 'TV');
  btn.addEventListener('click', () => {
    const url = S.tv_url || `${location.origin}/club/live`;
    const copy = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Copy', 'aria-label': 'Copy the address' }, icon('copy', 16));
    copy.addEventListener('click', () => navigator.clipboard?.writeText(url).then(() => toast.success('Address copied.'), () => toast.info(url)));
    // Follow the board: the live match while this PC's board plays, Club Stats in between (club.js, ?follow=1)
    const furl = `${url}?follow=1`;
    const fcopy = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Copy', 'aria-label': 'Copy the address' }, icon('copy', 16));
    fcopy.addEventListener('click', () => navigator.clipboard?.writeText(furl).then(() => toast.success('Address copied.'), () => toast.info(furl)));
    popover(btn, h('div', { class: 'stu-tv' },
      h('span', { class: 'stu-h' }, 'Open this on every TV'),
      h('div', { class: 'stu-tv-url' }, h('code', {}, url), copy),
      h('div', { class: 'stu-row' }, h('a', { class: 'stu-btn', href: '/club/live', target: '_blank', rel: 'noopener', title: '1080p and 4K; double-click for fullscreen' }, icon('external', 14), 'Open here')),
      h('span', { class: 'stu-h' }, 'Follow the board'),
      h('span', {}, "During a match on this PC's board the TV shows the live score, in between Club Stats. The TV's Chrome needs the AutoGlow Bridge."),
      h('div', { class: 'stu-tv-url' }, h('code', {}, furl), fcopy)));
  });
  return btn;
}

// --- Scenes ---------------------------------------------------------------------------------------
// The rotation as blocks: a click shows the scene in the preview and its options below, the switch
// takes it in or out, and earlier, later, shorter, longer sit on the block while the pointer is on it
function sceneGrid() {
  const grid = h('div', { class: 'cls-scenes', role: 'list', 'aria-label': 'Scenes in the rotation' });
  S.scenes.forEach((sc, i) => {
    const [name, ico, note] = SCENE_INFO[sc.id] || [sc.id, 'star', ''];
    const on = sc.on !== false;
    const set = p => change({ scenes: S.scenes.map((x, j) => (j === i ? { ...x, ...p } : x)) });
    const move = d => {
      const list = S.scenes.slice();
      [list[i], list[i + d]] = [list[i + d], list[i]];
      change({ scenes: list });
    };
    const main = h('button', { type: 'button', class: 'cls-block-main', 'aria-pressed': String(sel === sc.id), title: note, 'data-fk': `sc-${sc.id}` },
      icon(ico, 22), h('b', {}, name), h('span', { class: 'dsh-block-secs' }, on ? `${sc.secs}s` : 'off'));
    main.addEventListener('click', () => { sel = sc.id; peekScene(sc.id); page.refresh(); });
    const box = h('input', { type: 'checkbox', class: 'stu-switch cls-sw', checked: on, title: on ? 'In the rotation' : 'Skipped', 'aria-label': `${name} in the rotation`, 'data-fk': `on-${sc.id}` });
    box.addEventListener('change', () => { if (box.checked) sel = sc.id; set({ on: box.checked }); if (box.checked) peekScene(sc.id); });
    const btn = (ic, label, fn, disabled) => {
      const b = h('button', { type: 'button', class: 'dsh-block-btn', title: label, 'aria-label': `${name}: ${label}`, disabled, 'data-fk': `sc-${sc.id}-${ic}` }, icon(ic, 14));
      b.addEventListener('click', fn);
      return b;
    };
    const tools = h('span', { class: 'dsh-block-tools' },
      btn('left', 'Earlier', () => move(-1), i === 0),
      on ? btn('minus', 'Shorter', () => set({ secs: Math.max(4, sc.secs - 2) }), sc.secs <= 4) : null,
      on ? btn('plus', 'Longer', () => set({ secs: Math.min(60, sc.secs + 2) }), sc.secs >= 60) : null,
      btn('right', 'Later', () => move(1), i === S.scenes.length - 1));
    grid.append(h('div', { class: `cls-block${on ? '' : ' is-off'}${sel === sc.id ? ' is-sel' : ''}`, role: 'listitem' }, main, box, tools));
  });
  const total = S.scenes.filter(x => x.on !== false).reduce((a, x) => a + x.secs, 0);
  return h('div', { class: 'dsh-rotation' }, grid,
    h('small', { class: 'dsh-strip-total', title: 'One round of the rotation. Leaderboards, spotlights and fun stats show one slide each; a scene without numbers is skipped.' }, icon('refresh', 12), `${total} s`));
}

// The club players as pictures; picked ones take turns in the spotlight (none picked: everyone)
function spotlightPeople() {
  const visible = new Set((shown?.players || []).map(p => p.member));
  const pick = S.spotlight_players || [];
  const list = members.filter(m => visible.has(m.id) || pick.includes(m.id));
  if (!list.length) return h('p', { class: 'cls-note' }, 'No club player has played yet.');
  return h('div', { class: 'cls-people' }, ...list.map(m => {
    const on = pick.includes(m.id);
    const b = h('button', { type: 'button', class: `cls-person${on ? ' is-on' : ''}${visible.has(m.id) ? '' : ' is-hidden'}`, 'aria-pressed': String(on), title: visible.has(m.id) ? m.name : `${m.name} – hidden until they play again`, 'data-fk': `sp-${m.id}` },
      avatar(m), h('span', {}, m.name));
    b.addEventListener('click', () => edit({ spotlight_players: on ? pick.filter(x => x !== m.id) : [...pick, m.id] }));
    return b;
  }), pick.length ? null : h('small', { class: 'cls-note cls-all' }, icon('users', 14), 'Everyone takes turns'));
}

const OPTIONS = {
  leaders: () => [
    section('Leaderboards', picks('leaders_stats', only(LEADER_STATS, STATS), { ordered: true })),
    section('Period', periods('leaders_period', ['week', 'month', 'season', 'all'])),
    section('Rows', counts('leaders_rows', [3, 5, 8, 10], 'Rows'))
  ],
  potm: () => [
    section('Best by', segmented(POTM_STATS.map(v => ({ value: v, label: STATS[v] })), S.potm_stat, v => edit({ potm_stat: v }), 'Best by')),
    section('Month', periods('potm_period', ['month', 'last_month']))
  ],
  spotlight: () => [
    section('Players', spotlightPeople()),
    section('Per round', counts('spotlight_count', [1, 2, 3, 4, 6], 'Players per round')),
    section('Numbers', picks('spotlight_tiles', only(TILE_STATS, STATS), { ordered: true, max: 4 })),
    section('Period', periods('spotlight_period', ['month', 'season', 'all'])),
    h('div', { class: 'stu-row' }, sw('Form line', 'spotlight_form'), sw('Where they hit', 'spotlight_heat'))
  ],
  records: () => [
    section('Records', picks('records_list', RECORDS, { ordered: true })),
    section('Since', periods('records_period', ['season', 'all']))
  ],
  rivalry: () => [
    section('Pair', segmented([{ value: 'most', label: 'Most games', icon: 'swords' }, { value: 'closest', label: 'Closest', icon: 'gauge' }], S.rivalry_mode, v => edit({ rivalry_mode: v }), 'Pair')),
    section('Period', periods('rivalry_period', ['month', 'season', 'all']))
  ],
  fire: () => [
    section('Cards', picks('fire_items', FIRE, { ordered: true })),
    section('Period', periods('fire_period', ['week', 'month']))
  ],
  counters: () => [
    section('Numbers', picks('counters_items', COUNTERS, { ordered: true, max: 6 })),
    section('Period', periods('counters_period', ['week', 'month', 'season', 'all']))
  ],
  heatmap: () => [section('Period', periods('heat_period', ['week', 'month', 'season', 'all']))],
  results: () => [section('Games', counts('results_count', [2, 4, 6, 8], 'Games'))],
  milestones: () => [section('Milestones', picks('milestones_items', MILESTONES))],
  fun: () => [
    section('Fun stats', picks('fun_items', FUN, { notes: FUN_NOTES })),
    section('Per round', counts('fun_count', [1, 2, 3, 4, 6], 'Fun stats per round')),
    section('Period', periods('fun_period', ['week', 'month', 'season', 'all']))
  ]
};

function scenesTab() {
  const [name, ico] = SCENE_INFO[sel] || ['', 'star'];
  return [
    sceneGrid(),
    h('div', { class: 'cls-opts', 'data-scene': sel },
      h('div', { class: 'cls-opts-h' }, icon(ico, 18), h('b', {}, name)),
      ...(OPTIONS[sel] ? OPTIONS[sel]() : []))
  ];
}

// --- Players: who shows, as pictures --------------------------------------------------------------
function playersTab() {
  const visible = new Set((shown?.players || []).map(p => p.member));
  const ago = at => {
    if (!at) return 'never played';
    const days = Math.floor((Date.now() / 1000 - at) / 86400);
    return days < 1 ? 'played today' : days === 1 ? 'played yesterday' : days < 14 ? `${days} days ago` : `${Math.floor(days / 7)} weeks ago`;
  };
  const people = members.length
    ? h('div', { class: 'cls-people is-list' }, ...members.map(m => h('div', { class: `cls-person${visible.has(m.id) ? ' is-on' : ' is-hidden'}`, title: visible.has(m.id) ? 'On the TVs' : 'Hidden until they play again' },
      avatar(m), h('span', {}, m.name), h('small', {}, ago(m.summary?.last_at)))))
    : h('p', { class: 'cls-note' }, 'No club players yet.');
  return [
    section('Hide after', segmented(INACTIVE.map(w => ({ value: String(w), label: w ? `${w} wk` : 'Never', title: w ? `Hidden after ${w} weeks without a game` : 'Nobody is hidden' })), String(S.inactive_weeks), v => change({ inactive_weeks: Number(v) }), 'Hide players after weeks without a game')),
    section('Ranked from', segmented([1, 2, 3, 5, 10].map(n => ({ value: String(n), label: n === 1 ? '1 game' : `${n} games`, title: 'Averages and rates count from this many games in the period' })), String(S.min_games), v => change({ min_games: Number(v) }), 'Games needed for averages')),
    section('Players', people),
    h('div', { class: 'stu-tiles' }, tile('Photos', 'photos', 'image', 'Player photos from the club players; initials when a player has none'))
  ];
}

// --- Look --------------------------------------------------------------------------------------------
function lookTab() {
  const size = v => {
    const on = (S.text || 'normal') === v;
    const b = h('button', { type: 'button', class: `stu-tile dsh-aa${on ? ' is-on' : ''}`, 'aria-pressed': String(on), title: v === 'large' ? 'Everything bigger, for TVs far away' : 'Normal text', 'data-fk': `text-${v}` },
      h('b', { class: v === 'large' ? 'is-large' : '' }, 'Aa'), h('span', {}, v === 'large' ? 'Large' : 'Normal'));
    b.addEventListener('click', () => change({ text: v }));
    return b;
  };
  const safe = h('input', { type: 'range', min: 0, max: 5, step: 1, value: S.safe, class: 'dsh-range', 'aria-label': 'Safe-area margin' });
  const safeVal = h('span', { class: 'dsh-val' }, `${S.safe} %`);
  safe.addEventListener('input', () => { safeVal.textContent = `${safe.value} %`; page.safeFrame(Number(safe.value)); });
  safe.addEventListener('change', () => change({ safe: Number(safe.value) }));
  safe.addEventListener('pointerdown', () => page.safeFrame(Number(safe.value)));
  const langs = [{ value: 'auto', label: 'Auto', title: 'The language of the TV\'s browser' }, { value: 'en', label: 'English' }, { value: 'de', label: 'Deutsch' }];
  return [
    lookPicker({ page: 'club', onPick: v => { Object.assign(S, v.club); draft(); } }),
    section('Language', segmented(langs, S.lang || 'auto', v => change({ lang: v }), 'Language on the TVs')),
    section('Screen', h('div', { class: 'stu-tiles' }, size('normal'), size('large'),
      tile('Calm', 'calm', 'waves', 'Nothing blinks, drifts or turns; scenes fade instead of sliding')),
    h('label', { class: 'dsh-safe', title: 'A margin for TVs that cut off the edges' }, icon('frame', 18), safe, safeVal))
  ];
}

// --- Ticker ----------------------------------------------------------------------------------------
function tickerTab() {
  const off = S.ticker === false;
  const chips = TICKER_ITEMS.map(([key, name, ico, note]) => {
    const on = S.ticker_items?.[key] !== false;
    const b = h('button', { type: 'button', class: `stu-btn stu-chip dsh-tchip${on ? ' is-on' : ''}`, 'aria-pressed': String(on), title: note, 'data-fk': `tk-${key}` }, icon(ico, 14), name);
    b.addEventListener('click', () => change({ ticker_items: { ...S.ticker_items, [key]: !on } }));
    return b;
  });
  const text = h('textarea', { class: 'stu-input dsh-text', rows: 3, maxlength: 300, placeholder: 'One per line\nLeague night every Friday', 'aria-label': 'Own messages, one per line' }, S.ticker_text || '');
  text.addEventListener('input', () => change({ ticker_text: text.value }));
  return [
    h('div', { class: 'stu-tiles' }, tile('Ticker', 'ticker', 'ticker', 'Highlights running along the bottom of every TV')),
    h('div', { class: `dsh-group${off ? ' is-off' : ''}` },
      section('Speed', segmented(SPEEDS, S.ticker_speed || 'normal', v => change({ ticker_speed: v }), 'Ticker speed')),
      section('Highlights', h('div', { class: 'stu-row' }, ...chips)),
      section('Own messages', text))
  ];
}

// --- Header: title, logo, clock -------------------------------------------------------------------
function headerTab() {
  const field = (label, key, placeholder, max) => {
    const input = h('input', { type: 'text', class: 'stu-input', value: S[key] || '', placeholder, maxlength: max, 'aria-label': label, 'data-fk': `hd-${key}` });
    input.addEventListener('input', () => change({ [key]: input.value }));
    return h('label', { class: 'dsh-field' }, h('span', {}, label), input);
  };
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
  const upload = async f => {
    if (!f) return;
    await flush();
    const form = new FormData();
    form.append('logo', f, f.name);
    try {
      Object.assign(S, await api('/api/club-screen/logo', { body: form, timeout: 30000 }));
      draft();
      page.refresh();
      page.bar.refresh();
    } catch (err) {
      toast.error(err.message);
    }
  };
  file.addEventListener('change', () => upload(file.files[0]));
  const own = S.logo && S.logo !== 'event' ? S.logo : '';
  // The logo as three pictures: the AutoGlow mark, the Dashboard's event logo, an own one
  const choice = (key, on, body, label, title, onClick) => {
    const b = h('button', { type: 'button', class: `cls-logo${on ? ' is-on' : ''}`, 'aria-pressed': String(on), title, 'data-fk': `logo-${key}` }, body, h('span', {}, label));
    b.addEventListener('click', onClick);
    return b;
  };
  const ownTile = choice('own', !!own, own ? h('img', { src: `/api/club-screen/logo/${encodeURIComponent(own)}`, alt: '' }) : h('span', { class: 'cls-logo-add' }, icon('plus', 22)),
    own ? 'Change' : 'Own logo', 'PNG, JPEG or WebP; a see-through PNG looks best. Drop it here or click.', () => file.click());
  ownTile.addEventListener('dragover', e => { e.preventDefault(); ownTile.classList.add('is-over'); });
  ownTile.addEventListener('dragleave', () => ownTile.classList.remove('is-over'));
  ownTile.addEventListener('drop', e => { e.preventDefault(); ownTile.classList.remove('is-over'); upload(e.dataTransfer.files[0]); });
  const logos = h('div', { class: 'cls-logos' },
    choice('none', !S.logo, h('span', { class: 'cls-logo-mark' }, icon('target', 26)), 'AutoGlow', 'The AutoGlow mark', () => change({ logo: '' })),
    S.event_logo ? choice('event', S.logo === 'event', h('img', { src: `/api/dashboard/logo/${encodeURIComponent(S.event_logo)}`, alt: '' }), 'Event logo', 'The logo from the Dashboard', () => change({ logo: 'event' })) : null,
    ownTile, file);
  return [
    field('Title', 'title', 'Club Stats', 60),
    field('Subtitle', 'subtitle', 'Today\'s date', 80),
    section('Logo', logos),
    h('div', { class: 'stu-tiles' }, tile('Clock', 'clock', 'clock'))
  ];
}

// id, label, builder, icon, hover note
const TABS = [
  ['scenes', 'Scenes', scenesTab, 'layout', 'The scenes the TVs rotate and what each shows'],
  ['players', 'Players', playersTab, 'users', 'Who shows: inactive players are hidden'],
  ['look', 'Look', lookTab, 'palette', 'Colours, language and text size of the TVs'],
  ['ticker', 'Ticker', tickerTab, 'ticker', 'Highlights along the bottom'],
  ['header', 'Header', headerTab, 'edit', 'Title, logo and clock']
];

// --- The page ------------------------------------------------------------------------------------
function build(host) {
  const panel = h('div', { class: 'stu-panel dsh-panel cls-panel' });
  const frame = h('iframe', { src: 'about:blank', title: 'Club Stats preview', tabindex: '-1' });
  const dots = statusChips();
  const bar = presetBar({
    beforeSwitch: flush,
    afterSwitch: async () => { draftChannel?.postMessage({ type: 'clear' }); await renderClubStats(); },
    suggestName: () => S.title || ''
  });
  const tabs = h('div', { class: 'stu-group dsh-rail', role: 'tablist', 'aria-label': 'Club Stats' }, h('span', { class: 'stu-pill' }),
    ...TABS.map(([id, label, , ico, note]) => {
      const b = h('button', { type: 'button', role: 'tab', class: 'stu-stage', 'data-id': id, title: note }, icon(ico, 22), h('span', {}, label));
      b.addEventListener('click', () => { tab = id; refresh(true); });
      return b;
    }));
  const placePill = () => {
    const btn = tabs.querySelector('.stu-stage.is-on');
    tabs.classList.toggle('has-pill', !!btn);
    if (!btn) return;
    const pill = tabs.querySelector('.stu-pill');
    pill.style.left = `${btn.offsetLeft}px`;
    pill.style.width = `${btn.offsetWidth}px`;
    if (tabs.scrollWidth > tabs.clientWidth) tabs.scrollTo({ left: btn.offsetLeft - tabs.clientWidth / 2 + btn.offsetWidth / 2, behavior: 'smooth' });
  };
  new ResizeObserver(placePill).observe(tabs);

  // On all TVs now: the rotation or one held scene, as icons
  const holdSeg = segmented(HOLDS, S.hold?.scene || '', async v => {
    peekScene(null);
    draftChannel?.postMessage({ type: 'hold', scene: v });
    try {
      S.hold = (await api('/api/club-screen/hold', { body: { scene: v } })).hold;
      toast.success(v ? 'Every TV shows this now.' : 'The TVs run their rotation again.');
    } catch (err) {
      toast.error(err.message);
    }
  }, 'On all TVs now');
  holdSeg.classList.add('dsh-holds');

  const safeEl = h('div', { class: 'dsh-safe-frame', hidden: true });
  let safeTimer = null;
  const safeFrame = pct => {
    safeEl.hidden = false;
    safeEl.style.inset = `${pct}%`;
    clearTimeout(safeTimer);
    safeTimer = setTimeout(() => { safeEl.hidden = true; }, SAFE_FRAME_MS);
  };

  const refresh = (fresh = false) => {
    tabs.querySelectorAll('.stu-stage').forEach(b => { const on = b.dataset.id === tab; b.classList.toggle('is-on', on); b.setAttribute('aria-selected', String(on)); });
    placePill();
    const focused = document.activeElement;
    const typing = panel.contains(focused) && focused.matches('input[type=text], input[type=number], textarea');
    if (typing && !fresh) return;
    const fk = panel.contains(focused) ? focused.dataset?.fk : null;
    panel.classList.toggle('is-quiet', !fresh);
    panel.replaceChildren(...TABS.find(t => t[0] === tab)[2]().filter(Boolean));
    if (fk) panel.querySelector(`[data-fk="${fk}"]`)?.focus();
  };

  host.replaceChildren(
    h('div', { class: 'stu-top' }, bar, dots, h('span', { class: 'stu-spacer' }), saveMark(), tvButton()),
    tabs,
    h('div', { class: 'stu-body' },
      h('div', { class: 'stu-left' },
        h('div', { class: 'stu-screen' }, frame, safeEl),
        h('div', { class: 'dsh-now' }, h('span', { class: 'stu-h', title: 'Holds one scene on every TV until it is set back to the rotation' }, 'On all TVs now'), holdSeg)),
      panel));
  return { frame, dots, bar, refresh, safeFrame };
}

// A click on the preview: the scene on screen, opened here
draftChannel?.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type !== 'edit' || !page || !SCENE_INFO[m.scene]) return;
  tab = 'scenes';
  sel = m.scene;
  page.refresh(true);
});

async function renderClubStats() {
  const host = $('clubStatsPage');
  try {
    const [fresh, club] = await Promise.all([api('/api/club-screen'), api('/api/club/members').catch(() => ({ players: [] })), loadStudio()]);
    if (S) Object.assign(S, fresh, pending); else S = fresh;
    members = (club.players || []).slice().sort((a, b) => (b.summary?.last_at || 0) - (a.summary?.last_at || 0));
    page ||= build(host);
    page.frame.setAttribute('src', '/club/live?preview=1');
    page.refresh(true);
    page.dots.refresh();
    page.bar.refresh();
    clearInterval(statusTimer);
    statusTimer = setInterval(page.dots.refresh, STATUS_MS);
  } catch (err) {
    toast.error(`Could not load Club Stats: ${err.message}`);
  }
}

function leaveClubStats() {
  if (!page) return;
  clearInterval(statusTimer);
  page.frame.setAttribute('src', 'about:blank');
  flush();
  document.querySelector('.stu-pop')?.remove();
}

export function initClubStats() {
  window.renderClubStats = renderClubStats;
  window.leaveClubStats = leaveClubStats;
}
