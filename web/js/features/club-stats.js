// AutoGlow 2 - Club Stats page: what the TVs show while nothing else is going on (/club/live): the club
// players' numbers as scenes in a rotation. Under the preview the running order: every scene as a small
// picture; a click plays it in the preview and opens its options on top of the settings list next to it; a
// click on the preview opens the scene that is on screen. The list: studio-parts.js, "Settings as a list".
// Changes save by themselves (/api/club-screen) and every TV follows within a few seconds. "Hold on all
// TVs" keeps one scene on every TV. The event preset at the top keeps all of it together with the Studio,
// Dashboard and Overlay (web/js/features/event-presets.js).

import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { toast } from '../core/toast.js';
import { icon, avatar, loadSettings as loadStudio } from './studio-core.js';
import { cfgGroup, cfgLine, cfgRow, fieldLine, lookPicker, pickRow, popover, screenRows, segmented, stepper, switchLine, tickerGroup, tvTop } from './studio-parts.js';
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
const INACTIVE = [0, 1, 2, 3, 4, 6, 8, 12];

let S = null;               // the settings, as the server has them plus edits on their way
let pending = {};
let saveTimer = null;
let page = null;
let statusTimer = null;
const narrow = matchMedia('(max-width: 800px)');   // a phone: the running order is a list, options open inside it
let sel = narrow.matches ? '' : 'leaders';        // the scene whose options show
let feed = null;            // what the preview passed on last: settings, numbers, slides per scene
const slidesOf = id => feed?.slides[id] ?? 1;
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
// Several of a list: the row says which, in their order
const picksRow = (label, key, labels, opts) => cfgRow(label, key, [h('span', { class: 'cls-picked' }, (S[key] || []).filter(k => labels[k]).map(k => h('span', {}, labels[k])))], picks(key, labels, opts));
const periods = (key, list, label = 'Period') => cfgLine(label, segmented(list.map(v => ({ value: v, label: PERIOD[v] })), S[key], v => edit({ [key]: v }), label));
const counts = (key, list, label) => cfgLine(label, segmented(list.map(v => ({ value: String(v), label: String(v) })), String(S[key]), v => edit({ [key]: Number(v) }), label));
const sw = (label, key, ico) => switchLine(label, key, ico, label, S[key] !== false, on => edit({ [key]: on }));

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
    // Who is hidden shows under Players and in the spotlight's choice
    page?.refresh();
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
// The running order: every scene as a small picture of what the TVs show (/club/live?still=), in the order
// they play. A click opens the scene; on a phone its options open right under it. The pictures are drawn
// from what the preview passes on (feed), so they ask the server for nothing.
function runningOrder() {
  const tiles = new Map();
  const sum = h('span', { class: 'cls-sum' });
  const list = h('ol', { class: 'cls-run' });
  const slot = h('div', { class: 'cls-slot' });
  const send = pic => feed && pic.contentWindow.postMessage(feed, location.origin);

  const make = id => {
    const [name, , note] = SCENE_INFO[id];
    const pic = h('iframe', { src: `/club/live?preview=1&still=${id}`, loading: 'lazy', tabindex: '-1', 'aria-hidden': 'true' });
    pic.addEventListener('load', () => send(pic));
    const bar = h('i', { class: 'cls-bar' });
    const secs = h('span', { class: 'cls-secs' });
    const btn = h('button', { type: 'button', class: 'cls-scene', title: note, 'data-fk': `sc-${id}` }, h('b', {}, name), secs);
    const el = h('li', {}, h('div', { class: 'cls-tile' }, h('span', { class: 'cls-pic' }, pic, bar), btn));
    btn.addEventListener('click', () => {
      const top = btn.getBoundingClientRect().top;
      const close = narrow.matches && sel === id;
      sel = close ? '' : id;
      peekScene(close ? null : id);
      page.refresh(true);
      // The options that closed above it must not push the tapped scene away
      if (narrow.matches) btn.closest('.main-content').scrollTop += btn.getBoundingClientRect().top - top;
      else page.showOptions();
    });
    tiles.set(id, { el, pic, bar, secs, btn });
    return tiles.get(id);
  };

  const el = h('section', { class: 'cls-order' }, h('div', { class: 'cls-order-h' }, h('h2', { class: 'stu-h' }, 'Running order'), sum), list);
  return {
    el,
    slot,
    update() {
      const held = S.hold?.scene || '';
      let count = 0, total = 0;
      S.scenes.forEach((sc, i) => {
        const t = tiles.get(sc.id) || make(sc.id);
        // moveBefore keeps the picture loaded where the browser has it
        const at = list.children[i] || null;
        if (at !== t.el) list[list.moveBefore && list.isConnected && t.el.isConnected ? 'moveBefore' : 'insertBefore'](t.el, at);
        const n = slidesOf(sc.id);
        const on = sc.on !== false;
        if (on && n) { count += 1; total += n * sc.secs; }
        t.secs.textContent = held === sc.id ? 'On all TVs' : !on ? 'off' : !n ? 'Nothing to show' : n > 1 ? `${n} × ${sc.secs} s` : `${sc.secs} s`;
        t.el.classList.toggle('is-off', !on || !n);
        t.el.classList.toggle('is-air', held === sc.id);
        t.el.classList.toggle('is-sel', sel === sc.id);
        t.btn.setAttribute('aria-pressed', String(sel === sc.id));
      });
      sum.textContent = `${count === 1 ? '1 scene' : `${count} scenes`} · ${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')} min per round`;
    },
    // On a phone: the options right under their scene (none: they stand in the list)
    open(...options) {
      slot.replaceChildren(...options);
      const t = tiles.get(sel);
      if (!t || !options.length) slot.remove();
      else if (slot.parentNode !== t.el) t.el.append(slot);
    },
    feed: () => tiles.forEach(t => send(t.pic)),
    // The scene the preview is on, with a line that runs for as long as it stays
    now(m) {
      tiles.forEach((t, id) => {
        t.el.classList.toggle('is-now', id === m.scene);
        t.bar.getAnimations().forEach(a => a.cancel());
        if (id === m.scene) t.bar.animate([{ transform: `scaleX(${m.from})` }, { transform: `scaleX(${m.to})` }], { duration: m.secs * 1000, fill: 'forwards' });
      });
    }
  };
}

// What the preview passes on (web/studio/js/club.js, tellState and tellNow)
addEventListener('message', e => {
  if (e.origin !== location.origin || !page || e.source !== page.frame.contentWindow) return;
  const m = e.data || {};
  if (m.type === 'club-state') {
    const changed = JSON.stringify(m.slides) !== JSON.stringify(feed?.slides);
    feed = m;
    page.run.feed();
    if (changed) page.refresh();
  } else if (m.type === 'club-now') {
    page.run.now(m);
    // Held or released on another device
    if (m.hold !== (S.hold?.scene || '')) { S.hold = { ...S.hold, scene: m.hold }; page.refresh(); }
  }
});

// Every TV shows this scene until the rotation goes on ('')
async function hold(scene) {
  try {
    S.hold = (await api('/api/club-screen/hold', { body: { scene } })).hold;
    peekScene(null);
    draftChannel?.postMessage({ type: 'hold', scene });
    toast.success(scene ? 'Every TV shows this now.' : 'The TVs run their rotation again.');
  } catch (err) {
    toast.error(err.message);
  }
  page.refresh();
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
      avatar(m), h('span', { translate: 'no' }, m.name));
    b.addEventListener('click', () => edit({ spotlight_players: on ? pick.filter(x => x !== m.id) : [...pick, m.id] }));
    return b;
  }), pick.length ? null : h('small', { class: 'cls-note cls-all' }, icon('users', 14), 'Everyone takes turns'));
}

const OPTIONS = {
  leaders: () => [
    picksRow('Leaderboards', 'leaders_stats', only(LEADER_STATS, STATS), { ordered: true }),
    periods('leaders_period', ['week', 'month', 'season', 'all']),
    counts('leaders_rows', [3, 5, 8, 10], 'Rows')
  ],
  potm: () => [
    pickRow('Best by', 'potm_stat', POTM_STATS.map(v => [v, STATS[v]]), S.potm_stat, v => edit({ potm_stat: v })),
    periods('potm_period', ['month', 'last_month'], 'Month')
  ],
  spotlight: () => [
    cfgRow('Players', 'spotlight', [S.spotlight_players?.length ? h('span', { class: 'cls-picked', translate: 'no' }, members.filter(m => S.spotlight_players.includes(m.id)).map(m => h('span', {}, m.name))) : 'Everyone takes turns'], spotlightPeople()),
    counts('spotlight_count', [1, 2, 3, 4, 6], 'Per round'),
    picksRow('Numbers', 'spotlight_tiles', only(TILE_STATS, STATS), { ordered: true, max: 4 }),
    periods('spotlight_period', ['month', 'season', 'all']),
    h('div', { class: 'cfg-switches' }, sw('Form line', 'spotlight_form', 'waves'), sw('Where they hit', 'spotlight_heat', 'target'))
  ],
  records: () => [
    picksRow('Records', 'records_list', RECORDS, { ordered: true }),
    periods('records_period', ['season', 'all'], 'Since')
  ],
  rivalry: () => [
    pickRow('Pair', 'rivalry_mode', [['most', 'Most games', 'swords'], ['closest', 'Closest', 'gauge']], S.rivalry_mode, v => edit({ rivalry_mode: v })),
    periods('rivalry_period', ['month', 'season', 'all'])
  ],
  fire: () => [
    picksRow('Cards', 'fire_items', FIRE, { ordered: true }),
    periods('fire_period', ['week', 'month'])
  ],
  counters: () => [
    picksRow('Numbers', 'counters_items', COUNTERS, { ordered: true, max: 6 }),
    periods('counters_period', ['week', 'month', 'season', 'all'])
  ],
  heatmap: () => [periods('heat_period', ['week', 'month', 'season', 'all'])],
  results: () => [counts('results_count', [2, 4, 6, 8], 'Games')],
  milestones: () => [picksRow('Milestones', 'milestones_items', MILESTONES)],
  fun: () => [
    picksRow('Fun stats', 'fun_items', FUN, { notes: FUN_NOTES }),
    counts('fun_count', [1, 2, 3, 4, 6], 'Per round'),
    periods('fun_period', ['week', 'month', 'season', 'all'])
  ]
};

// The picked scene. On a phone it opens under its picture, which has the name already
function sceneGroup() {
  const i = S.scenes.findIndex(x => x.id === sel);
  if (i < 0) return null;
  const sc = S.scenes[i];
  const [name, ico, note] = SCENE_INFO[sel];
  const set = p => change({ scenes: S.scenes.map(x => (x === sc ? { ...x, ...p } : x)) });
  const move = d => {
    const scenes = S.scenes.slice();
    [scenes[i], scenes[i + d]] = [scenes[i + d], scenes[i]];
    change({ scenes });
  };
  const held = S.hold?.scene === sel;
  const holdBtn = h('button', { type: 'button', class: 'cls-hold', 'aria-pressed': String(held), disabled: !held && !slidesOf(sel), 'data-fk': 'sc-hold' }, held ? 'Continue the rotation' : 'Hold on all TVs');
  holdBtn.addEventListener('click', () => hold(held ? '' : sel));
  // Why the TVs skip it: most often everyone is hidden after some weeks without a game
  const why = slidesOf(sel) ? '' : shown?.hidden && !shown.players?.length
    ? `The TVs skip this scene: every player is hidden after ${S.inactive_weeks} weeks without a game. Change it under Players.`
    : 'The TVs skip this scene: there are no numbers for it in this period.';
  return h('div', { class: 'cls-opts', 'data-scene': sel }, cfgGroup(narrow.matches ? null : name,
    why && h('p', { class: 'cls-why' }, why),
    switchLine('In the rotation', 'sc-on', ico, note, sc.on !== false, on => { set({ on }); if (on) peekScene(sc.id); }),
    cfgLine('Duration', stepper('Duration', `${sc.secs} s`, 'sc-secs', ['minus', 'Shorter', sc.secs > 4 && (() => set({ secs: Math.max(4, sc.secs - 2) }))], ['plus', 'Longer', sc.secs < 60 && (() => set({ secs: Math.min(60, sc.secs + 2) }))])),
    cfgLine('Position', stepper('Position', String(i + 1), 'sc-pos', ['left', 'Earlier', i > 0 && (() => move(-1))], ['right', 'Later', i < S.scenes.length - 1 && (() => move(1))])),
    ...OPTIONS[sel](),
    h('div', { class: 'cfg-line' }, holdBtn)));
}

// --- The settings of the whole page -------------------------------------------------------------------
// Who shows, as pictures
function playersGroup() {
  const visible = new Set((shown?.players || []).map(p => p.member));
  const ago = at => {
    if (!at) return 'never played';
    const days = Math.floor((Date.now() / 1000 - at) / 86400);
    return days < 1 ? 'played today' : days === 1 ? 'played yesterday' : days < 14 ? `${days} days ago` : `${Math.floor(days / 7)} weeks ago`;
  };
  const people = members.length
    ? h('div', { class: 'cls-people is-list' }, ...members.map(m => h('div', { class: `cls-person${visible.has(m.id) ? ' is-on' : ' is-hidden'}`, title: visible.has(m.id) ? 'On the TVs' : 'Hidden until they play again' },
      avatar(m), h('span', { translate: 'no' }, m.name), h('small', {}, ago(m.summary?.last_at)))))
    : h('p', { class: 'cls-note' }, 'No club players yet.');
  return cfgGroup('Players',
    cfgRow('On the TVs', 'people', [`${members.filter(m => visible.has(m.id)).length} / ${members.length}`], people),
    pickRow('Hide after', 'inactive', INACTIVE.map(w => [w, w ? `${w} wk` : 'Never', null, w ? `Hidden after ${w} weeks without a game` : 'Nobody is hidden']), S.inactive_weeks, v => change({ inactive_weeks: v })),
    pickRow('Ranked from', 'min_games', [1, 2, 3, 5, 10].map(n => [n, n === 1 ? '1 game' : `${n} games`, null, 'Averages and rates count from this many games in the period']), S.min_games, v => change({ min_games: v })),
    switchLine('Photos', 'photos', 'image', 'Player photos from the club players; initials when a player has none', S.photos !== false, on => change({ photos: on })));
}

const screenGroup = () => cfgGroup('Screen',
  ...screenRows(S, change, page.safeFrame, { large: 'Everything bigger, for TVs far away', calm: 'Nothing blinks, drifts or turns; scenes fade instead of sliding' }),
  cfgLine('Language', segmented([{ value: 'auto', label: 'Auto', title: 'The language of the TV\'s browser' }, { value: 'en', label: 'English' }, { value: 'de', label: 'Deutsch' }], S.lang || 'auto', v => change({ lang: v }), 'Language on the TVs')));

// Title, logo, clock
function headerGroup() {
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
  const mark = () => h('span', { class: 'cls-logo-mark' }, icon('target', 26));
  const picture = src => h('img', { src, alt: '' });
  const eventLogo = () => picture(`/api/dashboard/logo/${encodeURIComponent(S.event_logo)}`);
  const ownLogo = () => picture(`/api/club-screen/logo/${encodeURIComponent(own)}`);
  const choice = (key, on, body, label, title, onClick) => {
    const b = h('button', { type: 'button', class: `cls-logo${on ? ' is-on' : ''}`, 'aria-pressed': String(on), title, 'data-fk': `logo-${key}` }, body, h('span', {}, label));
    b.addEventListener('click', onClick);
    return b;
  };
  const ownTile = choice('own', !!own, own ? ownLogo() : h('span', { class: 'cls-logo-add' }, icon('plus', 22)),
    own ? 'Change' : 'Own logo', 'PNG, JPEG or WebP; a see-through PNG looks best. Drop it here or click.', () => file.click());
  ownTile.addEventListener('dragover', e => { e.preventDefault(); ownTile.classList.add('is-over'); });
  ownTile.addEventListener('dragleave', () => ownTile.classList.remove('is-over'));
  ownTile.addEventListener('drop', e => { e.preventDefault(); ownTile.classList.remove('is-over'); upload(e.dataTransfer.files[0]); });
  const isEvent = S.logo === 'event' && S.event_logo;
  return cfgGroup('Header',
    fieldLine('Title', 'title', S.title, 'Club Stats', 60, v => change({ title: v })),
    fieldLine('Subtitle', 'subtitle', S.subtitle, 'Today\'s date', 80, v => change({ subtitle: v })),
    cfgRow('Logo', 'logo', own ? [ownLogo(), 'Own logo'] : isEvent ? [eventLogo(), 'Event logo'] : [mark(), 'AutoGlow'], h('div', { class: 'cls-logos' },
      choice('none', !S.logo, mark(), 'AutoGlow', 'The AutoGlow mark', () => change({ logo: '' })),
      S.event_logo ? choice('event', S.logo === 'event', eventLogo(), 'Event logo', 'The logo from the Tournament page', () => change({ logo: 'event' })) : null,
      ownTile, file)),
    switchLine('Clock', 'clock', 'clock', 'Clock', S.clock !== false, on => change({ clock: on })));
}

// --- The page ------------------------------------------------------------------------------------
function build(host) {
  const panel = h('div', { class: 'cfg-all' });
  const frame = h('iframe', { src: 'about:blank', title: 'Club Stats preview', tabindex: '-1' });
  const dots = statusChips();
  const bar = presetBar({
    beforeSwitch: flush,
    afterSwitch: async () => { draftChannel?.postMessage({ type: 'clear' }); await renderClubStats(); },
    suggestName: () => S.title || ''
  });

  const safeEl = h('div', { class: 'dsh-safe-frame', hidden: true });
  let safeTimer = null;
  const safeFrame = pct => {
    safeEl.hidden = false;
    safeEl.style.inset = `${pct}%`;
    clearTimeout(safeTimer);
    safeTimer = setTimeout(() => { safeEl.hidden = true; }, SAFE_FRAME_MS);
  };

  const run = runningOrder();
  // Red under the preview for as long as the TVs hold a scene
  const heldName = h('b', {});
  const release = h('button', { type: 'button', class: 'stu-btn' }, 'Continue the rotation');
  release.addEventListener('click', () => hold(''));
  const heldEl = h('div', { class: 'cls-held', role: 'status', hidden: true }, icon('tv', 18), heldName, release);

  // fresh: another scene or other settings; a field being typed in is kept otherwise
  const refresh = (fresh = false) => {
    if (!sel && !narrow.matches) sel = 'leaders';
    run.update();
    heldEl.hidden = !S.hold?.scene;
    if (S.hold?.scene) heldName.textContent = `On all TVs: ${SCENE_INFO[S.hold.scene][0]}`;
    const focused = document.activeElement;
    if (!fresh && panel.contains(focused) && focused.matches('input[type=text], textarea')) return;
    const fk = host.contains(focused) ? focused.dataset?.fk : null;
    const scene = sceneGroup();
    const inside = narrow.matches && scene;
    run.open(...(inside ? [scene] : []));
    panel.replaceChildren(...[inside ? null : scene, playersGroup(), screenGroup(),
      cfgGroup('Look', lookPicker({ page: 'club', onPick: v => { Object.assign(S, v.club); draft(); } })),
      tickerGroup(S, change, TICKER_ITEMS, 'One per line\nLeague night every Friday'), headerGroup()].filter(Boolean));
    if (fk) host.querySelector(`[data-fk="${fk}"]`)?.focus({ preventScroll: true });
  };
  // A scene picked while the list is scrolled down: its options are at the top
  const showOptions = () => { if (panel.getBoundingClientRect().top < 0) panel.scrollIntoView({ behavior: 'smooth' }); };
  narrow.addEventListener('change', () => S && refresh(true));

  host.replaceChildren(
    tvTop('Club Stats', bar, saveMark(), tvButton()),
    h('div', { class: 'stu-body' },
      h('div', { class: 'stu-left' },
        h('div', { class: 'stu-screen' }, frame, safeEl),
        heldEl,
        run.el,
        dots),
      panel));
  return { frame, dots, bar, refresh, safeFrame, run, showOptions };
}

// A click on the preview: the scene on screen, opened here
draftChannel?.addEventListener('message', e => {
  const m = e.data || {};
  if (m.type !== 'edit' || !page || !SCENE_INFO[m.scene]) return;
  sel = m.scene;
  page.refresh(true);
  if (!narrow.matches) page.showOptions();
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
