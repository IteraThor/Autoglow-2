// AutoGlow 2 - Matrix page (/matrix): what an LED matrix shows. One overview, in the order of a game: what stands
// there while someone throws, every moment, and the time between games. A click on a tile opens finished
// animations to pick from; a pick is saved and plays on the matrix. Words, colour and own mixes are under "Change it".
// Every picture is a film the server draws with the code the LEDs run on (src/matrix/), at the matrix' own size.

import { api } from '../core/api.js';
import { confirmDialog } from '../core/dialog.js';
import { h } from '../core/dom.js';
import { toast } from '../core/toast.js';
import { segmented } from './studio-parts.js';

const SAVE_DELAY_MS = 600;
const LIVE_MS = 120;
const COLORS = ['#ffffff', '#ef4444', '#f97316', '#ffc400', '#22c55e', '#22d3ee', '#3b82f6', '#a855f7', '#ec4899'];
const WORDS = [['name', 'Name'], ['dart', 'Dart'], ['total', 'Visit'], ['score', 'Score left'], ['average', 'Average'], ['legs', 'Legs'],
  ['checkout', 'Checkout'], ['opponent', 'Opponent'], ['opponent_score', 'Their score'], ['time', 'Time']];
const GROUPS = [['darts', 'Every dart'], ['visits', 'Special visits'], ['match', 'The match']];
// What makes a look; words, colour and time can be the user's own
const LOOK_KEYS = ['act', 'icon', 'bg', 'motion'];
const PANEL_KEY = 'autoglow_matrix_panel';
const still = matchMedia('(prefers-reduced-motion: reduce)');

let info = null;          // GET /api/matrix
let panel = null;         // the matrix being edited (of info.panels)
let show = null;          // its settings
let sel = null;           // open in the picker: { kind: 'turn' | 'idle' | 'moment' | 'own', at }; null = the overview
let scrollAt = 0;         // where the overview was
let moreOpen = false;     // "Change it" stays open from one moment to the next
let open = false;
let host = null;
let big = null;           // the big picture: { canvas, film, … }
let liveOn = false;       // the big picture shows what the matrix shows right now
let liveTimer = null;
let saveTimer = null;
let bigTicket = 0;
const saveMarks = new Set();

// --- Films: drawn by the server, played here -----------------------------------------------------

// Every canvas on the page with its film; those out of view rest
const playing = new Map();
const watcher = new IntersectionObserver(entries => entries.forEach(e => {
  const p = playing.get(e.target);
  if (p) p.visible = e.isIntersecting;
}));

function decode(data) {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

function paint(canvas, bytes, frame) {
  const { width: w, height: hh } = canvas;
  const ctx = canvas.getContext('2d');
  const img = ctx.createImageData(w, hh);
  const from = frame * w * hh * 3;
  for (let i = 0; i < w * hh; i++) {
    for (let k = 0; k < 3; k++) {
      // LEDs look brighter than their number says: lift the dark end for the screen
      img.data[i * 4 + k] = Math.round(255 * (bytes[from + i * 3 + k] / 255) ** 0.7);
    }
    img.data[i * 4 + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
}

function tick(now) {
  if (!open) return;
  for (const [canvas, p] of playing) {
    if (!canvas.isConnected) {
      watcher.unobserve(canvas);
      playing.delete(canvas);
      continue;
    }
    if (!p.film || !p.visible) continue;
    const frame = still.matches ? Math.floor(p.film.frames * 0.6) : Math.floor((now - p.start) / 1000 * p.film.fps) % p.film.frames;
    if (frame === p.frame) continue;
    p.frame = frame;
    paint(canvas, p.film.bytes, frame);
  }
  requestAnimationFrame(tick);
}

function screen(cls = '') {
  const canvas = h('canvas', { width: panel.w, height: panel.h, 'aria-hidden': 'true' });
  const el = h('span', { class: `mx-screen ${cls}` }, canvas);
  el.style.setProperty('--w', panel.w);
  el.style.setProperty('--h', panel.h);
  playing.set(canvas, { film: null, visible: true, start: performance.now(), frame: -1 });
  watcher.observe(canvas);
  return el;
}

function play(el, film) {
  Object.assign(playing.get(el.querySelector('canvas')) || {}, { film, start: performance.now(), frame: -1 });
}

async function films(items, { secs = 3.6, fps = 10, from = show } = {}) {
  const res = await api('/api/matrix/render', { body: { w: panel.w, h: panel.h, show: from, items, secs, fps }, timeout: 20000 });
  return res.films.map(f => ({ frames: f.frames, fps: res.fps, secs: f.secs, bytes: decode(f.data) }));
}

// Tiles ask for their film in one go; the same picture is asked for once
const cache = new Map();
let waiting = [];
function filmFor(el, item) {
  const key = JSON.stringify([panel.key, panel.w, panel.h, item]);
  const film = cache.get(key);
  if (film) { play(el, film); return; }
  waiting.push({ el, item, key });
  if (waiting.length === 1) setTimeout(fetchWaiting, 0);
}

async function fetchWaiting() {
  const jobs = waiting;
  waiting = [];
  // A few at a time, so the first ones move early
  const per = Math.max(3, Math.min(12, Math.floor(6000 / (panel.w * panel.h) * 4)));
  for (let i = 0; i < jobs.length; i += per) {
    const some = jobs.slice(i, i + per).filter(j => j.el.isConnected);
    if (!some.length) continue;
    try {
      const got = await films(some.map(j => j.item));
      if (cache.size > 300) cache.clear();
      some.forEach((j, k) => { cache.set(j.key, got[k]); if (playing.has(j.el.querySelector('canvas'))) play(j.el, got[k]); });
    } catch (err) {
      if (open) toast.error(err.message);
      return;
    }
  }
}

// --- The big picture -----------------------------------------------------------------------------

function selectedItem() {
  if (sel?.kind === 'moment') return { kind: 'card', id: sel.at, card: { ...show.moments[sel.at], on: true } };
  if (sel?.kind === 'own' && show.scores[sel.at]) return { kind: 'card', id: 'own', score: show.scores[sel.at].score, card: show.scores[sel.at].card };
  return { kind: sel?.kind === 'idle' ? 'idle' : 'turn' };
}

async function playBig() {
  if (!big || liveOn) return;
  const ticket = ++bigTicket;
  try {
    const [film] = await films([selectedItem()], { secs: 12, fps: 20 });
    if (ticket === bigTicket && !liveOn) play(big, film);
  } catch (err) {
    if (open) toast.error(err.message);
  }
}

function setLive(on) {
  liveOn = on;
  clearTimeout(liveTimer);
  bigTicket++;
  if (!on) { playBig(); return; }
  const canvas = big.querySelector('canvas');
  Object.assign(playing.get(canvas), { film: null, frame: -1 });
  const pull = async () => {
    if (!open || !liveOn || !canvas.isConnected) return;
    try {
      const res = await api.get(`/api/matrix/live?key=${encodeURIComponent(panel.key)}`, { timeout: 3000 });
      if (!liveOn) return;
      host.querySelector('.mx-big')?.classList.toggle('is-dark', !res.data);
      paint(canvas, res.data ? decode(res.data) : new Uint8Array(panel.w * panel.h * 3), 0);
      liveTimer = setTimeout(pull, res.data ? LIVE_MS : 1000);
    } catch (err) {
      liveTimer = setTimeout(pull, 2000);
    }
  };
  pull();
}

// --- Saving ----------------------------------------------------------------------------------------

const emit = state => saveMarks.forEach(fn => fn(state));

function changed() {
  emit('dirty');
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flush, SAVE_DELAY_MS);
}

async function flush() {
  clearTimeout(saveTimer);
  saveTimer = null;
  const at = panel;
  emit('saving');
  try {
    await api('/api/matrix/show', { body: { key: at.key, show: at.show } });
    if (!saveTimer) emit('saved');
  } catch (err) {
    emit('error');
    toast.error(err, { onRetry: flush });
  }
}

addEventListener('pagehide', () => {
  if (saveTimer) navigator.sendBeacon?.('/api/matrix/show', new Blob([JSON.stringify({ key: panel.key, show })], { type: 'application/json' }));
});

function saveMark() {
  const text = { dirty: 'Editing', saving: 'Saving', saved: 'Saved', error: 'Not saved' };
  const el = h('span', { class: 'stu-save', 'data-state': 'saved', 'aria-live': 'polite', title: 'Changes save by themselves' },
    h('span', { class: 'stu-save-icon', 'aria-hidden': 'true' }), h('span', {}, text.saved));
  saveMarks.clear();
  saveMarks.add(state => { el.dataset.state = state; el.lastChild.textContent = text[state]; });
  return el;
}

// --- Parts -------------------------------------------------------------------------------------------

const nameOf = (list, id) => info[list].find(x => x.id === id)?.name || '';

function field(title, ...content) {
  return h('div', { class: 'mx-field' }, h('h3', {}, title), ...content);
}

function seconds(value, max, onChange) {
  const out = h('output', {}, `${value} s`);
  const input = h('input', { type: 'range', class: 'ui-range', min: max > 30 ? 1 : 0.5, max, step: max > 30 ? 1 : 0.5, value, 'aria-label': 'Seconds' });
  input.addEventListener('input', () => { out.textContent = `${input.value} s`; onChange(Number(input.value)); });
  return h('div', { class: 'mx-range' }, input, out);
}

// Moving pictures to pick from; item(id) says what the tile plays
function pictures(list, value, item, onPick) {
  const root = h('div', { class: 'mx-picks', role: 'radiogroup' });
  root.append(...list.map(({ id, name }) => {
    const pic = screen();
    const b = h('button', { type: 'button', class: 'mx-pick', role: 'radio', 'aria-checked': String(id === value), title: name, 'data-id': id }, pic, h('span', {}, name));
    b.addEventListener('click', () => {
      root.querySelectorAll('.mx-pick').forEach(x => x.setAttribute('aria-checked', String(x === b)));
      onPick(id);
    });
    filmFor(pic, item(id));
    return b;
  }));
  return root;
}

function colorPick(value, onPick) {
  const root = h('div', { class: 'mx-colors', role: 'radiogroup', 'aria-label': 'Colour' });
  const render = v => {
    const own = v !== 'player' && !COLORS.includes(v);
    const pick = c => { render(c); onPick(c); };
    const custom = h('input', { type: 'color', value: own ? v : '#14b8a6', 'aria-label': 'Own colour' });
    custom.addEventListener('change', () => pick(custom.value));
    const wrap = h('label', { class: 'mx-color is-own', title: 'Own colour', 'data-on': String(own) }, custom);
    if (own) wrap.style.setProperty('--c', v);
    root.replaceChildren(
      h('button', { type: 'button', class: 'mx-player', role: 'radio', 'aria-checked': String(v === 'player'), title: 'Each player has their own colour, the same as on the light strips', onclick: () => pick('player') },
        ...panel.colors.map(c => { const dot = h('i', {}); dot.style.background = c; return dot; }), 'Player'),
      ...COLORS.map(c => {
        const b = h('button', { type: 'button', class: 'mx-color', role: 'radio', 'aria-checked': String(v === c), 'data-on': String(v === c), 'aria-label': c, onclick: () => pick(c) });
        b.style.setProperty('--c', c);
        return b;
      }), wrap);
  };
  render(value);
  return root;
}

function textField(value, onChange, words = WORDS) {
  const input = h('input', { type: 'text', class: 'stu-input', maxlength: 80, value, placeholder: 'No text', 'aria-label': 'Text', autocomplete: 'off', spellcheck: 'false' });
  input.addEventListener('input', () => onChange(input.value));
  const chips = words.map(([key, name]) => h('button', {
    type: 'button', class: 'stu-btn stu-chip', title: `{${key}}`,
    onclick: () => {
      const at = input.selectionStart ?? input.value.length;
      input.value = `${input.value.slice(0, at)}{${key}}${input.value.slice(input.selectionEnd ?? at)}`.slice(0, 80);
      onChange(input.value);
      input.focus();
    }
  }, name));
  return h('div', { class: 'mx-text' }, input, h('div', { class: 'mx-words' }, ...chips));
}

// --- The overview --------------------------------------------------------------------------------------

const momentName = id => info.moments.find(m => m.id === id)?.name || '';

function tile(name, item, on, onclick) {
  const pic = screen();
  filmFor(pic, item);
  return h('button', { type: 'button', class: 'mx-page', 'data-on': String(on), onclick }, pic, h('span', { class: 'mx-name' }, name), !on && h('span', { class: 'mx-off' }, 'Off'));
}

function openPicker(next) {
  scrollAt = window.scrollY;
  sel = next;
  renderRight();
  host.querySelector('.mx-right')?.scrollIntoView({ block: 'nearest' });
}

function closePicker() {
  sel = null;
  renderRight();
  window.scrollTo(0, scrollAt);
}

function overview() {
  const moment = id => tile(momentName(id), { kind: 'card', id, card: { ...show.moments[id] } }, show.moments[id].on, () => openPicker({ kind: 'moment', at: id }));
  const own = show.scores.map((r, i) => tile(String(r.score), { kind: 'card', id: 'own', score: r.score, card: { ...r.card } }, r.card.on, () => openPicker({ kind: 'own', at: i })));
  const add = show.scores.length < 20 && h('button', {
    type: 'button', class: 'mx-page mx-add', title: 'A picture for any visit score you like',
    onclick: () => {
      const free = [69, 111, 45, 7, 99, 123].find(n => !show.scores.some(r => r.score === n)) ?? 50;
      show.scores.push({ score: free, card: { ...info.looks.own[0].card } });
      changed();
      openPicker({ kind: 'own', at: show.scores.length - 1 });
    }
  }, h('span', { 'aria-hidden': 'true' }, '+'), h('span', { class: 'mx-name' }, 'Own score'));
  const row = (title, ...tiles) => h('section', { class: 'mx-row' }, h('h2', {}, title), h('div', { class: 'mx-tiles' }, ...tiles.filter(Boolean)));
  return [
    h('p', { class: 'mx-hint' }, 'Tap a picture to change it'),
    row('Always there', tile('While playing', { kind: 'page', page: { ...show.turn[0] } }, true, () => openPicker({ kind: 'turn' })),
      tile('Between games', { kind: 'page', page: { ...show.idle[0] } }, show.idle_on, () => openPicker({ kind: 'idle' }))),
    ...GROUPS.map(([id, title]) => row(title, ...info.moments.filter(m => m.group === id).map(m => moment(m.id)), ...(id === 'visits' ? [...own, add] : [])))
  ];
}

// --- The picker ------------------------------------------------------------------------------------------

function pickerHead(title) {
  return h('header', { class: 'mx-pick-head' },
    h('button', { type: 'button', class: 'stu-btn', onclick: closePicker }, '← Back'),
    h('h2', {}, title));
}

function more(...fields) {
  const el = h('details', { class: 'mx-more', open: moreOpen }, h('summary', {}, 'Change it'), h('div', { class: 'mx-options' }, ...fields.filter(Boolean)));
  el.addEventListener('toggle', () => { moreOpen = el.open; });
  return el;
}

// A choice of finished pictures. pressed: which are on (several when they take turns)
function choices(list, multi = false) {
  return h('div', { class: 'mx-looks', role: 'group' }, ...list.map(({ name, item, on, pick }) => {
    const pic = item ? screen() : h('span', { class: 'mx-screen mx-none', 'aria-hidden': 'true' });
    if (item) filmFor(pic, item);
    else { pic.style.setProperty('--w', panel.w); pic.style.setProperty('--h', panel.h); }
    return h('button', { type: 'button', class: `mx-page${multi ? ' is-multi' : ''}`, 'aria-pressed': String(on), onclick: pick }, pic, h('span', { class: 'mx-name' }, name));
  }));
}

function momentPicker() {
  const { kind, at } = sel;
  const own = kind === 'own';
  const rule = own ? show.scores[at] : null;
  const card = own ? rule.card : show.moments[at];
  const looks = info.looks[own ? 'own' : at] || [];
  const as = c => ({ kind: 'card', id: own ? 'own' : at, score: rule?.score ?? 100, card: { ...c, on: true } });
  const same = look => LOOK_KEYS.every(k => look[k] === card[k]);
  const current = looks.find(l => same(l.card));
  const redraw = () => { renderRight(true); playBig(); playOnMatrix(); };
  const list = [
    { name: own ? 'Remove' : 'Nothing', on: !card.on, pick: () => {
      if (own) { show.scores.splice(at, 1); changed(); closePicker(); return; }
      card.on = false;
      changed();
      renderRight(true);
    } },
    // A mix of the user's own, or one from a ready-made show
    ...(!current ? [{ name: 'As it is now', item: as(card), on: card.on, pick: () => { card.on = true; changed(); redraw(); } }] : []),
    ...looks.map(l => ({ name: l.name, item: as(l === current ? card : l.card), on: card.on && l === current, pick: () => {
      if (l !== current) Object.assign(card, l.card);
      card.on = true;
      changed();
      redraw();
    } }))
  ];
  let timer = null;
  const edit = values => {
    Object.assign(card, values, { on: true });
    changed();
    clearTimeout(timer);
    timer = setTimeout(() => { playBig(); if (!('text' in values)) playOnMatrix(); }, 'text' in values || 'secs' in values ? 400 : 0);
  };
  const plain = { ...card, bg: 'none', icon: 'none', act: 'none', motion: 'still', secs: 2.5 };
  const one = values => as({ ...plain, ...values });
  let score = null;
  if (own) {
    score = h('input', { type: 'number', class: 'stu-input mx-score', min: 0, max: 180, value: rule.score, 'aria-label': 'Visit score' });
    score.addEventListener('change', () => {
      const next = Math.max(0, Math.min(180, Math.round(Number(score.value)) || 0));
      if (show.scores.some(r => r !== rule && r.score === next)) {
        toast.info(`${next} already has a picture.`);
        score.value = rule.score;
        return;
      }
      rule.score = next;
      changed();
      redraw();
    });
  }
  const mix = h('details', { class: 'mx-more' }, h('summary', {}, 'Mix your own'));
  // The four long lists are only drawn when someone wants them
  mix.addEventListener('toggle', () => {
    if (!mix.open || mix.querySelector('.mx-options')) return;
    mix.append(h('div', { class: 'mx-options' },
      field('First', pictures(info.acts, card.act, act => one({ act, secs: 4 }), act => edit({ act, secs: Math.max(card.secs, act === 'none' ? 0 : 3) }))),
      field('Picture', pictures(info.icons, card.icon, icon => one({ icon, text: '' }), icon => edit({ icon }))),
      field('Text moves', pictures(info.motions, card.motion, motion => one({ motion, text: card.text || '180', secs: 3 }), motion => edit({ motion }))),
      field('Background', pictures(info.backgrounds, card.bg, bg => one({ bg, text: '' }), bg => edit({ bg })))));
  });
  return [
    pickerHead(own ? 'When a visit scores exactly' : momentName(at)),
    score,
    choices(list),
    more(
      field('Text', textField(card.text, text => edit({ text }))),
      field('Colour', colorPick(card.color, color => edit({ color }))),
      field('How long', seconds(card.secs, 20, secs => edit({ secs }))),
      mix)
  ];
}

// The pages while playing or between games: tap to add or take out; several take turns
function pagesPicker() {
  const idle = sel.kind === 'idle';
  const list = idle ? show.idle : show.turn;
  const first = list[0];
  const words = list.find(p => p.kind === 'text');
  const redraw = () => { renderRight(true); playBig(); playOnMatrix(); };
  const options = [
    ...info.pages.filter(k => k.id !== 'art' && (!idle || info.idle_pages.includes(k.id))).map(k => ({ kind: k.id, bg: null, name: k.name })),
    // Pictures between games; while playing only those already there
    ...info.backgrounds.filter(b => b.id !== 'none' && (idle || list.some(p => p.kind === 'art' && p.bg === b.id))).map(b => ({ kind: 'art', bg: b.id, name: b.name }))
  ].map(o => {
    const is = p => p.kind === o.kind && (o.kind !== 'art' || p.bg === o.bg);
    const have = list.find(is);
    const page = have || { kind: o.kind, bg: o.bg || 'none', secs: first.secs, color: first.color, text: o.kind === 'text' ? 'GAME ON' : '' };
    return { name: o.name, item: { kind: 'page', page: { ...page } }, on: Boolean(have) && (!idle || show.idle_on), pick: () => {
      if (idle && !show.idle_on) {
        show.idle_on = true;
        if (!have) list.splice(0, list.length, page);
      } else if (!have) {
        if (list.length >= 12) { toast.info('Twelve at most. Tap one to take it out.'); return; }
        list.push(page);
      } else if (list.length > list.filter(is).length) {
        list.splice(0, list.length, ...list.filter(p => !is(p)));
      } else if (idle) {
        show.idle_on = false;
      } else {
        toast.info('One has to stay. Tap another one first.');
        return;
      }
      changed();
      redraw();
    } };
  });
  let timer = null;
  const edit = (pages, values) => {
    pages.forEach(p => Object.assign(p, values));
    changed();
    clearTimeout(timer);
    timer = setTimeout(playBig, 400);
  };
  return [
    pickerHead(idle ? 'Between games' : 'While playing'),
    idle && !panel.alone && h('p', { class: 'mx-note' }, 'An RGB strip hangs on the same controller, so between games WLED\'s waiting lights show here too. These pages need a controller of their own.'),
    h('p', { class: 'mx-hint' }, 'Pick one or more. Several take turns.'),
    words && field('Your text', textField(words.text, text => edit([words], { text }), idle ? WORDS.filter(w => w[0] === 'time') : WORDS.filter(w => w[0] !== 'dart'))),
    choices(options, true),
    more(
      field('Colour', colorPick(first.color, color => edit(list, { color }))),
      list.length > 1 && field('Each one stays for', seconds(first.secs, 60, secs => edit(list, { secs }))),
      !idle && field('Background', pictures(info.backgrounds, first.bg, bg => ({ kind: 'page', page: { ...first, bg } }), bg => edit(list.filter(p => p.kind !== 'art'), { bg }))))
  ];
}

// keep: the same picker again after a pick, at the same place
function renderRight(keep = false) {
  const right = host.querySelector('.mx-right');
  const y = window.scrollY;
  right.replaceChildren(...(!sel ? overview() : ['turn', 'idle'].includes(sel.kind) ? pagesPicker() : momentPicker()).filter(Boolean));
  if (keep) window.scrollTo(0, y);
  else playBig();
}

// --- The page --------------------------------------------------------------------------------------------------

async function usePreset(id) {
  const base = (await api.get(`/api/matrix/preset?id=${encodeURIComponent(show.preset)}`)).show;
  const same = JSON.stringify({ ...base, brightness: 0 }) === JSON.stringify({ ...show, brightness: 0 });
  if (!same && !await confirmDialog({ title: `Use ${nameOf('presets', id)}?`, body: 'It replaces the pages and pictures you changed on this matrix.', confirmLabel: 'Replace' })) return;
  const fresh = id === show.preset ? base : (await api.get(`/api/matrix/preset?id=${encodeURIComponent(id)}`)).show;
  const { brightness } = show;
  panel.show = show = { ...fresh, brightness };
  sel = null;
  changed();
  render();
}

function presetTiles() {
  return h('div', { class: 'mx-shows', role: 'group', 'aria-label': 'Ready-made shows' }, ...info.presets.map(({ id, name }) => {
    const pic = screen();
    // Each show plays its own 180
    api.get(`/api/matrix/preset?id=${id}`).then(async res => {
      const item = { kind: 'moment', id: { xmas: 'game_start', spooky: 'bust', party: 'ton', calm: 'ton40', darts: 'game_start' }[id] || 's180' };
      const key = JSON.stringify([panel.w, panel.h, 'show', id]);
      const film = cache.get(key) || (await films([item], { from: res.show, secs: 5 }))[0];
      cache.set(key, film);
      play(pic, film);
    }).catch(() => {});
    return h('button', { type: 'button', class: 'mx-page', 'aria-pressed': String(show.preset === id), onclick: () => usePreset(id).catch(err => toast.error(err.message)) }, pic, h('span', { class: 'mx-name' }, name));
  }));
}

// Plays the open part on the real matrix. After a pick this is a bonus: it stays quiet when a match runs or the
// controller is off. The button says why.
async function playOnMatrix(button = null) {
  if (button) button.disabled = true;
  try {
    await api('/api/matrix/try', { body: { key: panel.key, show, item: selectedItem() }, timeout: 15000 });
  } catch (err) {
    if (button) toast.error(err.message);
  }
  if (button) button.disabled = false;
}

function render() {
  playing.clear();
  watcher.disconnect();
  if (!info.panels.length) {
    host.replaceChildren(h('div', { class: 'mx-empty' },
      h('span', { class: 'mx-empty-pic', 'aria-hidden': 'true' }, ...Array.from('0110011010010000111100101001010010110', c => h('i', { 'data-on': c }))),
      h('h1', {}, 'No LED matrix yet'),
      h('p', {}, info.controllers ? 'Open your controller, start the guided setup and choose Matrix for the pin it is plugged into.' : 'Add the WLED controller your matrix is plugged into, then choose Matrix in its guided setup.'),
      h('a', { class: 'ui-btn ui-btn-primary', href: '/setup/controllers', 'data-link': '' }, 'Go to Setup')));
    return;
  }
  big = screen('is-big');
  const out = h('output', {}, `${show.brightness} %`);
  const bri = h('input', { type: 'range', class: 'ui-range', min: 1, max: 100, value: show.brightness, 'aria-label': 'Brightness' });
  bri.addEventListener('input', () => { show.brightness = Number(bri.value); out.textContent = `${bri.value} %`; changed(); });
  const tryBtn = h('button', { type: 'button', class: 'stu-btn is-primary', onclick: () => playOnMatrix(tryBtn) }, '▶ Play on the matrix');
  host.replaceChildren(
    h('header', { class: 'mx-head' },
      h('h1', { class: 'page-title' }, 'Matrix'),
      info.panels.length > 1
        ? h('div', { translate: 'no' }, segmented(info.panels.map(p => ({ value: p.key, label: p.name })), panel.key, choose, 'Matrix'))
        : h('span', { class: 'mx-which', translate: 'no' }, panel.name),
      h('span', { class: 'mx-size', translate: 'no' }, `${panel.w} × ${panel.h}`),
      h('span', { class: 'sf-spacer' }), saveMark()),
    h('div', { class: 'mx-body' },
      h('div', { class: 'mx-left' },
        h('div', { class: 'mx-big' }, big, h('span', { class: 'mx-dark' }, 'The matrix is off right now')),
        h('div', { class: 'mx-bar' },
          segmented([{ value: 'edit', label: 'Preview' }, { value: 'live', label: 'On the matrix now' }], liveOn ? 'live' : 'edit', v => {
            host.querySelector('.mx-big').classList.remove('is-dark');
            setLive(v === 'live');
          }, 'Picture'),
          h('span', { class: 'sf-spacer' }), tryBtn),
        h('div', { class: 'mx-range mx-bri', title: 'A matrix at full brightness blinds and needs a strong power supply' },
          h('span', { class: 'mx-sun', 'aria-hidden': 'true' }), bri, out),
        h('section', { class: 'mx-row' }, h('h2', {}, 'Ready-made shows'), presetTiles())),
      h('div', { class: 'mx-right' })));
  host.querySelector('.mx-body').style.setProperty('--ar', panel.w / panel.h);
  renderRight();
  if (liveOn) setLive(true);
}

function choose(key) {
  if (saveTimer) flush();
  panel = info.panels.find(p => p.key === key) || info.panels[0] || null;
  show = panel?.show || null;
  sel = null;
  liveOn = false;
  try { if (panel) localStorage.setItem(PANEL_KEY, panel.key); } catch (err) { /* private window */ }
  render();
}

async function renderMatrix() {
  host = document.getElementById('matrixPage');
  open = true;
  try {
    info = await api.get('/api/matrix');
  } catch (err) {
    toast.error(err, { onRetry: renderMatrix });
    return;
  }
  let last = '';
  try { last = localStorage.getItem(PANEL_KEY) || ''; } catch (err) { /* private window */ }
  choose(last);
  requestAnimationFrame(tick);
}

function leaveMatrix() {
  open = false;
  liveOn = false;
  clearTimeout(liveTimer);
  if (saveTimer) flush();
}

export function initMatrix() {
  window.renderMatrix = renderMatrix;
  window.leaveMatrix = leaveMatrix;
}
