// AutoGlow 2 - Flow Matrix page (/lighting/flow)
// The controllers sit in a bar on top, each GPIO output with its segments. Clicking a segment edits what it plays:
// a simple chart of how its lights follow a match. Clicking any part of the chart opens one panel with everything
// needed to change it. Every segment has its own look (a profile only it plays): Copy takes another segment's look
// or sends this one to others, Presets starts from a built-in or saved look. A status line says what is off or
// missing. Edits are a draft until saved.

import { api } from '../core/api.js';
import { h, placePopup, num } from '../core/dom.js';
import { toast } from '../core/toast.js';
import { blendFlow, renderFlowFrame } from './flow-looks.js';
import { loadEffects, wledEffectPicker } from './idle-lighting.js';

const STRIP_LEDS = 48;
const SPEEDS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];
const LIGHTING_PANE = 'tab-simulator';

const STEP_HELP = {
  bull_off: 'Plays while players throw for the bull to decide who starts.',
  game_start: 'A short intro when the match begins. The first turn waits for it.',
  turn: 'Shows whose turn it is in that player\'s colour. Every match comes back to this look.',
  takeout: 'Shows once the turn is over, while the board waits for the darts to be pulled.',
  takeout_in_progress: 'Shows while a hand is at the board pulling the darts, until the next turn starts.',
  leg_won: 'Celebrates a won leg in the winner\'s colour. The next leg waits for it.',
  match_won: 'The finale. Afterwards the lights go back to waiting.'
};

const OFF_TEXT = {
  bull_off: 'the waiting lights stay on during the bull-off',
  game_start: 'the first turn comes in straight away',
  takeout: 'the lights change straight to the next player',
  takeout_in_progress: 'the pulling darts look stays while the darts are pulled',
  leg_won: 'the next leg starts straight away',
  match_won: 'the lights go back to waiting when the match ends'
};

// A transition is chosen by key: "turn" (the usual way in) or "turn<game_start" (Player 1 coming in from Game starts,
// with a transition of its own once edited)
const edgeKey = e => (e.src ? `${e.step}<${e.src}` : e.step);
const trOf = key => { const [id, src] = key.split('<'); const st = page.draft.steps[id]; return (src && st.from?.[src]) || st.transition; };
const stepOfKey = key => key.split('<')[0];
const beforeOf = key => key.split('<')[1] || BEFORE[key];

// The step that is usually showing before a step comes in (for transition previews)
const BEFORE = { bull_off: null, game_start: 'bull_off', turn: 'takeout', takeout: 'turn', takeout_in_progress: 'takeout', leg_won: 'turn', match_won: 'turn' };

const OPTION_LABELS = {
  pulses: ['Pulses', { 1: '1', 2: '2', 3: '3' }],
  tail: ['Tail', { short: 'Short', long: 'Long' }],
  comets: ['Comets', { 1: 'One', 2: 'Two' }],
  palette: ['Colours', { vivid: 'Vivid', soft: 'Soft' }],
  amount: ['Amount', { few: 'Few', some: 'Some', many: 'Many' }],
  waves: ['Waves', { 1: '1', 2: '2', 3: '3' }],
  edges: ['Edges', { soft: 'Soft', sharp: 'Sharp' }]
};

const USES_BACKGROUND = new Set(['breathe', 'flash', 'chase', 'sparkle', 'wave', 'meteors', 'fireworks', 'confetti', 'ripple', 'fire', 'lava', 'lightning', 'glitch', 'pendulum', 'moire']);
const NO_COLOUR = new Set(['rainbow', 'aurora', 'plasma', 'kaleido']);
const CAN_REVERSE = new Set(['chase', 'rainbow', 'wave', 'meteors', 'fire']);
const PLAYER_STEPS = new Set(['takeout', 'takeout_in_progress', 'leg_won', 'match_won']);

const page = {
  root: null,
  overview: null,
  name: null,
  saved: null,
  draft: null,
  selected: { kind: 'step', id: 'turn' },
  seg: null,       // the selected segment ("ip|id")
  menu: null,      // the open Copy or Presets menu: { kind: 'copy', tab, to } or { kind: 'presets', naming, err }
  live: null,
  liveHit: null,
  loading: false
};

// --- helpers -----------------------------------------------------------------

const clone = v => JSON.parse(JSON.stringify(v));
const isDirty = () => !!page.draft && JSON.stringify(page.draft) !== page.saved;
const hex = c => '#' + (c || [0, 0, 0]).map(v => Math.max(0, Math.min(255, v | 0)).toString(16).padStart(2, '0')).join('');
const fromHex = s => [1, 3, 5].map(i => parseInt(String(s).slice(i, i + 2), 16) || 0);
const stepMeta = id => page.overview.steps.find(s => s.id === id);
const hitMeta = id => page.overview.hits.find(s => s.id === id);
const effectMeta = id => page.overview.catalog.effects.find(e => e.id === id);
const transitionLabel = id => page.overview.catalog.transitions.find(t => t.id === id)?.label || 'Fade';
const speedIndex = s => SPEEDS.reduce((best, v, i) => (Math.abs(v - s) < Math.abs(SPEEDS[best] - s) ? i : best), 3);
const seconds = s => `${num(Number(s), s < 10 ? 1 : 0)} s`;

function playerColour(i = 0) {
  return page.draft.players[i % page.draft.players.length].color;
}

// The effect as it plays: player colour filled in (player 1 stands in for "the current player")
function resolved(effect, forcePlayer = false, player = 0) {
  const usePlayer = forcePlayer || effect.options?.colour_from === 'player';
  return usePlayer ? { ...effect, color_primary: playerColour(player) } : effect;
}

function stepLook(id) {
  const step = page.draft.steps[id];
  return resolved(step.effect, id === 'turn');
}

// The selected segment is a straight strip with two ends (set on its controller's page); otherwise a loop
const isLine = () => currentSeg()?.shape === 'line';

// What the two directions are called: it depends on the shape, and on whether the look runs along the strip
// or comes in from two sides
function directionLabels(twoSided) {
  if (twoSided) return isLine() ? { false: 'From the middle', true: 'From the ends' } : { false: 'From the start point', true: 'From the far side' };
  return isLine() ? { false: 'From the start', true: 'From the end' } : { false: 'Clockwise', true: 'Anticlockwise' };
}

function allSegments() {
  return page.overview.lights.flatMap(dev => dev.segments.filter(s => !s.light_strip && s.shape !== 'matrix').map(s => ({ ...s, ip: dev.ip, controller: dev.name })));
}

// --- the selected segment ----------------------------------------------------

const SEG_KEY = 'autoglow_lighting_segment';
const segKey = s => `${s.ip}|${s.id ?? ''}`;

// Settings › Offline controllers in Lighting (per browser)
function showOffline() {
  try { return localStorage.getItem('autoglow_show_offline') === 'show'; } catch (err) { return false; }
}

// Offline until the overview says otherwise (only GET /api/flow/overview checks)
const isOnline = ip => page.overview.online?.[ip] !== false;

function currentSeg() {
  const segs = allSegments();
  return segs.find(s => segKey(s) === page.seg) || segs.find(s => isOnline(s.ip)) || segs[0] || null;
}

function rememberSeg(key) {
  page.seg = key;
  try { localStorage.setItem(SEG_KEY, key); } catch (err) { /* private window: the choice lasts this visit */ }
}

function savedSeg() {
  try { return localStorage.getItem(SEG_KEY); } catch (err) { return null; }
}

// --- mini LED strips ---------------------------------------------------------

const strips = new Map();
let stripLoop = null;

// ring: the selected segment is a loop, so the picture is a circle of LEDs (start at the top, clockwise) instead of a bar
function strip(getFrame, { leds = STRIP_LEDS, cls = 'fm-strip', ring = false } = {}) {
  ring = ring && !isLine();
  const canvas = ring
    ? h('canvas', { class: `${cls} fm-ring`, width: 160, height: 160, 'aria-hidden': 'true' })
    : h('canvas', { class: cls, width: leds * 6, height: 10, 'aria-hidden': 'true' });
  strips.set(canvas, { getFrame, leds, ring, born: performance.now() });
  if (!stripLoop) stripLoop = requestAnimationFrame(drawStrips);
  return canvas;
}

function drawRing(ctx, size, frame, leds) {
  const c = size / 2;
  const r = c - 10;
  const dot = Math.max(2, Math.min(9, (Math.PI * 2 * r) / leds * 0.38));
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = '#0b0c0f';
  ctx.beginPath();
  ctx.arc(c, c, c - 1, 0, Math.PI * 2);
  ctx.fill();
  for (let i = 0; i < leds; i++) {
    const a = -Math.PI / 2 + (Math.PI * 2 * (i + 0.5)) / leds;
    ctx.fillStyle = `rgb(${frame[i * 3]},${frame[i * 3 + 1]},${frame[i * 3 + 2]})`;
    ctx.beginPath();
    ctx.arc(c + r * Math.cos(a), c + r * Math.sin(a), dot, 0, Math.PI * 2);
    ctx.fill();
  }
}

function drawStrips(now) {
  stripLoop = null;
  const pane = document.getElementById(LIGHTING_PANE);
  if (!pane?.classList.contains('active') || document.hidden) {
    setTimeout(() => { if (!stripLoop) stripLoop = requestAnimationFrame(drawStrips); }, 500);
    return;
  }
  for (const [canvas, s] of strips) {
    if (!canvas.isConnected) { strips.delete(canvas); continue; }
    const t = (now - s.born) / 1000;
    let frame;
    try { frame = s.getFrame(t, s.leds); } catch (err) { continue; }
    const ctx = canvas.getContext('2d');
    if (s.ring) { drawRing(ctx, canvas.width, frame, s.leds); continue; }
    const w = canvas.width / s.leds;
    ctx.fillStyle = '#0b0c0f';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    for (let i = 0; i < s.leds; i++) {
      ctx.fillStyle = `rgb(${frame[i * 3]},${frame[i * 3 + 1]},${frame[i * 3 + 2]})`;
      ctx.fillRect(i * w + 0.5, 1, w - 1, canvas.height - 2);
    }
  }
  if (strips.size) stripLoop = requestAnimationFrame(drawStrips);
}

// A timed look replays with a short pause, so the whole effect is visible
function loopTime(t, effect) {
  const d = Number(effect.duration) || 0;
  return d > 0 ? t % (d + 0.8) : t;
}

function lookFrame(effect) {
  return (t, n) => renderFlowFrame(effect, loopTime(t, effect), n, isLine());
}

function stepFrame(id) {
  return (t, n) => {
    const step = page.draft?.steps[id];
    if (!step) return new Uint8ClampedArray(n * 3);
    if (!step.effect.enabled) return new Uint8ClampedArray(n * 3);
    const eff = stepLook(id);
    return renderFlowFrame(eff, loopTime(t, eff), n, isLine());
  };
}

// Transition preview loops: the look before for 2 s, the transition, the look after for 2 s
const HOLD = 2;
function transitionFrame(id) {
  return (t, n) => {
    const tr = trOf(id);
    const sid = stepOfKey(id);
    const prev = beforeOf(id);
    const before = prev && page.draft.steps[prev].effect.enabled ? stepLook(prev) : null;
    const dur = tr.style === 'instant' ? 0 : tr.duration;
    const cycle = HOLD + dur + HOLD;
    const u = t % cycle;
    const a = before ? renderFlowFrame(before, u, n, isLine()) : new Uint8ClampedArray(n * 3);
    const b = renderFlowFrame(stepLook(sid), Math.max(0, u - HOLD), n, isLine());
    if (u < HOLD) return a;
    if (dur <= 0 || u >= HOLD + dur) return b;
    return blendFlow(a, b, (u - HOLD) / dur, tr.style, tr.accent_color || null, !!tr.reverse, isLine());
  };
}

// Pictures with some structure, so transitions that move, split or distort a picture can be told apart in a preview
function stripes(n, colour, dark, shift = 0) {
  const out = new Uint8ClampedArray(n * 3);
  const band = Math.max(2, Math.round(n / 8));
  for (let i = 0; i < n; i++) out.set((Math.floor(i / band) + shift) % 2 ? dark : colour, i * 3);
  return out;
}

function styleFrame(style, id) {
  return (t, n) => {
    const tr = trOf(id);
    const dur = style === 'instant' ? 0 : Math.max(0.3, tr.duration);
    const cycle = 0.5 + dur + 0.7;
    const u = t % cycle;
    const a = stripes(n, [235, 235, 235], [40, 40, 40]);
    let b = renderFlowFrame(stepLook(stepOfKey(id)), 0, n, isLine());
    // A look of one flat colour gets stripes of it, or a move would have nothing to show
    let flat = true;
    for (let i = 3; i < b.length && flat; i++) flat = b[i] === b[i % 3];
    if (flat) b = stripes(n, [b[0], b[1], b[2]], [Math.round(b[0] * 0.2), Math.round(b[1] * 0.2), Math.round(b[2] * 0.2)], 1);
    if (u < 0.5) return a;
    if (dur <= 0 || u >= 0.5 + dur) return b;
    return blendFlow(a, b, (u - 0.5) / dur, style, tr.accent_color || null, !!tr.reverse, isLine());
  };
}

// --- loading & saving --------------------------------------------------------

async function loadOverview() {
  page.overview = await api.get('/api/flow/overview');
}

async function openProfile(name) {
  const data = await api.get(`/api/flow/profile?name=${encodeURIComponent(name)}`);
  page.name = data.flow.name;
  page.draft = data.flow;
  page.saved = JSON.stringify(data.flow);
}

async function refresh(name) {
  page.loading = true;
  try {
    await loadOverview();
    if (!page.seg) page.seg = savedSeg();
    const seg = currentSeg();
    if (seg) page.seg = segKey(seg);
    const want = seg?.profile || name || page.name || page.overview.default;
    const exists = page.overview.profiles.some(p => p.name === want);
    await openProfile(exists ? want : page.overview.default);
    if (page.overview.live && page.overview.live.step !== 'waiting') page.live = page.overview.live;
  } catch (err) {
    toast.error(err, { onRetry: () => refresh(name) });
  } finally {
    page.loading = false;
  }
  render();
}

// "Arena" becomes "Arena · edited" once it is changed and saved
const edited = origin => (origin && !origin.endsWith(' · edited') ? `${origin} · edited` : origin);

async function save() {
  if (!isDirty()) return true;
  try {
    const flow = { ...page.draft, origin: edited(page.draft.origin) };
    const data = await api.post('/api/flow/profile/save', { flow, old_name: page.name });
    page.overview = { ...page.overview, ...data };
    page.name = data.flow.name;
    page.draft = data.flow;
    page.saved = JSON.stringify(data.flow);
    toast.success('Saved');
    idleWarning(data);
    render();
    return true;
  } catch (err) {
    toast.error(err);
    return false;
  }
}

function discard() {
  page.draft = JSON.parse(page.saved);
  render();
}

// The waiting look is written to the controllers on save; say which ones were not reachable
function idleWarning(data) {
  if (data?.idle_failed?.length) toast.warning(`Could not set the waiting lights on ${data.idle_failed.join(', ')}. They get them the next time the profile is saved.`);
}

function change(mutator, { rerender = true } = {}) {
  mutator(page.draft);
  if (rerender) render();
  else renderSavebar();
}

async function guardUnsaved() {
  if (!isDirty()) return true;
  return window.lightingGuard.confirmLeave({ what: 'flow', save, discard });
}

// --- segments, copy and presets ----------------------------------------------

async function selectSegment(seg) {
  if (segKey(seg) === page.seg) return;
  if (!(await guardUnsaved())) return;
  rememberSeg(segKey(seg));
  page.menu = null;
  try {
    await openProfile(seg.profile);
  } catch (err) {
    toast.error(err);
  }
  render();
}

// After a copy, preset or undo: the new overview, the selected segment's look reloaded, and Undo for 8 s
async function applied(data, message) {
  page.overview = { ...page.overview, ...data };
  idleWarning(data);
  page.menu = null;
  const seg = currentSeg();
  if (seg) await openProfile(seg.profile);
  render();
  if (message && data.before?.length) {
    toast.success(message, { duration: 8000, action: { label: 'Undo', onClick: () => undo(data.before) } });
  }
}

async function undo(before) {
  try {
    await applied(await api.post('/api/flow/segment/restore', { flows: before }));
    toast.info('Undone');
  } catch (err) {
    toast.error(err);
  }
}

const ref = s => ({ ip: s.ip, segment_id: s.id });

async function copyFrom(src) {
  if (!(await guardUnsaved())) return;
  const cur = currentSeg();
  try {
    const data = await api.post('/api/flow/segment/copy', { from: ref(src), to: [ref(cur)] });
    await applied(data, `${cur.name} copied from ${src.name}`);
  } catch (err) {
    toast.error(err);
  }
}

async function copyTo(targets) {
  if (!targets.length || !(await guardUnsaved())) return;
  const cur = currentSeg();
  try {
    const data = await api.post('/api/flow/segment/copy', { from: ref(cur), to: targets.map(ref) });
    await applied(data, `${cur.name} copied to ${targets.length === 1 ? targets[0].name : `${targets.length} segments`}`);
  } catch (err) {
    toast.error(err);
  }
}

// A built-in preset ({ preset: id }) or one of the user's ({ mine: name })
async function usePreset(pick, label) {
  if (!(await guardUnsaved())) return;
  const cur = currentSeg();
  try {
    const data = await api.post('/api/flow/segment/preset', { ...ref(cur), ...pick });
    await applied(data, `${cur.name} now uses ${label}`);
  } catch (err) {
    toast.error(err);
  }
}

async function savePreset(name) {
  name = name.trim();
  const taken = [...page.overview.presets, ...page.overview.user_presets].some(p => p.name.toLowerCase() === name.toLowerCase());
  if (!name || taken) {
    page.menu = { ...page.menu, err: name ? 'That name is taken.' : 'Give it a name.' };
    render();
    return;
  }
  try {
    const data = await api.post('/api/flow/preset/save', { name, flow: page.draft });
    page.overview = { ...page.overview, ...data };
    page.menu = { kind: 'presets' };
    render();
    toast.success(`Saved preset ${name}`);
  } catch (err) {
    toast.error(err);
  }
}

async function deletePreset(name) {
  try {
    const data = await api.post('/api/flow/preset/delete', { name });
    page.overview = { ...page.overview, ...data };
    render();
    toast.success(`Deleted preset ${name}`);
  } catch (err) {
    toast.error(err);
  }
}

// --- trying on the lights ----------------------------------------------------

// Only the selected segment: what lights up is what is being edited
function tryTargets() {
  return [currentSeg()].filter(Boolean);
}

function tryLabel() {
  const seg = currentSeg();
  return seg ? `▶ Try on ${seg.name}` : '▶ Try on my lights';
}

// quiet: played because a look was clicked, so nothing is said when there is nothing to play on
async function tryOnLights(kind, id, extra = {}, { quiet = false } = {}) {
  if (!allSegments().length) {
    if (!quiet) toast.warning('Add a controller in Setup first.');
    return;
  }
  // The hit locator check names its own segment
  const segments = extra.ip ? undefined : tryTargets().map(s => ({ ip: s.ip, segment_id: s.id }));
  try {
    await api.post('/api/flow/try', { flow: page.draft, kind, id, segments, ...extra });
    return true;
  } catch (err) {
    if (!quiet) toast.error(err);
    return false;
  }
}

// Clicking a look or a transition also plays it on the selected segment's strip
const playOnClick = (kind, id) => () => tryOnLights(kind, id, {}, { quiet: true });

// A selected transition loops on the strip: the look before for HOLD seconds, the transition, the look after for HOLD
// seconds, again, until something else is selected
let loopRun = 0;
function stopTransitionLoop() { loopRun++; }
function startTransitionLoop(key) {
  const run = ++loopRun;
  const alive = () => run === loopRun && isSelected('transition', key) && !document.hidden
    && document.getElementById(LIGHTING_PANE)?.classList.contains('active');
  const wait = sec => new Promise(r => setTimeout(r, sec * 1000));
  (async () => {
    while (alive()) {
      const prev = beforeOf(key);
      if (prev && page.draft.steps[prev]?.effect.enabled && !await tryOnLights('look', prev)) return;
      await wait(HOLD);
      if (!alive()) return;
      if (!await tryOnLights('step', key)) return;
      const tr = trOf(key);
      await wait((tr.style === 'instant' ? 0 : tr.duration || 0.5) + HOLD);
    }
  })();
}

// --- status line -------------------------------------------------------------

function statusNotes() {
  const notes = [];
  const flow = page.draft;
  const o = page.overview;
  if (o.match_running) notes.push({ tone: 'live', text: 'A match is running. The chart follows it live.' });
  for (const s of o.steps) {
    if (!s.always_on && !flow.steps[s.id].effect.enabled) {
      notes.push({ tone: 'off', text: `${s.label} is off · ${OFF_TEXT[s.id]}.`, select: { kind: 'step', id: s.id } });
    }
  }
  if (!Object.values(flow.hits).some(hh => hh.enabled)) {
    notes.push({ tone: 'off', text: 'No hit effects · darts don\'t light anything up.', select: { kind: 'hit', id: '180' } });
  }
  // One colour for everyone (AG1) is a choice, not a mix-up
  const seen = new Map();
  const oneColour = new Set(flow.players.map(p => hex(p.color))).size === 1;
  if (!oneColour) flow.players.slice(0, 4).forEach((p, i) => {
    const key = hex(p.color);
    if (seen.has(key)) notes.push({ tone: 'warn', text: `Player ${seen.get(key) + 1} and player ${i + 1} have the same colour.`, select: { kind: 'players' } });
    else seen.set(key, i);
  });
  return notes;
}

// --- chart -------------------------------------------------------------------
// The legacy flow layout: Waiting -> Bull-off -> Game starts -> [Player 1 <-> Pulling darts <-> Player 2] -> Match won /
// Leg won, with squared-off returns and the standby timers under Waiting. Nodes sit on fixed coordinates (one table per
// view) and every connector is an orthogonal SVG path computed from the same numbers, so wires always line up.

const SVG_NS = 'http://www.w3.org/2000/svg';
const VIEW_KEY = 'autoglow_flow_view';

// Opening a step, a hit or a transition plays what is set there on the strip
function select(sel) {
  page.selected = sel;
  stopTransitionLoop();
  render();
  if (sel?.kind === 'step' || sel?.kind === 'hit') playOnClick(sel.kind, sel.id)();
  else if (sel?.kind === 'transition') startTransitionLoop(sel.id);
  else if (sel?.kind === 'waiting') previewIdle();
}

function isSelected(kind, id) {
  return page.selected?.kind === kind && (id === undefined || page.selected.id === id);
}

// Chosen in Settings (per browser); narrow windows always get the vertical chart
function currentView() {
  if (window.matchMedia('(max-width: 1100px)').matches) return 'vertical';
  try { return localStorage.getItem(VIEW_KEY) === 'horizontal' ? 'horizontal' : 'vertical'; } catch (err) { return 'vertical'; }
}

// Node boxes ({x, y, w, h}), the match frame, where the hit chips and players go, per view
const LAYOUTS = {
  horizontal: (() => {
    const W = 150, H = 76, top = 70;
    return {
      width: 1700, height: 470,
      nodes: {
        waiting: { x: 20, y: top + 70, w: W, h: H },
        bull_off: { x: 255, y: top + 70, w: W, h: H },
        game_start: { x: 490, y: top + 70, w: W, h: H },
        p1: { x: 745, y: top + 70, w: W, h: H },
        takeout: { x: 990, y: top + 70, w: W, h: H },
        takeout_in_progress: { x: 975, y: top + 200, w: W + 30, h: H },
        p2: { x: 1235, y: top + 70, w: W, h: H },
        match_won: { x: 1530, y: top + 0, w: W, h: H },
        leg_won: { x: 1530, y: top + 160, w: W, h: H },
        timeout: { x: 20, y: top + 215, w: W, h: 46 },
        auto_off: { x: 20, y: top + 315, w: W, h: 46 }
      },
      frame: { x: 710, y: top - 14, w: 720, h: 254 },
      chips: { x: 728, y: top - 2, w: 690 },
      players: { x: 990, y: top + 182 },
      pullRow: 130 // extra height while Pulling in progress shows (its own row under Pulling darts)
    };
  })(),
  vertical: (() => {
    const W = 196, H = 66, cx = 170;
    return {
      width: 790, height: 1080,
      nodes: {
        waiting: { x: cx, y: 30, w: W, h: H },
        timeout: { x: cx + 346, y: 40, w: 124, h: 46 },
        auto_off: { x: cx + 346, y: 160, w: 124, h: 46 },
        bull_off: { x: cx, y: 165, w: W, h: H },
        game_start: { x: cx, y: 300, w: W, h: H },
        p1: { x: cx, y: 500, w: W, h: H },
        takeout: { x: cx, y: 640, w: W, h: H },
        takeout_in_progress: { x: cx + 270, y: 640, w: 200, h: H },
        p2: { x: cx, y: 780, w: W, h: H },
        match_won: { x: cx - 70, y: 970, w: W, h: H },
        leg_won: { x: cx + 230, y: 970, w: W, h: H }
      },
      frame: { x: cx - 50, y: 410, w: 640, h: 466 },
      chips: { x: cx + 132, y: 424, w: 440 },
      players: { x: cx + 245, y: 805 },
      pullRow: 0
    };
  })()
};

// Connectors: [from node, side, along-offset] -> [to node, side, along-offset]; pill = the step whose
// "comes in with" transition the arrow plays (shared pills light up together), or a fixed label
const EDGES = {
  horizontal: [
    { from: ['waiting', 'r'], to: ['bull_off', 'l'], step: 'bull_off' },
    { from: ['bull_off', 'r'], to: ['game_start', 'l'], step: 'game_start' },
    { from: ['game_start', 'r'], to: ['p1', 'l'], step: 'turn', src: 'game_start' },
    { from: ['p1', 'r', -16], to: ['takeout', 'l', -16], step: 'takeout' },
    { from: ['takeout', 'l', 16], to: ['p1', 'r', 16], step: 'turn' },
    { from: ['takeout', 'r', -16], to: ['p2', 'l', -16], step: 'turn' },
    { from: ['p2', 'l', 16], to: ['takeout', 'r', 16], step: 'takeout' },
    { from: ['takeout', 'b'], to: ['takeout_in_progress', 't'], step: 'takeout_in_progress', pull: true },
    { from: ['takeout_in_progress', 'l'], to: ['p1', 'b', 40], step: 'turn', pull: true },
    { from: ['takeout_in_progress', 'r'], to: ['p2', 'b', -40], step: 'turn', pull: true },
    { from: ['frame', 'r'], to: ['match_won', 'l'], step: 'match_won' },
    { from: ['frame', 'r'], to: ['leg_won', 'l'], step: 'leg_won' },
    { from: ['leg_won', 'b'], to: ['p1', 'b'], step: 'turn', src: 'leg_won', label: 'next leg', out: 44, pullOut: 130, endsHere: true },
    { from: ['match_won', 't'], to: ['waiting', 't'], fixed: 'back to waiting', out: 36, bypass: ['frame', 't'] },
    { from: ['waiting', 'b'], to: ['timeout', 't'], standby: 'dim' },
    { from: ['timeout', 'b'], to: ['auto_off', 't'], standby: 'off' }
  ],
  vertical: [
    { from: ['waiting', 'b'], to: ['bull_off', 't'], step: 'bull_off' },
    { from: ['bull_off', 'b'], to: ['game_start', 't'], step: 'game_start' },
    { from: ['game_start', 'b'], to: ['p1', 't'], step: 'turn', src: 'game_start', at: 0.22 },
    { from: ['p1', 'b', -50], to: ['takeout', 't', -50], step: 'takeout' },
    { from: ['takeout', 't', 50], to: ['p1', 'b', 50], step: 'turn' },
    { from: ['takeout', 'b', -50], to: ['p2', 't', -50], step: 'turn' },
    { from: ['p2', 't', 50], to: ['takeout', 'b', 50], step: 'takeout' },
    { from: ['takeout', 'r'], to: ['takeout_in_progress', 'l'], step: 'takeout_in_progress', pull: true },
    { from: ['takeout_in_progress', 't'], to: ['p1', 'b', 90], step: 'turn', pull: true },
    { from: ['takeout_in_progress', 'b'], to: ['p2', 't', 90], step: 'turn', pull: true },
    { from: ['frame', 'b'], to: ['match_won', 't'], step: 'match_won' },
    { from: ['frame', 'b'], to: ['leg_won', 't'], step: 'leg_won' },
    { from: ['leg_won', 'r'], to: ['p1', 'r'], step: 'turn', src: 'leg_won', label: 'next leg', out: 60, at: 0.2, endsHere: true },
    { from: ['match_won', 'l'], to: ['waiting', 'l'], fixed: 'back to waiting', out: 70, bypass: ['frame', 'l'] },
    { from: ['waiting', 'r'], to: ['timeout', 'l'], standby: 'dim' },
    { from: ['timeout', 'b'], to: ['auto_off', 't'], standby: 'off' }
  ]
};

// --- hiding switched-off steps -------------------------------------------------
// With "Show disabled" off, a switched-off step (or standby timer) leaves the chart: the chart closes up along its
// main axis by the step's gap, and the arrows into and out of it become one arrow carrying the next step's transition
// (what the lights really play, since the server skips a step that is off). `bypass` is where that joined arrow
// starts instead; `endsHere` arrows vanish with their start step.
const SHOW_OFF_KEY = 'autoglow_flow_show_off';
const GAPS = {
  horizontal: { bull_off: 235, game_start: 235, takeout: 245 },
  vertical: { bull_off: 135, game_start: 135, takeout: 140 }
};

function showDisabled() {
  try { return localStorage.getItem(SHOW_OFF_KEY) === '1'; } catch (err) { return false; }
}

function setShowDisabled(on) {
  try { localStorage.setItem(SHOW_OFF_KEY, on ? '1' : '0'); } catch (err) { /* per-browser nicety only */ }
  render();
}

function nodeHidden(id) {
  if (id === 'timeout') return !page.overview.standby?.dim_on;
  if (id === 'auto_off') return !page.overview.standby?.off_on;
  const step = NODE_STEP[id] || id;
  return !!page.draft.steps[step] && !stepMeta(step).always_on && !stepOn(step);
}

// Pulling in progress sits beside Pulling darts (its own row in the horizontal chart): shown, the match frame grows
// to hold it; hidden, it leaves with its arrows and the chart is as it was without it
function withPulling(view) {
  const base = LAYOUTS[view];
  if (showDisabled() || !nodeHidden('takeout_in_progress')) {
    const grow = base.pullRow;
    if (!grow) return { L: base, edges: EDGES[view] };
    return {
      L: { ...base, height: base.height + grow, frame: { ...base.frame, h: base.frame.h + grow }, players: { ...base.players, y: base.players.y + grow } },
      edges: EDGES[view].map(e => (e.pullOut ? { ...e, out: e.out + e.pullOut } : e))
    };
  }
  const { takeout_in_progress: _, ...nodes } = base.nodes;
  return { L: { ...base, nodes }, edges: EDGES[view].filter(e => !e.pull) };
}

function visibleChart(view) {
  const { L: base, edges: baseEdges } = withPulling(view);
  if (showDisabled()) return { L: base, edges: baseEdges };
  const hidden = Object.keys(base.nodes).filter(nodeHidden);
  const [pos, size, total] = view === 'vertical' ? ['y', 'h', 'height'] : ['x', 'w', 'width'];
  const cuts = hidden.filter(id => GAPS[view][id]).map(id => [base.nodes[id][pos], GAPS[view][id]]);
  // Everything at or past a hidden step moves up by its gap; a box that spans it (the match frame) shrinks instead
  const close = box => {
    const start = box[pos];
    const end = start + (box[size] || 0);
    const moved = { ...box };
    for (const [at, gap] of cuts) {
      if (at <= start) moved[pos] -= gap;
      else if (at < end) moved[size] -= gap;
    }
    return moved;
  };
  const L = {
    ...base,
    [total]: base[total] - cuts.reduce((sum, [, gap]) => sum + gap, 0),
    nodes: Object.fromEntries(Object.entries(base.nodes).filter(([id]) => !hidden.includes(id)).map(([id, box]) => [id, close(box)])),
    frame: close(base.frame), chips: close(base.chips), players: close(base.players)
  };
  let edges = baseEdges;
  for (const id of hidden) {
    const into = edges.filter(e => e.to[0] === id);
    const out = edges.filter(e => e.from[0] === id && !e.endsHere);
    const joined = into.flatMap(i => out.filter(o => o.to[0] !== i.from[0]).map(({ bypass, ...o }) =>
      ({ ...o, from: bypass || i.from, src: o.src === id ? undefined : o.src })));
    edges = [...edges.filter(e => e.to[0] !== id && e.from[0] !== id), ...joined];
  }
  return { L, edges };
}

const NORMAL = { l: [-1, 0], r: [1, 0], t: [0, -1], b: [0, 1] };

function anchor(box, side, along = 0) {
  if (side === 'l') return [box.x, box.y + box.h / 2 + along];
  if (side === 'r') return [box.x + box.w, box.y + box.h / 2 + along];
  if (side === 't') return [box.x + box.w / 2 + along, box.y];
  return [box.x + box.w / 2 + along, box.y + box.h];
}

// Orthogonal connector: straight runs joined by small rounded 90° corners. Same-side ends (r->r, l->l, ...) loop out
// `out` px past the outer anchor; opposite sides make a Z through the midpoint; perpendicular sides make an L.
const CORNER = 8;

function route(a, sa, b, sb, out = 40) {
  const vertA = NORMAL[sa][0] === 0;
  const vertB = NORMAL[sb][0] === 0;
  let pts;
  if (sa === sb) {
    if (vertA) {
      const y = sa === 'b' ? Math.max(a[1], b[1]) + out : Math.min(a[1], b[1]) - out;
      pts = [a, [a[0], y], [b[0], y], b];
    } else {
      const x = sa === 'r' ? Math.max(a[0], b[0]) + out : Math.min(a[0], b[0]) - out;
      pts = [a, [x, a[1]], [x, b[1]], b];
    }
  } else if (vertA === vertB) {
    if (vertA) {
      const y = (a[1] + b[1]) / 2;
      pts = [a, [a[0], y], [b[0], y], b];
    } else {
      const x = (a[0] + b[0]) / 2;
      pts = [a, [x, a[1]], [x, b[1]], b];
    }
  } else {
    pts = vertA ? [a, [a[0], b[1]], b] : [a, [b[0], a[1]], b];
  }
  // Drop zero-length runs and straight-through points
  pts = pts.filter((p, i) => i === 0 || p[0] !== pts[i - 1][0] || p[1] !== pts[i - 1][1]);
  pts = pts.filter((p, i) => {
    if (i === 0 || i === pts.length - 1) return true;
    const [q, r] = [pts[i - 1], pts[i + 1]];
    return !((q[0] === p[0] && p[0] === r[0]) || (q[1] === p[1] && p[1] === r[1]));
  });

  const len = (p, q) => Math.abs(q[0] - p[0]) + Math.abs(q[1] - p[1]);
  const toward = (p, q, dist) => {
    const l = len(p, q) || 1;
    return [p[0] + (q[0] - p[0]) * dist / l, p[1] + (q[1] - p[1]) * dist / l];
  };
  let d = `M${a[0]},${a[1]}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [p, c, n] = [pts[i - 1], pts[i], pts[i + 1]];
    const r = Math.min(CORNER, len(p, c) / 2, len(c, n) / 2);
    const s = toward(c, p, r);
    const e = toward(c, n, r);
    d += ` L${s[0]},${s[1]} Q${c[0]},${c[1]} ${e[0]},${e[1]}`;
  }
  d += ` L${b[0]},${b[1]}`;

  const segs = pts.slice(1).map((q, i) => len(pts[i], q));
  const total = segs.reduce((x, y) => x + y, 0);
  const at = t => {
    let left = total * t;
    for (let i = 0; i < segs.length; i++) {
      if (left <= segs[i]) return toward(pts[i], pts[i + 1], left);
      left -= segs[i];
    }
    return b;
  };
  return { d, at };
}

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function stepOn(id) {
  return !!page.draft.steps[id]?.effect.enabled;
}

const NODE_STEP = { p1: 'turn', p2: 'turn' };

function nodeLabel(id) {
  if (id === 'p1') return 'Player 1';
  if (id === 'p2') return 'Player 2';
  return { waiting: 'Waiting/Idle', timeout: 'Dimmed', auto_off: 'Lights off' }[id] || stepMeta(id).label;
}

function dotStyle(effect, player = 0) {
  const eff = resolved(effect, false, player);
  if (eff.animation === 'rainbow') return 'background: conic-gradient(#ff3b3b, #ffb300, #39d353, #1fb6ff, #8b5cf6, #ff3b3b)';
  return `background:${hex(eff.color_primary)}`;
}

function chartNode(id, box) {
  const el = h('button', { type: 'button', class: 'fc-node' });
  el.style.left = `${box.x}px`;
  el.style.top = `${box.y}px`;
  el.style.width = `${box.w}px`;
  el.style.height = `${box.h}px`;
  const o = page.overview;

  if (id === 'waiting') {
    el.classList.add('fc-node-waiting');
    if (isSelected('waiting')) el.classList.add('is-selected');
    el.onclick = () => select({ kind: 'waiting' });
    el.append(h('span', { class: 'fc-title' }, h('span', { class: 'fc-dot fc-dot-idle' }), 'Waiting/Idle'),
      h('span', { class: 'fc-meta' }, idleSummary()));
    return el;
  }
  if (id === 'timeout' || id === 'auto_off') {
    const on = id === 'timeout' ? o.standby?.dim_on : o.standby?.off_on;
    el.classList.add('fc-node-standby');
    if (!on) el.classList.add('is-off');
    if (isSelected('standby')) el.classList.add('is-selected');
    el.onclick = () => select({ kind: 'standby' });
    el.append(h('span', { class: 'fc-title' }, nodeLabel(id)));
    return el;
  }

  const step = NODE_STEP[id] || id;
  const meta = stepMeta(step);
  const eff = page.draft.steps[step].effect;
  const on = eff.enabled;
  const player = id === 'p2' ? 1 : 0;
  const live = page.live?.step === step && (step !== 'turn' || (id === 'p1') === ((page.live.player || 0) % 2 === 0));
  el.dataset.step = step;
  el.dataset.node = id;
  if (!on) el.classList.add('is-off');
  if (isSelected('step', step)) el.classList.add('is-selected');
  if (live) el.classList.add('is-live');
  el.onclick = () => select({ kind: 'step', id: step });
  const timing = meta.timed ? seconds(eff.duration) : (step === 'turn' ? 'stays' : 'until next');
  const dot = h('span', { class: 'fc-dot' });
  dot.setAttribute('style', step === 'turn'
    ? `background:${hex(playerColour(player))}`
    : dotStyle(eff));
  el.append(
    h('span', { class: 'fc-title' }, dot, nodeLabel(id)),
    h('span', { class: 'fc-meta' }, on ? `${(effectMeta(eff.animation)?.label || 'Solid')} · ${timing}` : 'Off'),
    strip(step === 'turn' ? ((t, n) => renderFlowFrame(resolved(eff, true, player), t, n, isLine())) : stepFrame(step), { leds: 36, cls: 'fc-strip' }));
  return el;
}

function edgeLabel(edge) {
  if (edge.fixed) return page.overview.match_end_to_waiting ? 'back to waiting' : 'winner’s colour stays';
  if (edge.standby) {
    const s = page.overview.standby || {};
    return edge.standby === 'dim' ? (s.dim_on ? `after ${s.dim_minutes} min inactivity` : 'off') : (s.off_on ? `after ${s.off_minutes} min inactivity` : 'off');
  }
  const tr = trOf(edgeKey(edge));
  const text = tr.style === 'instant' ? 'Cut' : `${transitionLabel(tr.style)} ${seconds(tr.duration)}`;
  return edge.label ? `${edge.label} · ${text}` : text;
}

function chart() {
  const view = currentView();
  const { L, edges } = visibleChart(view);
  const boxes = { ...L.nodes, frame: L.frame };
  const stage = h('div', { class: `fc-stage fc-${view}` });
  stage.style.width = `${L.width}px`;
  stage.style.height = `${L.height}px`;

  // Match frame with the hit chips on top and the players inside
  const frame = h('div', { class: 'fc-frame' });
  Object.assign(frame.style, { left: `${L.frame.x}px`, top: `${L.frame.y}px`, width: `${L.frame.w}px`, height: `${L.frame.h}px` });
  stage.append(frame);
  const chips = hitsRow();
  Object.assign(chips.style, { left: `${L.chips.x}px`, top: `${L.chips.y}px`, width: `${L.chips.w}px` });
  stage.append(chips);
  const players = playersRow();
  Object.assign(players.style, { left: `${L.players.x}px`, top: `${L.players.y}px` });
  stage.append(players);

  const svg = svgEl('svg', { class: 'fc-wires', width: L.width, height: L.height, viewBox: `0 0 ${L.width} ${L.height}` });
  const defs = svgEl('defs', {});
  for (const [name, cls] of [['fcArrow', ''], ['fcArrowOn', 'on'], ['fcArrowOff', 'off']]) {
    const m = svgEl('marker', { id: name, viewBox: '0 0 10 10', refX: 9, refY: 5, markerWidth: 7, markerHeight: 7, orient: 'auto-start-reverse' });
    m.append(svgEl('path', { d: 'M0,0 L10,5 L0,10 z', class: `fc-arrowhead ${cls}`.trim() }));
    defs.append(m);
  }
  svg.append(defs);
  stage.append(svg);

  for (const edge of edges) {
    const [fromId, fs, fa = 0] = edge.from;
    const [toId, ts, ta = 0] = edge.to;
    const a = anchor(boxes[fromId], fs, fa);
    const b = anchor(boxes[toId], ts, ta);
    const { d, at } = route(a, fs, b, ts, edge.out);
    const mid = at(edge.at ?? 0.5);
    const nodeStep = n => NODE_STEP[n] || n;
    const ends = [nodeStep(fromId), nodeStep(toId)].filter(n => page.draft.steps[n]);
    const skipped = (edge.step && !stepOn(edge.step)) || ends.some(n => !stepOn(n));
    const chosen = edge.step && isSelected('transition', edgeKey(edge));
    const cls = `fc-wire${skipped ? ' is-skipped' : ''}${chosen ? ' is-selected' : ''}${edge.fixed || edge.standby ? ' is-quiet' : ''}`;
    svg.append(svgEl('path', { d, class: cls, 'marker-end': `url(#${chosen ? 'fcArrowOn' : skipped ? 'fcArrowOff' : 'fcArrow'})` }));

    const pill = h('button', {
      type: 'button',
      class: `fc-pill${chosen ? ' is-selected' : ''}${skipped ? ' is-skipped' : ''}${edge.fixed || edge.standby ? ' is-quiet' : ''}${edge.fixed ? ' is-fixed' : ''}`,
      title: edge.step ? `How ${stepMeta(edge.step).label} comes in (click to edit)` : ''
    }, skipped && edge.step ? 'skipped' : edgeLabel(edge));
    const [px, py] = mid;
    pill.style.left = `${px}px`;
    pill.style.top = `${py}px`;
    if (edge.step && !skipped) pill.onclick = () => select({ kind: 'transition', id: edgeKey(edge) });
    else if (edge.standby) pill.onclick = () => select({ kind: 'standby' });
    else if (edge.fixed) pill.onclick = () => select({ kind: 'waiting' });
    else pill.disabled = true;
    stage.append(pill);
  }

  for (const [id, box] of Object.entries(L.nodes)) stage.append(chartNode(id, box));

  const sizer = h('div', { class: 'fc-sizer' }, stage);
  const scroller = h('div', { class: 'fc-scroller' }, sizer);
  // Fit wide charts into the card; below 80 % the chart scrolls sideways instead of shrinking further
  requestAnimationFrame(() => fitChart(scroller, sizer, stage, L));
  const toggle = h('label', { class: 'fm-switch fc-show-off' },
    h('span', { class: 'switch' },
      h('input', { type: 'checkbox', checked: showDisabled(), onchange: e => setShowDisabled(e.target.checked) }),
      h('span', { class: 'switch-slider' })),
    h('span', {}, 'Show disabled'));
  return h('div', { class: 'fc-wrap' }, toggle, scroller);
}

function fitChart(scroller, sizer, stage, L) {
  if (!scroller.isConnected) return;
  const scale = Math.max(0.8, Math.min(1, scroller.clientWidth / L.width));
  stage.style.transform = scale < 1 ? `scale(${scale})` : '';
  stage.style.transformOrigin = 'top left';
  sizer.style.width = `${Math.ceil(L.width * scale)}px`;
  sizer.style.height = `${Math.ceil(L.height * scale)}px`;
}

function playersRow() {
  const players = page.draft.players;
  const liveP = page.live && ['turn', 'takeout', 'takeout_in_progress'].includes(page.live.step) ? page.live.player : null;
  return h('button', {
    type: 'button', class: `fc-players${isSelected('players') ? ' is-selected' : ''}`, onclick: () => select({ kind: 'players' }),
    title: 'Player colours'
  },
  h('span', { class: 'fc-row-label' }, 'Players'),
  ...players.map((p, i) => {
    const dot = h('span', { class: `fc-pdot${liveP === i ? ' is-live' : ''}`, title: p.name || `Player ${i + 1}` });
    dot.setAttribute('style', `background:${hex(p.color)}`);
    return dot;
  }));
}

function hitsRow() {
  return h('div', { class: 'fc-chips' },
    h('span', { class: 'fc-row-label' }, 'Hits'),
    ...page.overview.hits.filter(meta => showDisabled() || page.draft.hits[meta.id].enabled).map(meta => {
      const hit = page.draft.hits[meta.id];
      const chip = h('button', {
        type: 'button',
        class: `fc-chip${hit.enabled ? '' : ' is-off'}${isSelected('hit', meta.id) ? ' is-selected' : ''}${page.liveHit === meta.id ? ' is-flash' : ''}`,
        'data-hit': meta.id,
        title: hit.enabled ? `${meta.label}: ${effectMeta(hit.animation)?.label}` : `${meta.label}: off`,
        onclick: () => select({ kind: 'hit', id: meta.id })
      }, meta.label);
      if (hit.enabled) {
        const sw = h('span', { class: 'fc-chip-dot' });
        sw.setAttribute('style', dotStyle(hit));
        chip.prepend(sw);
      }
      return chip;
    }));
}

// --- inspector controls ------------------------------------------------------

function section(title, ...children) {
  return h('section', { class: 'fm-section' }, title && h('h3', { class: 'fm-section-title' }, title), ...children);
}

// Sliders with their label on the same line (the idle panel is mostly sliders)
const compact = el => { el.classList.add('fm-compact'); return el; };

function onOff(checked, onchange, label) {
  return h('label', { class: 'fm-switch' },
    h('span', { class: 'switch' },
      h('input', { type: 'checkbox', checked, onchange: e => onchange(e.target.checked), 'aria-label': label }),
      h('span', { class: 'switch-slider' })),
    h('span', {}, checked ? 'On' : 'Off'));
}

function segmented(values, current, onpick, labels = {}) {
  return h('div', { class: 'fm-seg', role: 'radiogroup' }, ...values.map(v => h('button', {
    type: 'button', role: 'radio', 'aria-checked': String(v === current),
    class: `fm-seg-btn${v === current ? ' is-on' : ''}`, onclick: () => onpick(v)
  }, labels[v] ?? String(v))));
}

// --- colour picker ------------------------------------------------------------
// Our own picker: the browser's native one is drawn outside the page, and with the page zoom (--ui-scale) it comes
// out cut off. oninput runs while dragging; onchange once, when the picker closes.
function rgbToHsv([r, g, b]) {
  r /= 255; g /= 255; b /= 255;
  const max = Math.max(r, g, b), d = max - Math.min(r, g, b);
  let hue = 0;
  if (d) hue = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [hue * 60, max ? d / max : 0, max];
}
function hsvToRgb(hue, sat, val) {
  const f = n => { const k = (n + hue / 60) % 6; return val - val * sat * Math.max(0, Math.min(k, 4 - k, 1)); };
  return [f(5), f(3), f(1)].map(v => Math.round(v * 255));
}

function colourPicker({ value, label, oninput, onchange }) {
  let [hue, sat, val] = rgbToHsv(fromHex(value));
  let changed = false;
  const swatch = h('button', { type: 'button', class: 'fm-colour', 'aria-label': label, 'aria-expanded': 'false' });
  const svHandle = h('span', { class: 'fm-cp-handle' });
  const sv = h('div', { class: 'fm-cp-sv' }, svHandle);
  const hueHandle = h('span', { class: 'fm-cp-handle' });
  const hueBar = h('div', { class: 'fm-cp-hue' }, hueHandle);
  const input = h('input', { type: 'text', class: 'ui-input fm-cp-hex', maxlength: 7, spellcheck: 'false', 'aria-label': `${label} (hex)` });
  const pop = h('div', { class: 'fm-cp-pop', hidden: true, role: 'dialog', 'aria-label': label }, sv, hueBar, input);
  const wrap = h('span', { class: 'fm-cp' }, swatch, pop);

  const current = () => hex(hsvToRgb(hue, sat, val));
  function paint(skipInput) {
    const c = current();
    swatch.style.background = c;
    sv.style.background = `linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent), ${hex(hsvToRgb(hue, 1, 1))}`;
    svHandle.style.left = `${sat * 100}%`; svHandle.style.top = `${(1 - val) * 100}%`;
    hueHandle.style.left = `${hue / 360 * 100}%`;
    if (!skipInput) input.value = c;
  }
  function emit(skipInput) { changed = true; paint(skipInput); oninput?.(fromHex(current())); }
  const drag = (el, fn) => {
    const at = e => { const r = el.getBoundingClientRect(); fn(Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))); emit(); };
    el.addEventListener('pointerdown', e => { e.preventDefault(); el.setPointerCapture(e.pointerId); at(e); el.onpointermove = at; });
    el.addEventListener('pointerup', () => { el.onpointermove = null; });
  };
  drag(sv, (x, y) => { sat = x; val = 1 - y; });
  drag(hueBar, x => { hue = x * 359.99; });
  input.addEventListener('input', () => {
    if (!/^#[0-9a-fA-F]{6}$/.test(input.value)) return;
    [hue, sat, val] = rgbToHsv(fromHex(input.value));
    emit(true);
  });

  function close() {
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', close);
    document.removeEventListener('scroll', onScroll, true);
    pop.hidden = true;
    swatch.setAttribute('aria-expanded', 'false');
    if (changed) { changed = false; onchange?.(fromHex(current())); }
  }
  function outside(e) {
    if (!wrap.isConnected) { document.removeEventListener('pointerdown', outside, true); return; }
    if (!wrap.contains(e.target)) close();
  }
  function onKey(e) { if (e.key === 'Escape') close(); }
  function onScroll(e) { if (!pop.contains(e.target)) close(); }
  swatch.onclick = () => {
    if (!pop.hidden) { close(); return; }
    pop.hidden = false;
    placePopup(pop, swatch);
    swatch.setAttribute('aria-expanded', 'true');
    paint();
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', onKey, true);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', onScroll, true);
  };
  paint();
  return wrap;
}

function colourField(label, value, onpick) {
  const input = colourPicker({ value: hex(value), label, oninput: c => onpick(c, false), onchange: c => onpick(c, true) });
  return h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, label), input);
}

function rangeField(label, { min, max, step, value, format, onset }) {
  const out = h('span', { class: 'fm-range-value' }, format(value));
  const input = h('input', { type: 'range', class: 'ui-range', min, max, step, value,
    oninput: e => { out.textContent = format(Number(e.target.value)); onset(Number(e.target.value), false); },
    onchange: e => onset(Number(e.target.value), true) });
  return h('label', { class: 'fm-field' }, h('span', { class: 'form-label' }, label), h('span', { class: 'fm-range' }, input, out));
}

const newTag = () => h('span', { class: 'fm-new' }, 'NEW');

// Looks that read alike share one tile: the tile shows the picked variant, small buttons on hover pick another
function familyMembers(list, id) {
  const fam = list.find(x => x.id === id)?.family;
  return fam ? list.filter(x => x.family?.id === fam.id) : [];
}

function familyGrid(list, currentId, { cls = '', tile, onpick }) {
  const groups = [];
  for (const item of list) {
    const key = item.family?.id || item.id;
    let g = groups.find(x => x.key === key);
    if (!g) groups.push(g = { key, family: item.family, items: [] });
    g.items.push(item);
  }
  return h('div', { class: `fm-effects ${cls}`.trim() }, ...groups.map(g => {
    const shown = g.items.find(x => x.id === currentId) || g.items[0];
    const on = g.items.some(x => x.id === currentId);
    const many = g.items.length > 1;
    return h('div', { class: `fm-effect${on ? ' is-on' : ''}${many ? ' has-variants' : ''}` },
      h('button', { type: 'button', class: 'fm-effect-main', 'aria-pressed': String(on), onclick: () => onpick(shown) },
        tile(shown),
        h('span', { class: 'fm-effect-name' }, many ? g.family.label : shown.label, g.items.some(x => x.new) && newTag()),
        shown.job && h('span', { class: 'fm-effect-job' }, shown.job)));
  }));
}

// The other versions of the picked tile, each with its own preview
function versionRow(list, currentId, { tile, onpick }) {
  const versions = familyMembers(list, currentId);
  if (versions.length < 2) return null;
  return h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, 'Version'),
    h('div', { class: 'fm-effects fm-versions' }, ...versions.map(x => h('div', { class: `fm-effect${x.id === currentId ? ' is-on' : ''}` },
      h('button', { type: 'button', class: 'fm-effect-main', 'aria-pressed': String(x.id === currentId), onclick: () => onpick(x) },
        tile(x), h('span', { class: 'fm-effect-name' }, x.label, x.new && newTag()))))));
}

function flowLookGrid(effect, setEffect, forcePlayer, play) {
  return familyGrid(page.overview.catalog.effects, effect.animation, {
    tile: meta => strip(lookFrame(resolved({ ...effect, animation: meta.id, duration: effect.duration || 0 }, forcePlayer)), { leds: 24, cls: 'fm-strip fm-strip-sm', ring: true }),
    onpick: meta => { setEffect(e => { e.animation = meta.id; e.options = { colour_from: e.options?.colour_from || 'custom' }; }); play?.(); }
  });
}

function lookEditor(effect, { setEffect: setEffectIn, timed, forcePlayer = false, playerChoice = false, playerWord = 'Player colour', isHit = false, play = null }) {
  const meta = effectMeta(effect.animation);
  // Every finished change (an option, a colour, speed, brightness...) plays again on the strip, nothing saved
  const setEffect = (fn, done = true) => {
    setEffectIn(fn, done);
    if (done) play?.();
  };
  const parts = [flowLookGrid(effect, setEffectIn, forcePlayer, play)];
  parts.push(versionRow(page.overview.catalog.effects, effect.animation, {
    tile: x => strip(lookFrame(resolved({ ...effect, animation: x.id, duration: effect.duration || 0 }, forcePlayer)), { leds: 24, cls: 'fm-strip fm-strip-sm', ring: true }),
    onpick: x => { setEffectIn(e => { e.animation = x.id; e.options = { colour_from: e.options?.colour_from || 'custom' }; }); play?.(); }
  }));

  for (const opt of meta.options) {
    const [label, names] = OPTION_LABELS[opt.key] || [opt.key, {}];
    const current = effect.options?.[opt.key] ?? opt.default;
    parts.push(h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, label),
      segmented(opt.values, current, v => setEffect(e => { e.options = { ...e.options, [opt.key]: v }; }), names)));
  }

  const colours = [];
  if (!NO_COLOUR.has(effect.animation)) {
    if (forcePlayer) {
      colours.push(h('p', { class: 'form-hint fm-inline-note' }, 'Uses each player\'s colour. ',
        h('button', { type: 'button', class: 'ui-btn-link', onclick: () => select({ kind: 'players' }) }, 'Change player colours')));
    } else {
      const fromPlayer = effect.options?.colour_from === 'player';
      if (playerChoice) {
        colours.push(h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, 'Colour'),
          segmented(['player', 'custom'], fromPlayer ? 'player' : 'custom',
            v => setEffect(e => { e.options = { ...e.options, colour_from: v }; }),
            { player: playerWord, custom: 'Pick a colour' })));
      }
      if (!fromPlayer) {
        colours.push(colourField(playerChoice ? 'Pick a colour' : 'Colour', effect.color_primary,
          (c, done) => setEffect(e => { e.color_primary = c; }, done)));
      }
    }
    if (USES_BACKGROUND.has(effect.animation) && !isHit) {
      colours.push(colourField('Background', effect.color_secondary, (c, done) => setEffect(e => { e.color_secondary = c; }, done)));
    }
  }
  if (colours.length) parts.push(h('div', { class: 'fm-colours' }, ...colours));

  if (effect.animation !== 'solid') {
    parts.push(rangeField('Speed', {
      min: 0, max: SPEEDS.length - 1, step: 1, value: speedIndex(effect.speed),
      format: i => (i < 3 ? 'Slow' : i === 3 ? 'Normal' : i < 6 ? 'Fast' : 'Very fast'),
      onset: (i, done) => setEffect(e => { e.speed = SPEEDS[i]; }, done)
    }));
  }
  if (timed) {
    parts.push(rangeField(isHit ? 'Lasts' : 'Plays for at least', {
      min: isHit ? 0.3 : 0.5, max: isHit ? 5 : 15, step: isHit ? 0.1 : 0.5, value: effect.duration,
      format: seconds, onset: (v, done) => setEffect(e => { e.duration = v; }, done)
    }));
  }

  const more = h('details', { class: 'fm-more', open: moreOpen, ontoggle: e => { moreOpen = e.target.open; } }, h('summary', {}, 'More'),
    rangeField('Brightness', {
      min: 10, max: 100, step: 5, value: effect.brightness ?? 100, format: v => `${v} %`,
      onset: (v, done) => setEffect(e => { e.brightness = v >= 100 ? null : v; }, done)
    }),
    CAN_REVERSE.has(effect.animation) && h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, 'Direction'),
      segmented([false, true], !!effect.reverse, v => setEffect(e => { e.reverse = v; }), directionLabels(false))));
  parts.push(more);
  return parts;
}

let moreOpen = false; // keeps the "More" section open across re-renders

function transitionEditor(id) {
  const tr = trOf(id);
  const setTr = (fn, done = true) => change(d => {
    const [sid, src] = id.split('<');
    const st = d.steps[sid];
    if (!src) return fn(st.transition);
    st.from ||= {};
    st.from[src] ||= clone(st.transition);
    fn(st.from[src]);
  }, { rerender: done });
  return [
    familyGrid(page.overview.catalog.transitions, tr.style, {
      cls: 'fm-transitions',
      tile: t => strip(styleFrame(t.id, id), { leds: 24, cls: 'fm-strip fm-strip-sm', ring: true }),
      onpick: t => { setTr(x => { x.style = t.id; if (t.id !== 'instant' && !x.duration) x.duration = 0.5; }); startTransitionLoop(id); }
    }),
    versionRow(page.overview.catalog.transitions, tr.style, {
      tile: t => strip(styleFrame(t.id, id), { leds: 24, cls: 'fm-strip fm-strip-sm', ring: true }),
      onpick: t => { setTr(x => { x.style = t.id; if (t.id !== 'instant' && !x.duration) x.duration = 0.5; }); startTransitionLoop(id); }
    }),
    tr.style !== 'instant' && rangeField('Takes', {
      min: 0.1, max: 2, step: 0.1, value: tr.duration || 0.5, format: seconds,
      onset: (v, done) => setTr(x => { x.duration = v; }, done)
    }),
    (['wipe', 'curtain', 'sweep', 'spin', 'shatter', 'push', 'blinds', 'melt'].includes(tr.style)) && h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, 'Direction'),
      segmented([false, true], !!tr.reverse, v => setTr(x => { if (v) x.reverse = true; else delete x.reverse; }), directionLabels(tr.style === 'curtain'))),
    (['flash', 'sweep', 'squeeze'].includes(tr.style)) && h('details', { class: 'fm-more', open: moreOpen, ontoggle: e => { moreOpen = e.target.open; } }, h('summary', {}, 'More'),
      colourField(tr.style === 'sweep' ? 'Light colour' : tr.style === 'squeeze' ? 'Dot colour' : 'Flash colour', tr.accent_color || [255, 255, 255], (c, done) => setTr(x => { x.accent_color = c; }, done)))
  ];
}

// --- inspector panels --------------------------------------------------------

function stepPanel(id) {
  const meta = stepMeta(id);
  const step = page.draft.steps[id];
  const setEffect = (fn, done = true) => change(d => fn(d.steps[id].effect), { rerender: done });
  const others = page.overview.steps.filter(s => s.id !== id);
  return [
    h('div', { class: 'fm-panel-head' },
      h('div', {}, h('span', { class: 'fm-kicker' }, 'Step · look'), h('h2', { class: 'fm-panel-title' }, meta.label)),
      !meta.always_on && onOff(step.effect.enabled, v => setEffect(e => { e.enabled = v; }), `${meta.label} on or off`)),
    h('p', { class: 'fm-panel-help' }, STEP_HELP[id]),
    !step.effect.enabled && h('p', { class: 'fm-off-note' }, `Off: ${OFF_TEXT[id]}.`),
    h('div', { class: step.effect.enabled ? '' : 'fm-dim' },
      section('Look', ...lookEditor(step.effect, {
        setEffect, play: playOnClick('step', id), timed: meta.timed, forcePlayer: id === 'turn', playerChoice: PLAYER_STEPS.has(id),
        playerWord: id.startsWith('takeout') ? 'Player colour' : 'Winner\'s colour'
      })),
      h('button', { type: 'button', class: 'fm-link-row', onclick: () => select({ kind: 'transition', id }) },
        h('span', { class: 'fm-link-label' }, 'Comes in with'),
        h('span', { class: 'fm-link-value' }, transitionSummary(id)),
        h('span', { class: 'fm-link-go', 'aria-hidden': 'true' }, 'Edit ›')),
      h('div', { class: 'fm-panel-actions' },
        h('button', { type: 'button', class: 'ui-btn ui-btn-primary', onclick: () => tryOnLights('step', id) }, tryLabel()),
        h('label', { class: 'fm-copy' }, h('span', { class: 'visually-hidden' }, 'Copy look from'),
          h('select', { class: 'ui-select', onchange: e => {
            const from = e.target.value;
            if (from) change(d => { d.steps[id].effect = { ...clone(d.steps[from].effect), enabled: d.steps[id].effect.enabled, duration: d.steps[id].effect.duration }; });
          } }, h('option', { value: '' }, 'Copy look from…'), ...others.map(s => h('option', { value: s.id }, s.label))))))];
}

function transitionSummary(id) {
  const tr = trOf(id);
  return tr.style === 'instant' ? 'Cut' : `${transitionLabel(tr.style)} · ${seconds(tr.duration)}`;
}

function transitionPanel(key) {
  const id = stepOfKey(key);
  const meta = stepMeta(id);
  const view = currentView();
  const arrows = EDGES[view].filter(e => edgeKey(e) === key).length;
  const prev = beforeOf(key);
  const before = prev ? stepMeta(prev).label : 'Waiting';
  return [
    h('div', { class: 'fm-panel-head' },
      h('div', {}, h('span', { class: 'fm-kicker' }, 'Transition'), h('h2', { class: 'fm-panel-title' }, key.includes('<') ? `${before} → ${meta.label}` : `Into ${meta.label}`))),
    h('p', { class: 'fm-panel-help' }, key.includes('<')
      ? `How the strip changes from ${before.toLowerCase()} to the ${meta.label.toLowerCase()} look. Only this arrow changes.`
      : `How the strip changes to the ${meta.label.toLowerCase()} look${arrows > 1 ? ' (the arrows from the previous player, highlighted)' : ''}.`),
    h('div', { class: 'fm-hero' },
      h('div', { class: 'fm-hero-labels' }, h('span', {}, before), h('span', {}, '→'), h('span', {}, meta.label)),
      strip(transitionFrame(key), { leds: 60, cls: 'fm-strip fm-strip-hero', ring: true })),
    section('Style', ...transitionEditor(key)),
    h('div', { class: 'fm-panel-actions' },
      h('button', { type: 'button', class: 'ui-btn ui-btn-primary', onclick: () => tryOnLights('step', key) }, tryLabel()),
      h('button', { type: 'button', class: 'ui-btn', onclick: () => select({ kind: 'step', id }) }, `Edit the ${meta.label} look`))
  ];
}

// Save the standby timers (shared with Settings > Power) and redraw the chart
async function saveStandby(patch) {
  const o = page.overview;
  const s = { ...(o.standby || {}), match_end_to_waiting: !!o.match_end_to_waiting, ...patch };
  try {
    const r = await api.post('/api/flow/standby', s);
    o.standby = { dim_on: r.inactivity_timeout_enabled, dim_minutes: r.inactivity_timeout_minutes,
      off_on: r.idle_power_off_enabled, off_minutes: r.idle_power_off_minutes, dim_brightness: r.idle_dimming_brightness };
    o.match_end_to_waiting = r.disconnect_udp_on_match_end;
    if (window.appState) {
      for (const k of ['inactivity_timeout_enabled', 'inactivity_timeout_minutes', 'idle_power_off_enabled',
        'idle_power_off_minutes', 'disconnect_udp_on_match_end', 'idle_dimming_brightness']) window.appState[k] = r[k];
    }
    toast.success('Standby saved');
  } catch (err) { toast.error(err); }
  render();
}

function minutesField(label, value, enabled, onset) {
  const input = h('input', { type: 'number', class: 'input-text fm-minutes', min: 1, max: 240, value, disabled: !enabled,
    'aria-label': label,
    onchange: e => { const v = Math.max(1, Math.min(240, parseInt(e.target.value, 10) || value)); if (v !== value) onset(v); else e.target.value = value; } });
  return h('label', { class: 'fm-minutes-row' }, h('span', {}, 'after'), input, h('span', {}, 'min'));
}

// Dimmed brightness is stored 0-255 and shown as a percentage; an unchanged percentage keeps the exact value
function dimPercentField(s) {
  const saved = s.dim_brightness ?? 50;
  const shown = Math.round((saved / 255) * 100);
  const input = h('input', { type: 'number', class: 'input-text fm-minutes', min: 0, max: 100, value: shown, disabled: !s.dim_on,
    'aria-label': 'Light strip brightness when dimmed, in percent',
    onchange: e => {
      const pct = Math.max(0, Math.min(100, parseInt(e.target.value, 10)));
      if (Number.isNaN(pct) || pct === shown) { e.target.value = shown; return; }
      saveStandby({ dim_brightness: Math.round((pct / 100) * 255) });
    } });
  return h('label', { class: 'fm-minutes-row', title: 'How bright the light strips are while dimmed' }, h('span', {}, 'to'), input, h('span', {}, '%'));
}

// The same actions the timers run, on the real lights right now
async function standbyTest(kind) {
  const done = { dim: 'Lights dimmed', off: 'Lights switched off', wake: 'Lights back on' }[kind];
  try {
    const r = await api.post(`/api/power/test_${kind}`, {});
    if (r?.status === 'warning') toast.warning(r.message || done);
    else toast.success(done);
  } catch (err) { toast.error(err); }
}

function standbyPanel() {
  const s = page.overview.standby || {};
  const line = (label, ...cells) => h('div', { class: 'fm-standby-line' }, h('span', { class: 'fm-standby-label' }, label), ...cells);
  return [
    h('div', { class: 'fm-panel-head' }, h('div', {}, h('span', { class: 'fm-kicker' }, 'Standby'), h('h2', { class: 'fm-panel-title' }, 'When nobody plays'))),
    h('p', { class: 'fm-panel-help' }, 'After a while without darts the lights dim, then switch off (counted from the last dart). Applies to every profile and saves right away.'),
    section(null,
      line('Dim', onOff(!!s.dim_on, v => saveStandby({ dim_on: v }), 'Dimming on or off'),
        minutesField('Dim after minutes', s.dim_minutes, s.dim_on, v => saveStandby({ dim_minutes: v })), dimPercentField(s)),
      line('Lights off', onOff(!!s.off_on, v => saveStandby({ off_on: v }), 'Switching off on or off'),
        minutesField('Switch off after minutes', s.off_minutes, s.off_on, v => saveStandby({ off_minutes: v }))),
      line('Match ends', onOff(!!page.overview.match_end_to_waiting, v => saveStandby({ match_end_to_waiting: v }), 'Back to waiting when a match ends'),
        h('span', { class: 'fm-panel-help' }, 'Back to Waiting')),
      line('Test', h('div', { class: 'fm-standby-tests' },
        h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => standbyTest('dim'), title: 'Same as when the dim timer runs out' }, 'Dim'),
        h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => standbyTest('off'), title: 'Same as when the switch-off timer runs out' }, 'Off'),
        h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => standbyTest('wake') }, 'On'))))
  ];
}

function hitPanel(id) {
  const meta = hitMeta(id);
  const hit = page.draft.hits[id];
  const setEffect = (fn, done = true) => change(d => fn(d.hits[id]), { rerender: done });
  const help = {
    single: 'Any single.', double: 'Any double.', triple: 'Any triple.', bullseye: 'The bullseye (50).',
    miss: 'A dart that misses the board.', bust: 'A bust.', ton: 'A visit of 100 to 139. Plays instead of its last dart.',
    ton40: 'A visit of 140 to 179. Plays instead of its last dart.', '180': 'Three triple 20s.'
  }[id];
  return [
    h('div', { class: 'fm-panel-head' }, h('h2', { class: 'fm-panel-title' }, `Hit: ${meta.label}`),
      onOff(hit.enabled, v => setEffect(e => { e.enabled = v; }), `${meta.label} on or off`)),
    h('p', { class: 'fm-panel-help' }, `${help} Plays on top of the current look and fades back into it.`),
    h('div', { class: hit.enabled ? '' : 'fm-dim' },
      section('Look', ...lookEditor(hit, { setEffect, play: playOnClick('hit', id), timed: true, playerChoice: true, playerWord: 'Player colour', isHit: true })),
      h('div', { class: 'fm-panel-actions' },
        h('button', { type: 'button', class: 'ui-btn ui-btn-primary', onclick: () => tryOnLights('hit', id) }, tryLabel())))
  ];
}

function playersPanel() {
  const rows = page.draft.players.map((p, i) => h('div', { class: 'fm-player' },
    h('span', { class: 'fm-player-num' }, String(i + 1)),
    colourPicker({ value: hex(p.color), label: `Player ${i + 1} colour`,
      oninput: c => change(d => { d.players[i].color = c; }, { rerender: false }),
      onchange: c => change(d => { d.players[i].color = c; }) }),
    h('input', { type: 'text', class: 'ui-input fm-player-name', value: p.name || '', placeholder: 'Any player', maxlength: 40,
      'aria-label': `Name for colour ${i + 1}`,
      oninput: e => change(d => { d.players[i].name = e.target.value; }, { rerender: false }),
      onchange: () => render() }),
    h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => tryOnLights('step', 'turn', { player: i }) }, 'Try')));
  return [
    h('div', { class: 'fm-panel-head' }, h('h2', { class: 'fm-panel-title' }, 'Player colours')),
    h('p', { class: 'fm-panel-help' }, 'Players get these colours in match order. Type a name to keep a colour for that player (part of the name is enough). With more than six players the colours repeat.'),
    section(null, ...rows)
  ];
}

function idleSummary() {
  const idle = page.draft.idle || IDLE_DEFAULT;
  if (!idle.on) return 'Off';
  wledEffects();
  return page.wledEffects?.find(e => e.id === idle.fx)?.name || (idle.fx === 0 ? 'Solid' : 'WLED effect');
}

// Waiting: the profile's idle effect, one from the WLED library. WLED plays it itself between games;
// every segment that gets this profile in Setup is set to it (and again whenever the profile is saved).
const IDLE_DEFAULT = { on: true, fx: 9, speed: 128, intensity: 128, brightness: 100, colors: [[0, 255, 157], [0, 0, 0], [0, 0, 0]] };

function wledEffects() {
  if (page.wledEffects) return page.wledEffects;
  if (!page.wledEffectsLoading) {
    page.wledEffectsLoading = true;
    // Any controller's library will do (they share WLED's list); without one the bundled list is used
    loadEffects(page.overview.lights?.[0]?.ip || '').then(list => {
      page.wledEffects = list;
      if (page.selected?.kind === 'waiting') render();
    });
  }
  return null;
}

// A new effect with several colours would otherwise play its extra colours in black: give every colour it uses that is
// still black a default of its own (colour 1 stays as chosen)
const IDLE_EXTRA_COLOURS = [null, [255, 70, 140], [70, 130, 255]];
function fillIdleColours(idle, effect) {
  idle.colors ||= [[0, 255, 157], [0, 0, 0], [0, 0, 0]];
  for (const { slot } of effect.colorSlots || []) {
    const c = idle.colors[slot];
    if (IDLE_EXTRA_COLOURS[slot] && (!c || (c[0] === 0 && c[1] === 0 && c[2] === 0))) idle.colors[slot] = [...IDLE_EXTRA_COLOURS[slot]];
  }
}

// The waiting look plays on the selected segment's controller while you edit it; nothing is saved until Save.
// One request at a time, the latest state wins.
let idleSending = false;
let idleAgain = false;
async function previewIdle() {
  const seg = currentSeg();
  const idle = page.draft?.idle;
  if (!seg || !idle || !isOnline(seg.ip)) return;
  if (idleSending) { idleAgain = true; return; }
  idleSending = true;
  try {
    await api.post('/api/wled/preview', {
      ip: seg.ip, on: true, transition: 0,
      seg: [{ id: seg.id ?? 0, on: idle.on, bri: Math.round(idle.brightness / 100 * 255), fx: idle.fx, sx: idle.speed, ix: idle.intensity, pal: 0,
        col: idle.colors.map(c => [c[0], c[1], c[2], 0]), sel: true }]
    });
  } catch (err) {
    // Best effort; saving reports errors
  } finally {
    idleSending = false;
    if (idleAgain) { idleAgain = false; previewIdle(); }
  }
}
function idleChange(mutator, opts) {
  change(mutator, opts);
  previewIdle();
}

function waitingPanel() {
  page.draft.idle ||= structuredClone(IDLE_DEFAULT);
  const idle = page.draft.idle;
  const head = [
    h('div', { class: 'fm-panel-head' }, h('h2', { class: 'fm-panel-title' }, 'Waiting/Idle'),
      onOff(idle.on, v => idleChange(d => { d.idle.on = v; }), 'Lights on between games')),
    h('p', { class: 'fm-panel-help' }, 'What the strips show between games: an effect from the controller\'s WLED library. The controller plays it on its own. Every segment with these lights gets it when you save.'),
    !idle.on && h('p', { class: 'form-hint' }, 'The strips stay dark between games.')
  ];
  const effects = wledEffects();
  if (!effects) return [...head, h('p', { class: 'form-hint' }, 'Loading the WLED effects…')];
  const meta = effects.find(e => e.id === idle.fx) || { id: idle.fx, name: `Effect ${idle.fx}`, colorSlots: [], speed: true, intensity: true };
  const slots = meta.colorSlots || [];
  return [...head,
    idle.on && compact(section(null,
      h('div', { class: 'fm-field' }, h('span', { class: 'form-label' }, 'Effect'),
        wledEffectPicker(effects, idle.fx, effect => idleChange(d => { d.idle.fx = effect.id; fillIdleColours(d.idle, effect); }))),
      slots.length
        ? h('div', { class: 'fm-colours' }, ...slots.map(slot => colourField(slot.label || 'Colour', idle.colors[slot.slot] || [0, 0, 0],
          (rgb, done) => idleChange(d => { d.idle.colors[slot.slot] = rgb; }, { rerender: done }))))
        : h('p', { class: 'form-hint' }, 'This effect uses its own colours.'),
      rangeField('Brightness', { min: 0, max: 100, step: 1, value: idle.brightness, format: v => `${v}%`,
        onset: (v, done) => idleChange(d => { d.idle.brightness = v; }, { rerender: done }) }),
      meta.speed && rangeField(meta.speedLabel || 'Speed', { min: 0, max: 255, step: 1, value: idle.speed, format: v => String(v),
        onset: (v, done) => idleChange(d => { d.idle.speed = v; }, { rerender: done }) }),
      meta.intensity && rangeField(meta.intensityLabel || 'Intensity', { min: 0, max: 255, step: 1, value: idle.intensity, format: v => String(v),
        onset: (v, done) => idleChange(d => { d.idle.intensity = v; }, { rerender: done }) })))
  ].filter(Boolean);
}

function locatorCheck() {
  const rings = tryTargets().filter(s => s.role !== 'ambient');
  if (!rings.length) return h('p', { class: 'form-hint' }, 'Add a controller to check the hit locator.');
  return h('div', { class: 'fm-locator' },
    h('p', { class: 'form-hint' }, 'Check it once: "Show 20" should light the top of the board, "Show 6" the right side. If 6 lights up on the left, switch the direction. Strips that cover only part of the board: choose Off.'),
    ...rings.map(seg => seg.shape === 'line' ? h('div', { class: 'fm-locator-row' },
      h('span', { class: 'fm-locator-name' }, `${seg.controller} · ${seg.name}`),
      h('span', { class: 'form-hint' }, 'A line: the hit locator needs a loop around the board.')) : h('div', { class: 'fm-locator-row' },
      h('span', { class: 'fm-locator-name' }, `${seg.controller} · ${seg.name}`),
      h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => tryOnLights('locator', 'turn', { number: 20, ip: seg.ip, segment_id: seg.id }) }, 'Show 20'),
      h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => tryOnLights('locator', 'turn', { number: 6, ip: seg.ip, segment_id: seg.id }) }, 'Show 6'),
      seg.id !== null && segmented(['cw', 'ccw', 'off'], seg.locator === false ? 'off' : seg.clockwise === false ? 'ccw' : 'cw', async v => {
        try {
          await api.post('/api/flow/segment-direction', { ip: seg.ip, segment_id: seg.id, direction: v });
          await window.loadConfig();
          await loadOverview();
          render();
        } catch (err) { toast.error(err); }
      }, { cw: 'Clockwise', ccw: 'Anticlockwise', off: 'Off (not around the board)' }))));
}

// Experimental: shown switched off and locked until it is ready (the server ignores the profile setting too)
function lockedOff(label) {
  const el = onOff(false, () => {}, label);
  el.classList.add('is-locked');
  el.querySelector('input').disabled = true;
  return el;
}

function profilePanel() {
  return [
    h('div', { class: 'fm-panel-head' }, h('h2', { class: 'fm-panel-title' }, 'Profile settings')),
    h('p', { class: 'fm-panel-help' }, 'Click any part of the chart to change it. Changes only affect this segment.'),
    section('Hit locator',
      h('div', { class: 'fm-toggle-row' }, lockedOff('Hit locator'), h('span', { class: 'fm-experimental' }, 'Experimental')),
      h('p', { class: 'form-hint' }, 'Lights the part of the strip next to the number that was hit, in the player\'s colour. Still experimental, so it can\'t be switched on yet.'))
  ];
}

function inspector() {
  const sel = page.selected || { kind: 'profile' };
  let body;
  if (sel.kind === 'step') body = stepPanel(sel.id);
  else if (sel.kind === 'transition') body = transitionPanel(sel.id);
  else if (sel.kind === 'hit') body = hitPanel(sel.id);
  else if (sel.kind === 'players') body = playersPanel();
  else if (sel.kind === 'waiting') body = waitingPanel();
  else if (sel.kind === 'standby') body = standbyPanel();
  else body = profilePanel();
  // Title, help and preview on one side; the controls on the other (side by side under a horizontal chart)
  const parts = [sel.kind !== 'profile' && h('button', { type: 'button', class: 'ui-btn-link fm-back', onclick: () => select({ kind: 'profile' }) }, '← Profile settings'), ...body].filter(Boolean);
  const isIntro = el => /\b(fm-back|fm-panel-head|fm-panel-help|fm-hero|fm-off-note)\b/.test(el.className || '');
  return h('aside', { class: `fm-inspector card fm-inspector-${currentView()}`, id: 'fmInspector', 'aria-label': 'Edit' },
    h('div', { class: 'fm-insp-intro' }, ...parts.filter(isIntro)),
    h('div', { class: 'fm-insp-body' }, ...parts.filter(el => !isIntro(el))));
}

// --- page --------------------------------------------------------------------

// --- segment bar and editor head --------------------------------------------

// A controller's RGB outputs (one per GPIO pin), each with its segments; light strips play no lights, so they're left
// out. Zones named "<strip> · <zone>" (WLED keeps them as "<strip> - <zone>") show the strip name once and the zone
// names on the buttons.
function outputs(dev) {
  const byPin = new Map();
  for (const seg of dev.segments.filter(sg => !sg.light_strip && sg.shape !== 'matrix')) {
    const key = seg.gpio || `seg-${seg.id}`;
    if (!byPin.has(key)) byPin.set(key, { gpio: seg.gpio, segs: [] });
    byPin.get(key).segs.push(seg);
  }
  return [...byPin.values()].map(out => {
    const sep = [' · ', ' - '].find(sp => {
      const prefix = out.segs[0].name.split(sp)[0];
      return out.segs.length > 1 && out.segs.every(seg => seg.name.startsWith(prefix + sp) && seg.name.length > prefix.length + sp.length);
    });
    const prefix = sep ? out.segs[0].name.split(sep)[0] : null;
    return { ...out, strip: prefix, label: seg => (prefix ? seg.name.slice(prefix.length + sep.length) : seg.name) };
  });
}

// A segment's colour: its place among the controller's RGB segments, as on the controller page
function toneOf(dev, seg) {
  return dev.segments.filter(sg => !sg.light_strip && sg.start < seg.start).length;
}

// A segment is one piece of its strip's bar, in its colour from the controller page
function segButton(dev, seg, label, cur, tone) {
  const full = { ...seg, ip: dev.ip, controller: dev.name };
  const on = !!cur && segKey(full) === segKey(cur);
  return h('button', {
    type: 'button', class: `fm-segbar-seg${on ? ' is-on' : ''}`, 'aria-pressed': String(on),
    dataset: { tone }, title: [dev.name, seg.name, seg.gpio].filter(Boolean).join(' · '), onclick: () => selectSegment(full)
  }, label);
}

// A row per controller: its name, then each GPIO output as one connected bar of its segments. Offline controllers
// show dimmed when Settings asks for them.
function segmentBar() {
  const o = page.overview;
  if (!allSegments().length) {
    return h('div', { class: 'fm-segbar' }, h('p', { class: 'fm-segbar-empty' }, 'No controller yet. ',
      h('a', { class: 'card-link', href: '/setup/controllers', 'data-link': true }, 'Add one in Setup')));
  }
  const cur = currentSeg();
  const devs = o.lights.filter(dev => outputs(dev).length);
  const shown = devs.filter(dev => showOffline() || isOnline(dev.ip));
  return h('div', { class: 'fm-segbar', role: 'group', 'aria-label': 'Your lights' },
    !shown.length && h('span', { class: 'fm-segbar-empty' }, 'No controller online'),
    ...shown.map(dev => h('div', { class: `fm-segbar-ctl${isOnline(dev.ip) ? '' : ' is-offline'}` },
      h('span', { class: 'fm-segbar-dev', title: isOnline(dev.ip) ? dev.ip : `${dev.ip} · offline` }, dev.name),
      h('div', { class: 'fm-segbar-outs' }, ...outputs(dev).map(out => h('div', { class: 'fm-segbar-out', role: 'group', 'aria-label': out.strip || out.gpio || dev.name, title: out.gpio || null },
        out.strip && h('span', { class: 'fm-segbar-name' }, out.strip),
        ...out.segs.map(seg => segButton(dev, seg, out.label(seg), cur, String(toneOf(dev, seg) % 8)))))))));
}

function toggleMenu(kind) {
  page.menu = page.menu?.kind === kind ? null : (kind === 'copy' ? { kind, tab: 'from', to: [] } : { kind });
  render();
}

function segRow(s, onclick) {
  return h('button', { type: 'button', class: 'fm-menu-item', onclick },
    h('span', {}, s.name), h('span', { class: 'fm-menu-sub' }, s.controller));
}

function copyMenu() {
  const m = page.menu;
  const cur = currentSeg();
  const others = allSegments().filter(s => segKey(s) !== segKey(cur));
  if (!others.length) return [h('p', { class: 'fm-menu-empty' }, 'No other segment yet')];
  const tab = (id, label) => h('button', { type: 'button', class: m.tab === id ? 'is-on' : '', 'aria-pressed': String(m.tab === id),
    onclick: () => { page.menu = { ...m, tab: id }; render(); } }, label);
  const tabs = h('div', { class: 'fm-menu-tabs' }, tab('from', 'From'), tab('to', 'To'));
  if (m.tab === 'from') return [tabs, ...others.map(s => segRow(s, () => copyFrom(s)))];
  const picked = others.filter(s => m.to.includes(segKey(s)));
  return [tabs,
    ...others.map(s => h('label', { class: 'fm-menu-item' },
      h('input', { type: 'checkbox', checked: m.to.includes(segKey(s)), onchange: e => {
        page.menu = { ...m, to: e.target.checked ? [...m.to, segKey(s)] : m.to.filter(k => k !== segKey(s)) };
        render();
      } }),
      h('span', {}, s.name), h('span', { class: 'fm-menu-sub' }, s.controller))),
    h('div', { class: 'fm-menu-foot' },
      h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: () => { page.menu = { ...m, to: others.map(segKey) }; render(); } }, 'All'),
      h('button', { type: 'button', class: 'ui-btn ui-btn-sm ui-btn-primary', disabled: !picked.length, onclick: () => copyTo(picked) },
        picked.length ? `Copy to ${picked.length}` : 'Copy to …'))];
}

function presetsMenu() {
  const m = page.menu;
  const o = page.overview;
  const mine = o.user_presets || [];
  const foot = m.naming
    ? h('form', { class: 'fm-menu-foot', onsubmit: e => { e.preventDefault(); savePreset(e.target.elements.name.value); } },
      h('input', { class: 'ui-input', name: 'name', maxlength: 40, placeholder: 'Club night', 'aria-label': 'Preset name', autofocus: true }),
      h('button', { type: 'submit', class: 'ui-btn ui-btn-sm ui-btn-primary' }, 'Save'))
    : h('div', { class: 'fm-menu-foot' }, h('button', { type: 'button', class: 'ui-btn ui-btn-sm fm-menu-wide',
      onclick: () => { page.menu = { ...m, naming: true, err: '' }; render(); } }, `Save ${currentSeg()?.name || 'this look'} as preset`));
  return [
    h('span', { class: 'fm-menu-k' }, 'Built-in'),
    ...o.presets.map(p => h('button', { type: 'button', class: 'fm-menu-item', title: p.summary, onclick: () => usePreset({ preset: p.id }, p.name) },
      h('span', {}, p.name))),
    h('span', { class: 'fm-menu-k' }, 'Yours'),
    ...(mine.length ? mine.map(p => h('div', { class: 'fm-menu-row' },
      h('button', { type: 'button', class: 'fm-menu-item', onclick: () => usePreset({ mine: p.name }, p.name) }, h('span', {}, p.name)),
      h('button', { type: 'button', class: 'fm-menu-x', 'aria-label': `Delete preset ${p.name}`, title: 'Delete preset', onclick: () => deletePreset(p.name) }, '×')))
      : [h('p', { class: 'fm-menu-empty' }, 'None yet')]),
    foot,
    m.err && h('p', { class: 'fm-menu-err', role: 'alert' }, m.err)
  ];
}

// One row: the selected segment, where its look came from, Copy and Presets, and the status
function editorHead() {
  const cur = currentSeg();
  const menuBtn = (kind, label) => h('button', { type: 'button', class: 'ui-btn ui-btn-sm fm-menu-btn', 'aria-expanded': String(page.menu?.kind === kind),
    onclick: () => toggleMenu(kind) }, label, ' ▾');
  return h('header', { class: `fm-profile-bar fm-profile-bar-${currentView()}` },
    h('div', { class: 'fm-bar-main' },
      h('h1', { class: 'page-title' }, 'Lights'),
      segmentBar(),
      page.draft.origin && h('span', { class: 'fm-origin' }, page.draft.origin),
      cur && h('div', { class: 'fm-head-actions' },
        menuBtn('copy', 'Copy'), menuBtn('presets', 'Presets'),
        page.menu && h('div', { class: 'fm-menu', role: 'dialog', 'aria-label': page.menu.kind === 'copy' ? 'Copy' : 'Presets' },
          ...(page.menu.kind === 'copy' ? copyMenu() : presetsMenu())))),
    h('div', { class: 'fm-top-end' }, statusLine(),
      h('div', { class: 'savebar fm-savebar', id: 'fmSavebar', hidden: !isDirty() },
        h('span', { class: 'savebar-note' }, 'Unsaved changes'),
        h('button', { type: 'button', class: 'ui-btn ui-btn-sm', onclick: discard }, 'Discard'),
        h('button', { type: 'button', class: 'ui-btn ui-btn-sm ui-btn-primary', onclick: save }, 'Save'))));
}

function statusLine() {
  const notes = statusNotes();
  // Nothing to say when all is well
  if (!notes.length) return null;
  return h('ul', { class: 'fm-status', 'aria-label': 'Status' }, ...notes.map(n => h('li', { class: `fm-note fm-note-${n.tone}` },
    n.select
      ? h('button', { type: 'button', class: 'fm-note-btn', onclick: () => select(n.select) }, n.text)
      : h('span', {}, n.text),
    n.link && h('a', { class: 'card-link', href: n.link[1], 'data-link': true }, n.link[0]),
    n.action && h('button', { type: 'button', class: 'ui-btn-link', onclick: n.action[1] }, n.action[0]))));
}

function renderSavebar() {
  const bar = document.getElementById('fmSavebar');
  if (bar) bar.hidden = !isDirty();
}

function render() {
  const root = page.root;
  if (!root) return;
  if (!page.overview || !page.draft) {
    root.replaceChildren(h('p', { class: 'detail-empty' }, page.loading ? 'Loading…' : 'The flow could not be loaded.'));
    return;
  }
  const scroll = document.getElementById('fmInspector')?.scrollTop || 0;
  root.replaceChildren(
    editorHead(),
    h('div', { class: `fm-layout fm-layout-${currentView()}` }, h('div', { class: 'fm-chart-card card' }, chart()), inspector()));
  const insp = document.getElementById('fmInspector');
  if (insp) insp.scrollTop = scroll;
  if (page.menu?.naming) root.querySelector('.fm-menu input[name="name"]')?.focus();
}

// --- live follow -------------------------------------------------------------

let hitTimer = null;

function onTelemetry(msg) {
  if (msg.type !== 'game_flow_state' || !page.root) return;
  page.live = msg.ended ? null : { step: msg.phase, player: msg.colour ?? msg.player };
  if (msg.hit) {
    page.liveHit = msg.hit;
    clearTimeout(hitTimer);
    hitTimer = setTimeout(() => { page.liveHit = null; updateLive(); }, 900);
  }
  updateLive();
}

// Update live highlights without rebuilding the page (keeps inputs and focus)
function updateLive() {
  const root = page.root;
  if (!root || !root.isConnected) return;
  const liveP = page.live && ['turn', 'takeout', 'takeout_in_progress'].includes(page.live.step) ? page.live.player : null;
  root.querySelectorAll('.fc-node[data-step]').forEach(el => {
    let on = page.live?.step === el.dataset.step;
    if (on && el.dataset.step === 'turn') on = (el.dataset.node === 'p1') === ((page.live.player || 0) % 2 === 0);
    el.classList.toggle('is-live', on);
  });
  root.querySelectorAll('.fc-pdot').forEach((el, i) => el.classList.toggle('is-live', liveP === i));
  root.querySelectorAll('.fc-chip').forEach(el => el.classList.toggle('is-flash', page.liveHit === el.dataset.hit));
}

export function initFlowMatrix() {
  window.flowPage = { isDirty, save, discard };
  window.addEventListener('resize', () => {
    const wanted = currentView();
    if (page.root?.isConnected && !page.root.querySelector(`.fc-${wanted}`)) render();
  });
  window.renderFlowMatrix = () => {
    page.root = document.getElementById('flowMatrixRoot');
    refresh();
  };
  window.onFlowTelemetry = onTelemetry;
  // A click elsewhere or Escape closes the Copy / Presets menu
  document.addEventListener('click', e => {
    if (page.menu && page.root?.isConnected && !e.target.closest('.fm-menu, .fm-menu-btn')) { page.menu = null; render(); }
  });
  document.addEventListener('keydown', e => {
    if (e.key === 'Escape' && page.menu) { page.menu = null; render(); }
  });
}
