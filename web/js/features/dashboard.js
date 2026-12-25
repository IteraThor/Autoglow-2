// AutoGlow 2 - Dashboard page: what the Local Tournament TVs show (/tournament/live). Under the preview
// what the TVs show (the scenes they rotate, what stays on screen), next to it one list of how it looks,
// each row with what is set now (studio-parts.js, "Settings as a list").
// Changes save by themselves (/api/dashboard) and every TV follows within a few seconds. "On all TVs
// now" holds one scene on every TV until it is set back to the rotation. The event preset at the top
// keeps all of it, with the Studio's look and texts, per event (web/js/features/event-presets.js).

import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { toast } from '../core/toast.js';
import { icon, loadSettings as loadStudio } from './studio-core.js';
import { cfgGroup, cfgLine, fieldLine, lookPicker, pickRow, popover, screenRows, segmented, stepper, switchLine, tickerGroup, tvTop } from './studio-parts.js';
import { presetBar } from './event-presets.js';

const $ = id => document.getElementById(id);
const SAVE_DELAY_MS = 700;
const STATUS_MS = 3000;
const SAFE_FRAME_MS = 1500;
const SCENE_PEEK_MS = 6000;  // a scene picked in the rotation shows in the preview this long
const draftChannel = 'BroadcastChannel' in window ? new BroadcastChannel('autoglow-dashboard-draft') : null;

// id: [name, icon, what it shows]
const SCENE_INFO = {
  bracket: ['Bracket', 'bracket', 'Knockout; winners and losers in a double KO'],
  tables: ['Tables', 'table', 'Groups, league table or Swiss standings'],
  results: ['Results', 'list', 'The latest matches'],
  leaders: ['Leaders', 'bars', 'Best averages, 180s, wins']
};
const scenesIn = (...ids) => ids.map(id => ({ id, secs: id === 'bracket' || id === 'tables' ? 14 : 10, on: true }));

// Ready-made screens. thumb: the screen as a little grid (CSS grid-template and its cells; a = a scene, b = boards)
const LAYOUTS = [
  { id: 'overview', name: 'Overview', note: 'Boards with live scores and up next on the left, one rotating scene on the right',
    set: { layout: 'overview', boards: true, upnext: true, scenes: scenesIn('bracket', 'tables', 'results', 'leaders') },
    thumb: ['1fr 1fr 1fr / 42% 1fr', 'b', 'a:1/2/4/3', 'b', 'b'] },
  { id: 'boards', name: 'Live boards', note: 'Each board as one big row with both scores; up next, the scenes and leaders below',
    set: { layout: 'boards', boards: true, upnext: true, scenes: scenesIn('bracket', 'tables', 'results', 'leaders') },
    thumb: ['1fr 1fr 2fr / 1fr 2fr 1fr', 'b:1/1/2/4', 'b:2/1/3/4', '', 'a', ''] },
  { id: 'wall', name: 'Bracket wall', note: 'The bracket or table fills the screen; the boards run in a strip below',
    set: { layout: 'wall', boards: true, upnext: true, scenes: scenesIn('bracket', 'tables', 'results', 'leaders') },
    thumb: ['1fr 24% / 1fr 1fr 1fr', 'a:1/1/2/4', 'b', 'b', 'b'] },
  { id: 'standings', name: 'Standings', note: 'Tables first, then results and leaders; boards in a strip below',
    set: { layout: 'wall', boards: true, upnext: true, scenes: scenesIn('tables', 'results', 'leaders', 'bracket') },
    thumb: ['1fr 1fr 24% / 1fr 1fr', 'a', 'a', 'a', 'a', 'b:3/1/4/3'] },
  { id: 'minimal', name: 'One at a time', note: 'One thing at a time at full size: the boards, then each scene. For small or far-away TVs',
    set: { layout: 'single', boards: true, upnext: true, scenes: scenesIn('bracket', 'tables', 'results', 'leaders') },
    thumb: ['1fr / 1fr', 'a'] }
];
// key, name, icon, what it tells
const TICKER_ITEMS = [
  ['t180', '180s', 'flame', 'How many so far and who threw them'],
  ['averages', 'Averages', 'gauge', 'The best match average and the tournament averages'],
  ['results', 'Results', 'list', 'The last four matches'],
  ['upsets', 'Upsets', 'zap', 'A low seed beating a high one; matches that went to the last leg'],
  ['next', 'Up next', 'next', 'The next three matches']
];
// "On all TVs now": the rotation or one scene held on every TV
// Idle mode: minutes without an open tournament before the TVs show Club Stats (0 = never)
const IDLE_MINUTES = [0, 1, 2, 5, 10, 15, 30];
const HOLDS = [
  { value: '', icon: 'refresh', title: 'Rotation: the TVs run by themselves' },
  { value: 'boards', icon: 'target', title: 'Hold the boards on every TV' },
  ...Object.entries(SCENE_INFO).map(([id, [name, ico]]) => ({ value: id, icon: ico, title: `Hold ${name} on every TV` }))
];

let S = null;               // the settings, as the server has them plus edits on their way
let pending = {};
let saveTimer = null;
let page = null;
let statusTimer = null;
// The demo switch: the preview shows a made-up tournament, so a change can be judged with none running
const DEMO_FORMATS = [{ value: 'single_ko', label: 'Single KO' }, { value: 'double_ko', label: 'Double KO' }, { value: 'groups', label: 'Groups' }, { value: 'league', label: 'League' }, { value: 'swiss', label: 'Swiss' }];
const DEMO_STATES = [{ value: 'running', label: 'Running' }, { value: 'finished', label: 'Finished' }];
const demoKey = 'autoglow-dashboard-demo';
let demo = null;   // { format, state } while the switch is on
try { demo = JSON.parse(localStorage.getItem(demoKey)); } catch (err) { /* off */ }
const previewSrc = () => `/tournament/live?preview=1${demo ? `&demo=${demo.format}:${demo.state}` : ''}`;
function setDemo(next) {
  demo = next;
  try { next ? localStorage.setItem(demoKey, JSON.stringify(next)) : localStorage.removeItem(demoKey); } catch (err) { /* not remembered */ }
  page?.frame.setAttribute('src', previewSrc());
  page?.demoRefresh();
}

// --- Saving -------------------------------------------------------------------------------------
const saveListeners = new Set();
const emit = state => saveListeners.forEach(fn => fn(state));

function draft() {
  draftChannel?.postMessage({ type: 'draft', settings: S });
}

// layoutChange: a change that leaves the chosen ready-made screen
function change(values, layoutChange = false) {
  if (layoutChange) values = { ...values, preset: 'custom' };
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
    const fresh = await api('/api/dashboard', { body });
    Object.assign(S, fresh, pending);
    emit(Object.keys(pending).length ? 'dirty' : 'saved');
  } catch (err) {
    pending = { ...body, ...pending };
    emit('error');
    toast.error(err.message);
  }
}

addEventListener('pagehide', () => {
  if (Object.keys(pending).length) navigator.sendBeacon?.('/api/dashboard', new Blob([JSON.stringify(pending)], { type: 'application/json' }));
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

// --- Small parts -----------------------------------------------------------------------------------
function thumb(t) {
  const [template, ...cells] = t;
  return h('span', { class: 'dsh-thumb', style: `grid-template:${template}`, 'aria-hidden': 'true' },
    ...cells.map(c => {
      const [kind, area] = c.split(':');
      return h('i', { class: kind ? `is-${kind}` : '', style: area ? `grid-area:${area}` : '' });
    }));
}

// --- The tournament on the TVs, as dots ------------------------------------------------------------
function statusChips() {
  const root = h('div', { class: 'stu-dots dsh-dots', 'aria-live': 'polite' });
  root.refresh = async () => {
    let chips;
    try {
      const body = await api('/api/tournament/local');
      const t = body.tournament;
      if (demo) chips = [['Demo in the preview', true, 'A made-up tournament; the TVs are not affected'], [t ? 'Tournament on this PC' : 'No tournament', !!t]];
      else if (!t) chips = [['No tournament on this PC', false]];
      else {
        const boards = (t.boards || []).filter(b => b.approved && !b.left).length;
        const ms = (t.matches || []).filter(m => !m.sides?.some(s => s.bye) && m.state !== 'skipped');
        const done = ms.filter(m => m.state === 'done').length;
        const live = ms.filter(m => m.state === 'live').length;
        chips = [
          [t.status === 'lobby' ? 'Lobby open' : t.status === 'finished' ? 'Finished' : 'Running', true],
          [`${boards} board${boards === 1 ? '' : 's'}`, boards > 0],
          [t.status === 'lobby' ? `${(t.players || []).length} players` : `${done}/${ms.length} played${live ? ` · ${live} live` : ''}`, true]
        ];
        if (body.role === 'board') chips.push(['Board PC', true, 'This PC is a board; the host has all scores']);
      }
    } catch (err) {
      chips = [['AutoGlow not reachable', false]];
    }
    const key = JSON.stringify(chips);
    if (root.dataset.key === key) return;
    root.dataset.key = key;
    root.replaceChildren(...chips.map(([label, ok, note]) => h('span', { class: 'stu-dot', 'data-state': ok ? 'ok' : 'wait', title: note || '' }, h('i'), label)));
  };
  return root;
}

function tvButton() {
  const btn = h('button', { type: 'button', class: 'stu-btn', 'data-pop': '', title: 'The address to open on the TVs' }, icon('tv', 16), 'TV');
  btn.addEventListener('click', () => {
    const url = S.tv_url || `${location.origin}/tournament/live`;
    const copy = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Copy', 'aria-label': 'Copy the address' }, icon('copy', 16));
    copy.addEventListener('click', () => navigator.clipboard?.writeText(url).then(() => toast.success('Address copied.'), () => toast.info(url)));
    popover(btn, h('div', { class: 'stu-tv' },
      h('span', { class: 'stu-h' }, 'Open this on every TV'),
      h('div', { class: 'stu-tv-url' }, h('code', {}, url), copy),
      h('div', { class: 'stu-row' }, h('a', { class: 'stu-btn', href: '/tournament/live', target: '_blank', rel: 'noopener', title: '1080p and 4K; double-click for fullscreen' }, icon('external', 14), 'Open here'))));
  });
  return btn;
}

// --- Under the preview: what the TVs show ------------------------------------------------------------
// The scenes in the order they play. A name shows its scene in the preview
function rotationGroup() {
  const total = S.scenes.filter(x => x.on !== false).reduce((a, x) => a + x.secs, 0);
  const rows = S.scenes.map((sc, i) => {
    const [name, ico, note] = SCENE_INFO[sc.id];
    const on = sc.on !== false;
    const set = patch => change({ scenes: S.scenes.map((x, j) => (j === i ? { ...x, ...patch } : x)) }, true);
    const move = d => {
      const list = S.scenes.slice();
      [list[i], list[i + d]] = [list[i + d], list[i]];
      change({ scenes: list }, true);
    };
    return switchLine(name, `sc-${sc.id}`, ico, note, on, v => { set({ on: v }); if (v) peekScene(sc.id); }, {
      onName: () => peekScene(sc.id),
      extra: [
        on ? stepper(`${name}: Duration`, `${sc.secs} s`, `sc-${sc.id}`,
          ['minus', 'Shorter', sc.secs > 4 && (() => set({ secs: Math.max(4, sc.secs - 2) }))], ['plus', 'Longer', sc.secs < 60 && (() => set({ secs: Math.min(60, sc.secs + 2) }))]) : h('span', { class: 'dsh-skipped' }, 'Skipped'),
        stepper(`${name}: Position`, null, `sc-${sc.id}`, ['up', 'Earlier', i > 0 && (() => move(-1))], ['chevron', 'Later', i < S.scenes.length - 1 && (() => move(1))])]
    });
  });
  return cfgGroup(['Rotation', h('small', { title: 'One round of the rotation. A scene the tournament does not have is skipped, like tables in a knockout.' }, `${total} s per round`)],
    h('div', { class: 'dsh-rotation' }, ...rows));
}

// An on/off setting
const onOff = (label, key, ico, note, layoutChange = false) => switchLine(label, key, ico, note, S[key] !== false, on => change({ [key]: on }, layoutChange));

const alwaysGroup = () => cfgGroup('Always on screen', h('div', { class: 'cfg-switches' },
  onOff('Boards', 'boards', 'target', 'Boards with live scores', true),
  onOff('Up next', 'upnext', 'next', 'The next matches', true),
  onOff('Clock', 'clock', 'clock', 'Clock'),
  onOff('Photos', 'photos', 'image', 'Player photos from the club players; initials when a player has none')));

// --- Next to it: how it looks -------------------------------------------------------------------------
function screenGroup() {
  const layouts = LAYOUTS.map(p => [p.id, p.name, thumb(p.thumb), p.note]);
  if (S.preset === 'custom') layouts.push(['custom', 'Custom', thumb(['1fr 1fr / 1fr 1fr 1fr', '', '', '', '', '', '']), 'Your own mix. Pick a picture to start again from it.']);
  return cfgGroup('Screen',
    pickRow('Layout', 'layout', layouts, S.preset, id => { const p = LAYOUTS.find(x => x.id === id); if (p) change({ preset: id, ...structuredClone(p.set) }); }),
    ...screenRows(S, change, page.safeFrame, { large: 'Everything 15 % bigger; the bracket and tables in more pages', calm: 'Nothing blinks or drifts; scenes fade instead of sliding' }),
    pickRow('Club Stats when idle', 'idle', IDLE_MINUTES.map(m => [m, m ? `${m} min` : 'Off', null, 'With no tournament open for this long, the TVs show Club Stats and come back when one opens']), S.idle_minutes || 0, m => change({ idle_minutes: m })));
}

function eventGroup() {
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', hidden: true });
  const upload = async f => {
    if (!f) return;
    await flush();
    const form = new FormData();
    form.append('logo', f, f.name);
    try {
      Object.assign(S, await api('/api/dashboard/logo', { body: form, timeout: 30000 }));
      draft();
      page.refresh();
      page.bar.refresh();
    } catch (err) {
      toast.error(err.message);
    }
  };
  file.addEventListener('change', () => upload(file.files[0]));
  const drop = h('div', { class: 'dsh-logo', tabindex: 0, role: 'button', 'aria-label': 'Choose a logo', title: 'PNG, JPEG or WebP; a see-through PNG looks best. Drop it here or click.' },
    S.logo ? h('img', { src: `/api/dashboard/logo/${encodeURIComponent(S.logo)}`, alt: '' }) : h('span', { class: 'dsh-logo-empty' }, icon('image', 22)),
    h('span', {}, S.logo ? 'Change' : 'Drop or choose a logo'),
    file);
  drop.addEventListener('click', () => file.click());
  drop.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('is-over'); upload(e.dataTransfer.files[0]); });
  const remove = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Remove the logo', 'aria-label': 'Remove the logo' }, icon('trash', 14));
  remove.addEventListener('click', () => { change({ logo: '' }); page.bar.refresh(); });
  return cfgGroup('Event',
    fieldLine('Title', 'title', S.title, 'The tournament\'s name', 60, v => change({ title: v })),
    fieldLine('Subtitle', 'subtitle', S.subtitle, 'e.g. Club championship 2026', 80, v => change({ subtitle: v })),
    cfgLine('Logo', drop, S.logo ? remove : null));
}

// --- The page ------------------------------------------------------------------------------------
function build(host) {
  const panel = h('div', { class: 'cfg-all' });
  const below = h('div', { class: 'cfg-all' });
  const frame = h('iframe', { src: 'about:blank', title: 'Tournament preview', tabindex: '-1' });
  const dots = statusChips();
  const bar = presetBar({
    beforeSwitch: flush,
    afterSwitch: async () => { draftChannel?.postMessage({ type: 'clear' }); await renderDashboard(); },
    suggestName: () => S.title || ''
  });

  // On all TVs now: the rotation or one held scene, as icons
  const holdSeg = segmented(HOLDS, S.hold?.scene || '', async v => {
    peekScene(null);
    draftChannel?.postMessage({ type: 'hold', scene: v });
    try {
      S.hold = (await api('/api/dashboard/hold', { body: { scene: v } })).hold;
      toast.success(v ? 'Every TV shows this now.' : 'The TVs run their rotation again.');
    } catch (err) {
      toast.error(err.message);
    }
  }, 'On all TVs now');
  holdSeg.classList.add('dsh-holds');

  // The safe-area margin drawn over the preview while it is changed
  const safeEl = h('div', { class: 'dsh-safe-frame', hidden: true });
  let safeTimer = null;
  const safeFrame = pct => {
    safeEl.hidden = false;
    safeEl.style.inset = `${pct}%`;
    clearTimeout(safeTimer);
    safeTimer = setTimeout(() => { safeEl.hidden = true; }, SAFE_FRAME_MS);
  };

  // The demo tournament: a pill on the preview
  const demoBtn = h('button', { type: 'button', class: 'dsh-demo-pill', 'data-pop': '', title: 'A made-up tournament in the preview; the TVs are not affected' });
  const demoRefresh = () => {
    demoBtn.classList.toggle('is-on', !!demo);
    demoBtn.replaceChildren(h('i'), demo ? `Demo · ${DEMO_FORMATS.find(f => f.value === demo.format)?.label || ''}` : 'Demo');
  };
  demoBtn.addEventListener('click', () => {
    const sw = h('input', { type: 'checkbox', class: 'stu-switch', checked: !!demo, 'aria-label': 'Demo tournament' });
    const opts = h('div', { class: 'dsh-demo-opts' });
    const fill = () => opts.replaceChildren(...(demo ? [
      segmented(DEMO_FORMATS, demo.format, v => setDemo({ ...demo, format: v }), 'Demo format'),
      segmented(DEMO_STATES, demo.state, v => setDemo({ ...demo, state: v }), 'Demo state')] : []));
    sw.addEventListener('change', () => { setDemo(sw.checked ? demo || { format: 'single_ko', state: 'running' } : null); fill(); });
    fill();
    popover(demoBtn, h('div', { class: 'dsh-demo' }, h('label', { class: 'stu-switch-row' }, sw, 'Demo tournament in the preview'), opts));
  });
  demoRefresh();

  // fresh: other settings from the server; a field being typed in is kept otherwise
  const refresh = (fresh = false) => {
    const focused = document.activeElement;
    if (!fresh && panel.contains(focused) && focused.matches('input[type=text], textarea')) return;
    const fk = host.contains(focused) ? focused.dataset?.fk : null;
    below.replaceChildren(rotationGroup(), alwaysGroup());
    panel.replaceChildren(screenGroup(),
      // The look: the same on Studio, Dashboard and Overlay, or the TVs' own
      cfgGroup('Look', lookPicker({ page: 'dashboard', onPick: v => { Object.assign(S, v.dashboard); draft(); } })),
      tickerGroup(S, change, TICKER_ITEMS, 'One per line\nBar open until 2 am'), eventGroup());
    // The rebuilt control keeps the keyboard focus
    if (fk) host.querySelector(`[data-fk="${fk}"]`)?.focus({ preventScroll: true });
  };

  host.replaceChildren(
    tvTop('Tournament', bar, saveMark(), tvButton()),
    h('div', { class: 'stu-body' },
      h('div', { class: 'stu-left' },
        h('div', { class: 'stu-screen' }, frame, safeEl, demoBtn),
        h('div', { class: 'dsh-now' }, h('span', { class: 'stu-h', title: 'Holds one scene on every TV until it is set back to the rotation' }, 'On all TVs now'), holdSeg),
        below,
        dots),
      panel));
  return { frame, dots, bar, refresh, demoRefresh, safeFrame };
}

async function renderDashboard() {
  const host = $('dashboardPage');
  try {
    const [fresh] = await Promise.all([api('/api/dashboard'), loadStudio()]);
    if (S) Object.assign(S, fresh, pending); else S = fresh;
    page ||= build(host);
    page.frame.setAttribute('src', previewSrc());
    page.refresh(true);
    page.dots.refresh();
    page.bar.refresh();
    clearInterval(statusTimer);
    statusTimer = setInterval(page.dots.refresh, STATUS_MS);
  } catch (err) {
    toast.error(`Could not load the Tournament page: ${err.message}`);
  }
}

function leaveDashboard() {
  if (!page) return;
  clearInterval(statusTimer);
  page.frame.setAttribute('src', 'about:blank');
  flush();
  document.querySelector('.stu-pop')?.remove();
}

export function initDashboard() {
  window.renderDashboard = renderDashboard;
  window.leaveDashboard = leaveDashboard;
}
