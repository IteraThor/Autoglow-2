// AutoGlow 2 - Studio: the building blocks of the Studio steps. Each builder returns an element bound to
// the live settings; edits go through change(), which saves them by itself.

import { api } from '../core/api.js';
import { h } from '../core/dom.js';
import { toast } from '../core/toast.js';
import * as core from './studio-core.js';
import { change, focusText, icon, THEMES, themeSwatch } from './studio-core.js';

const S = () => core.settings;

// The top row of every TV page: its name, then what the pages share (event preset, save mark, TV button)
export const tvTop = (title, ...shared) => h('div', { class: 'stu-top' },
  h('h1', { class: 'page-title' }, title),
  h('div', { class: 'stu-shared' }, ...shared));

// --- Segmented control with a sliding pill ---------------------------------------------------------
export function segmented(options, value, onPick, label = '') {
  const pill = h('span', { class: 'stu-seg-pill' });
  const root = h('div', { class: 'stu-seg', role: 'radiogroup', 'aria-label': label }, pill);
  const buttons = options.map(o => h('button', { type: 'button', role: 'radio', 'data-value': o.value, title: o.title || '', 'data-fk': label ? `seg-${label}-${o.value}` : null },
    o.icon ? icon(o.icon, 16) : null, o.label ?? null));
  root.append(...buttons);
  const set = v => {
    buttons.forEach(b => { const on = b.dataset.value === String(v); b.classList.toggle('is-on', on); b.setAttribute('aria-checked', String(on)); });
    const b = buttons.find(x => x.classList.contains('is-on'));
    if (b) requestAnimationFrame(() => { pill.style.left = `${b.offsetLeft}px`; pill.style.width = `${b.offsetWidth}px`; });
  };
  buttons.forEach(b => b.addEventListener('click', () => { set(b.dataset.value); onPick(b.dataset.value); }));
  set(value);
  new ResizeObserver(() => set(root.querySelector('.is-on')?.dataset.value)).observe(root);
  return root;
}

// --- Settings as a list -----------------------------------------------------------------------------
// Every row says what is set now, with its picture; a click opens its choices right under it, one row at a
// time. On/off settings are switches in the same list. Styles: "Settings as a list" in web/css/studio.css.
export const cfgGroup = (title, ...rows) => h('section', { class: 'cfg' }, title ? h('h2', { class: 'cfg-title' }, title) : null, h('div', { class: 'cfg-list' }, ...rows));

let openRow = '';   // the open row's key, kept while the page rebuilds the list after a change
/** now: what the closed row shows; body: what opens under it; off: why it can't be set right now */
export function cfgRow(label, key, now, body, off = '') {
  const head = h('button', { type: 'button', class: 'cfg-head', disabled: !!off, 'data-fk': `row-${key}` },
    h('span', { class: 'cfg-label' }, label), h('span', { class: 'cfg-now' }, ...(off ? [off] : now)), icon('chevron', 16));
  const under = h('div', { class: 'cfg-body' }, body);
  const row = h('div', { class: 'cfg-row' }, head, under);
  row.setOpen = on => { row.classList.toggle('is-open', on); head.setAttribute('aria-expanded', String(on)); under.hidden = !on; };
  row.setOpen(openRow === key && !off);
  head.addEventListener('click', () => {
    const on = !row.classList.contains('is-open');
    row.closest('.stu-page, .dsh-page')?.querySelectorAll('.cfg-row.is-open').forEach(r => r.setOpen(false));
    openRow = on ? key : '';
    row.setOpen(on);
  });
  return row;
}
/** One of several, as tiles: [value, name, icon name or picture (none: only the name), note] */
export function pickRow(label, key, options, value, set, off = '') {
  const cur = options.find(o => o[0] === value) || options[0];
  const pic = p => (typeof p === 'string' ? icon(p, 20) : p ? p.cloneNode(true) : null);
  return cfgRow(label, key, [pic(cur[2]), cur[1]], h('div', { class: 'stu-tiles', role: 'group', 'aria-label': label }, ...options.map(([v, name, p, note]) => {
    const on = v === cur[0];
    const b = h('button', { type: 'button', class: `stu-tile${on ? ' is-on' : ''}`, 'aria-pressed': String(on), title: note || name, 'data-fk': `${key}-${v}` }, pic(p), h('span', {}, name));
    b.addEventListener('click', () => set(v));
    return b;
  })), off);
}
/** A setting that is always open: a slider, a field, a few words to choose from */
export const cfgLine = (label, ...controls) => h('div', { class: 'cfg-line' }, h('span', { class: 'cfg-label' }, label), ...controls);
/** On or off. onName: the name is a button of its own (it picks the part in the preview); extra: controls before the switch */
export function switchLine(label, key, ico, note, on, toggle, { onName = null, picked = false, mark = null, extra = [] } = {}) {
  const sw = h('input', { type: 'checkbox', class: 'stu-switch', checked: on, 'aria-label': label, 'data-fk': `sw-${key}` });
  const name = h(onName ? 'button' : 'span', { class: 'cfg-name', type: onName ? 'button' : null, 'aria-pressed': onName ? String(picked) : null, 'data-fk': onName ? `name-${key}` : null }, icon(ico, 18), label, mark);
  if (onName) name.addEventListener('click', onName);
  const row = h(onName ? 'div' : 'label', { class: `cfg-switch${picked ? ' is-picked' : ''}${on ? '' : ' is-off'}`, title: note }, name, ...extra, sw);
  sw.addEventListener('change', () => { row.classList.toggle('is-off', !sw.checked); toggle(sw.checked); });
  return row;
}
/** A row that leads to another place: now says what is set there */
export function linkRow(label, key, now, open) {
  const b = h('button', { type: 'button', class: 'cfg-head', 'data-fk': `row-${key}` }, h('span', { class: 'cfg-label' }, label), h('span', { class: 'cfg-now' }, ...now), icon('right', 16));
  b.addEventListener('click', open);
  return h('div', { class: 'cfg-row' }, b);
}
/** − value + : [icon, name, what it does (nothing: it can't)] on both sides; no value: only the two buttons */
export function stepper(label, value, key, less, more) {
  const btn = ([ico, name, fn]) => {
    const b = h('button', { type: 'button', 'aria-label': name, title: name, disabled: !fn, 'data-fk': `${key}-${ico}` }, icon(ico, 16));
    if (fn) b.addEventListener('click', fn);
    return b;
  };
  return h('div', { class: 'cfg-step', role: 'group', 'aria-label': label }, btn(less), value == null ? null : h('output', {}, value), btn(more));
}
/** A text field; empty = the wording in the placeholder */
export function fieldLine(label, key, value, placeholder, max, set) {
  const input = h('input', { type: 'text', class: 'stu-input', value: value || '', placeholder, maxlength: max, 'aria-label': label, 'data-fk': `field-${key}` });
  input.addEventListener('input', () => set(input.value));
  return cfgLine(label, input);
}

// --- The same on Tournament and Club Stats: S are the page's settings, change() keeps an edit ----------
/** Text size, margin and calm. notes: what large and calm do on this page's TVs */
export function screenRows(S, change, safeFrame, notes) {
  const aa = big => h('b', { class: `cfg-aa${big ? ' is-large' : ''}` }, 'Aa');
  const safe = h('input', { type: 'range', min: 0, max: 5, step: 1, value: S.safe, class: 'dsh-range', 'aria-label': 'Safe-area margin', 'data-fk': 'safe' });
  const val = h('span', { class: 'dsh-val' }, `${S.safe} %`);
  safe.addEventListener('input', () => { val.textContent = `${safe.value} %`; safeFrame(Number(safe.value)); });
  safe.addEventListener('change', () => change({ safe: Number(safe.value) }));
  safe.addEventListener('pointerdown', () => safeFrame(Number(safe.value)));
  const margin = cfgLine('Edge margin', safe, val);
  margin.title = 'A margin for TVs that cut off the edges';
  return [
    pickRow('Text size', 'text', [['normal', 'Normal', aa(false), 'Normal text'], ['large', 'Large', aa(true), notes.large]], S.text || 'normal', v => change({ text: v })),
    margin,
    switchLine('Calm', 'calm', 'waves', notes.calm, S.calm !== false, on => change({ calm: on }))
  ];
}
/** items: [key, name, icon, what it tells]; hint: the example in the empty field */
export function tickerGroup(S, change, items, hint) {
  const on = S.ticker !== false;
  const text = h('textarea', { class: 'stu-input dsh-text', rows: 2, maxlength: 300, placeholder: hint, 'aria-label': 'Own messages, one per line', 'data-fk': 'ticker-text' }, S.ticker_text || '');
  text.addEventListener('input', () => change({ ticker_text: text.value }));
  return cfgGroup('Ticker',
    switchLine('Ticker', 'ticker', 'ticker', 'Highlights running along the bottom of every TV', on, v => change({ ticker: v })),
    // What the ticker has to set shows while it runs
    on && h('div', { class: 'cfg-switches' }, ...items.map(([key, name, ico, note]) =>
      switchLine(name, `tk-${key}`, ico, note, S.ticker_items?.[key] !== false, v => change({ ticker_items: { ...S.ticker_items, [key]: v } })))),
    on && cfgLine('Speed', segmented([{ value: 'slow', label: 'Slow' }, { value: 'normal', label: 'Normal' }, { value: 'fast', label: 'Fast' }], S.ticker_speed || 'normal', v => change({ ticker_speed: v }), 'Ticker speed')),
    on && cfgLine('Own messages', text));
}

// --- Look: theme swatches and accent colours --------------------------------------------------------
// The same picker on the Studio, Dashboard, Overlay and Club Stats pages (/api/look, src/look.rs). The
// switch on top: the same look on all four (a change here changes the others), or this page's own. onPick gets
// every page's look after a change, for the page's own preview.
const ACCENTS = ['#1fa34a', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#ef4444', '#f97316', '#eab308'];
let lookState = null;   // { sync, studio: {theme, accent}, dashboard: {…}, overlay: {…} } as the server has it

export function lookPicker({ page = 'studio', onPick = null } = {}) {
  const root = h('div', { class: 'cfg-part' });
  const send = async body => {
    const mine = lookState[page];
    if (body.theme) mine.theme = body.theme;
    if (body.accent) mine.accent = body.accent;
    if ('sync' in body) lookState.sync = body.sync;
    render();
    try {
      lookState = await api('/api/look', { body: { page, ...body } });
    } catch (err) {
      toast.error(err.message);
    }
    render();
    // The Studio's own look and the switch: its preview and other open pages show them at once
    core.showDraft({ theme: lookState.studio.theme, accent: lookState.studio.accent, look_sync: lookState.sync });
    onPick?.(lookState);
  };
  const render = () => {
    if (!lookState) return;
    const mine = lookState[page];
    const accent = mine.accent || '#3b82f6';
    const custom = h('input', { type: 'color', value: accent, 'aria-label': 'Own colour' });
    custom.addEventListener('change', () => send({ accent: custom.value }));
    const accents = h('div', { class: 'stu-accents' }, ...ACCENTS.map(c => {
      const b = h('button', { type: 'button', class: `stu-accent${mine.accent.toLowerCase() === c ? ' is-on' : ''}`, style: `background:${c}`, 'aria-label': `Accent ${c}` });
      b.addEventListener('click', () => send({ accent: c }));
      return b;
    }), h('label', { class: `stu-accent stu-accent-custom${mine.accent && !ACCENTS.includes(mine.accent.toLowerCase()) ? ' is-on' : ''}`, title: 'Own colour' }, custom));
    const fk = root.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
    root.replaceChildren(
      pickRow('Look', 'look', THEMES.map(t => [t.id, t.name, themeSwatch(t, accent)]), mine.theme, v => send({ theme: v })),
      cfgRow('Accent colour', 'accent', [h('i', { class: 'cfg-dot', style: `background:${accent}` })], accents),
      switchLine('Same look on Studio, Tournament, Overlay and Club Stats', 'look-sync', 'palette', 'On: a change here changes the Studio, Tournament, Overlay and Club Stats pages. Off: each page keeps its own look.', lookState.sync, on => send({ sync: on })));
    if (fk) root.querySelector(`[data-fk="${fk}"]`)?.focus();
  };
  render();
  api('/api/look').then(v => { lookState = v; render(); }).catch(err => toast.error(err.message));
  return root;
}

// --- Camera layout as little pictures; Auto = board while throwing, split at takeout -----------------
const LAYOUTS = {
  auto: { label: 'Auto', title: 'Board while throwing, split while the darts are pulled', boxes: [['10%', '20%', '35%', '60%'], ['55%', '20%', '35%', '60%']] },
  split: { label: 'Split', title: 'Board and player side by side', boxes: [['4%', '8%', '44%', '84%'], ['52%', '8%', '44%', '84%']] },
  board: { label: 'Board', title: 'Board full screen, player small', boxes: [['4%', '8%', '92%', '84%'], ['66%', '54%', '28%', '34%']] },
  player: { label: 'Player', title: 'Player full screen, board small', boxes: [['4%', '8%', '92%', '84%'], ['66%', '54%', '28%', '34%']] }
};

// A camera slot in use (same rule as the output, web/studio/js/cameras.js)
const hasCamera = cam => !!cam && (((cam.kind === 'server' || cam.kind === 'device') && !!cam.device_id) || (cam.kind === 'url' && !!cam.url));

export function layoutRow() {
  const root = h('div', { class: 'cfg-part' });
  const render = () => {
    // One camera fills the screen and none shows the overlays on the background: no layout to pick
    const used = ['board', 'player'].filter(k => hasCamera(S().cameras?.[k]));
    const off = used.length === 2 ? '' : used.length ? `Only the ${used[0]} camera: it fills the screen.` : 'No camera: the graphics show on the Studio background.';
    root.replaceChildren(pickRow('Cameras', 'layout', Object.entries(LAYOUTS).map(([id, l]) =>
      [id, l.label, h('span', { class: 'stu-layout-pic' }, l.boxes.map(([left, top, w, hh]) => h('span', { style: `left:${left};top:${top};width:${w};height:${hh}` }))), l.title]),
    S().auto_direct ? 'auto' : S().layout, id => {
      change(id === 'auto' ? { auto_direct: true } : { auto_direct: false, layout: id });
      render();
      root.querySelector(`[data-fk="layout-${id}"]`)?.focus();
    }, off));
  };
  render();
  return root;
}

// --- Texts ----------------------------------------------------------------------------------------
// The event title and subtitle are settings of their own; the other texts are overrides (empty = default)
const EVENT_GROUP = { name: 'Event', toggle: null, items: [{ key: 'event_title', label: 'Event title', setting: 'title' }, { key: 'event_subtitle', label: 'Subtitle (e.g. Final, Round 3)', setting: 'subtitle' }] };

const textGroups = names => {
  const all = [EVENT_GROUP, ...(S().text_groups || [])];
  return names.map(n => all.find(g => g.name === n)).filter(Boolean);
};

// The texts with these keys, as the editor lists them (the event title and subtitle included)
export function textItems(keys) {
  const all = [EVENT_GROUP, ...(S().text_groups || [])].flatMap(g => g.items);
  return keys.map(k => all.find(i => i.key === k)).filter(Boolean);
}

// One text: an eye that hides it on the screens, then its field (empty = the default wording).
// labelled: the label above it (the field on its own, opened from the preview). onLeave: called when
// no text field has focus any more.
export function textRow(item, { onLeave = () => focusText(null), labelled = false } = {}) {
  const defaults = S().text_defaults || {};
  const hidden = () => new Set(S().hidden_texts || []);
  const value = item.setting ? S()[item.setting] : (S().texts?.[item.key] || '');
  const input = h('input', { type: 'text', maxlength: 80, value: value || '', placeholder: defaults[item.key] || item.label, 'aria-label': item.label, title: item.label });
  input.dataset.key = item.key;
  const isHidden = hidden().has(item.key);
  const eye = h('button', { type: 'button', class: 'stu-eye', title: 'Show or hide on the screens', 'aria-label': `Show ${item.label}`, 'aria-pressed': String(!isHidden) }, icon(isHidden ? 'eyeOff' : 'eye', 16));
  const row = h('div', { class: `stu-trow${isHidden ? ' is-hidden' : ''}` }, eye, input);
  row.dataset.key = item.key;
  // The same text may be open twice (the preview's field and the list): both follow
  const twins = () => [...document.querySelectorAll(`.stu-trow[data-key="${item.key}"]`)].filter(r => r !== row);
  input.addEventListener('focus', () => focusText(item.key, item.label));
  input.addEventListener('blur', () => setTimeout(() => { if (!document.activeElement?.closest?.('.stu-trow')) onLeave(); }, 200));
  input.addEventListener('input', () => {
    if (item.setting) change({ [item.setting]: input.value.trim() });
    else {
      const texts = { ...(S().texts || {}) };
      if (input.value.trim()) texts[item.key] = input.value.trim(); else delete texts[item.key];
      change({ texts });
    }
    twins().forEach(r => { r.querySelector('input').value = input.value; });
  });
  const showEye = (r, off) => {
    r.classList.toggle('is-hidden', off);
    const e = r.querySelector('.stu-eye');
    e.replaceChildren(icon(off ? 'eyeOff' : 'eye', 16));
    e.setAttribute('aria-pressed', String(!off));
  };
  eye.addEventListener('click', () => {
    const set = hidden();
    const nowHidden = !set.has(item.key);
    if (nowHidden) set.add(item.key); else set.delete(item.key);
    change({ hidden_texts: [...set] });
    [row, ...twins()].forEach(r => showEye(r, nowHidden));
  });
  return labelled ? h('label', { class: 'stu-tfield' }, h('span', {}, item.label), row) : row;
}

// One folding group per overlay part: a field per text with an eye that hides it; toggles: the part's
// own switch on top (off where the step shows the parts as tiles).
export function textsEditor(names, { onLeave = () => focusText(null), toggles = true } = {}) {
  const root = h('div', { class: 'stu-texts' });
  const groups = textGroups(names);
  const inputs = [];
  root.append(...groups.map((g, i) => {
    const t = toggles ? g.toggle : null;
    const sw = t ? h('input', { type: 'checkbox', class: 'stu-switch', checked: S()[t.key] !== false, title: t.label, 'aria-label': `${g.name}: ${t.label}` }) : null;
    const node = h('details', { class: 'stu-tgroup', open: groups.length <= 2 || i === 0 },
      h('summary', {}, icon('play', 12), h('span', { class: 'stu-tgroup-name' }, g.name),
        g.items.length ? h('span', { class: 'stu-tgroup-n' }, String(g.items.length)) : null, sw));
    node.querySelector('summary .stu-icon').classList.add('stu-chev');
    if (g.where) node.title = `Shown: ${g.where}`;
    if (sw) {
      sw.addEventListener('click', e => e.stopPropagation());
      const sync = () => node.classList.toggle('is-off', t.show && !sw.checked);
      sw.addEventListener('change', () => { change({ [t.key]: sw.checked }); sync(); });
      sync();
    }
    if (g.items.length) {
      node.append(h('div', { class: 'stu-trows' }, g.items.map(item => {
        const row = textRow(item, { onLeave });
        inputs.push(row.querySelector('input'));
        return row;
      })));
    }
    return node;
  }).filter(node => toggles || node.querySelector('.stu-trow')));
  // Back to the default wording of these groups' texts (the event title and subtitle stay)
  const overrides = inputs.filter(i => !EVENT_GROUP.items.some(e => e.key === i.dataset.key));
  if (overrides.length) {
    const reset = h('button', { type: 'button', class: 'stu-link' }, icon('reset', 14), 'Default wording');
    reset.addEventListener('click', () => {
      const texts = { ...(S().texts || {}) };
      overrides.forEach(i => { delete texts[i.dataset.key]; i.value = ''; });
      change({ texts });
    });
    root.append(h('div', { class: 'stu-texts-foot' }, reset));
  }
  return root;
}

// The number of texts in these groups
export const textCount = names => textGroups(names).reduce((n, g) => n + g.items.length, 0);

// --- Parts of the overlay, on or off ----------------------------------------------------------------
// id: [label, setting, icon, what it is]
const PARTS = {
  overlay: ['Overlay', 'show_overlay', 'layers', 'Scoreboard and graphics. Off: only the cameras'],
  player_card: ['Player card', 'show_player_card', 'user', 'Pictures and averages of the players'],
  visit: ['Darts', 'show_checkout', 'list', 'The darts of the visit, the checkout hint and the 9-darter alert'],
  dartboard: ['Mini board', 'show_dartboard', 'target', 'A small dartboard with where the darts landed'],
  intro: ['Intro', 'show_intro', 'swords', 'The versus intro when a match starts'],
  blur: ['Camera behind', 'idle_blur', 'blur', 'The board camera, blurred, behind the idle screen']
};

export const partSwitches = ids => h('div', { class: ids.length > 1 ? 'cfg-switches' : 'cfg-part' }, ids.map(id => {
  const [label, key, ico, note] = PARTS[id];
  return switchLine(label, `part-${id}`, ico, note, S()[key] !== false, on => change({ [key]: on }));
}));

// A small (i) that opens a longer explanation in a popover
export function infoTip(...content) {
  const b = h('button', { type: 'button', class: 'stu-info', 'data-pop': '', 'aria-label': 'More about this', title: 'More about this' }, icon('info', 14));
  b.addEventListener('click', e => {
    e.preventDefault();
    popover(b, h('div', { class: 'stu-info-text' }, ...content));
  });
  return b;
}

// --- Readiness dots; a missing one pulses and opens its fix ----------------------------------------
let pop = null;
const closePop = () => { pop?.remove(); pop = null; };
export const closePopover = closePop;
// The path as it was when clicked: a button inside the popover that rebuilds it is still inside
document.addEventListener('click', e => { if (pop && !e.composedPath().includes(pop) && !e.target.closest('[data-pop]')) closePop(); });
addEventListener('keydown', e => { if (e.key === 'Escape') closePop(); });
// It sits where its button was: scrolling the page closes it
addEventListener('scroll', e => { if (pop && !pop.contains(e.target)) closePop(); }, true);

// A small popover under an element (the readiness fixes, the TV address)
export function popover(anchor, ...content) {
  const wasOpen = pop?.anchor === anchor;
  closePop();
  if (wasOpen) return;
  const r = anchor.getBoundingClientRect();
  pop = h('div', { class: 'stu-pop', role: 'dialog' }, ...content);
  pop.anchor = anchor;
  pop.style.top = `${r.bottom + 6}px`;
  document.body.append(pop);
  // Keep it inside the window
  pop.style.left = `${Math.max(8, Math.min(r.left, innerWidth - pop.offsetWidth - 8))}px`;
}

// refresh() reads the status; onState gets the game state too (the Up next step lists its players)
export function statusDots(onState = null) {
  const root = h('div', { class: 'stu-dots', 'aria-live': 'polite' });
  root.refresh = async () => {
    try {
      const { state, checks } = await core.readStatus();
      onState?.(state);
      // Rebuilt only when something changed, so a dot keeps hover and focus
      const key = JSON.stringify(checks);
      if (root.dataset.key === key) return;
      root.dataset.key = key;
      root.replaceChildren(...checks.map(c => {
        const todo = !c.ok && !c.wait;
        const dot = h(todo ? 'button' : 'span', { class: 'stu-dot', 'data-state': c.ok ? 'done' : c.wait ? 'wait' : 'todo', title: c.detail, 'data-pop': '' },
          h('i'), h('span', {}, c.label));
        if (todo) dot.addEventListener('click', () => {
          const fix = c.action === 'start'
            ? h('button', { type: 'button', class: 'stu-btn is-primary', onclick: async () => { closePop(); await core.startAutodarts(); root.refresh(); } }, 'Start Autodarts')
            : c.id === 'tab' ? h('a', { class: 'stu-btn', href: 'https://play.autodarts.com/', target: '_blank', rel: 'noopener' }, icon('external', 14), 'Open') : null;
          popover(dot, h('span', {}, c.detail), fix);
        });
        return dot;
      }));
    } catch {
      // Shown again on the next refresh
    }
  };
  return root;
}
