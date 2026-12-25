// AutoGlow 2 - Studio page: the broadcast as a timeline. Over the preview the match in the order it plays
// on the TV; picking a step plays it in the preview. Next to it one list (studio-parts.js, "Settings as a
// list"): what that step has, the look, and the way to the cameras and screens, which take the whole page.
// Texts are changed by clicking them in the preview. Changes save by themselves; "Show on TVs" plays the
// step on every screen. The event preset at the top keeps the look and texts with the Dashboard's, per event.
// The broadcast itself is web/studio/live.html; it reads the same settings from /api/studio. TVs open /tv
// (web/studio/start.html); Studio › Screens (studio-screens.js) shows them all.

import { h } from '../core/dom.js';
import { toast } from '../core/toast.js';
import * as core from './studio-core.js';
import { cue, editToken, endDraft, flush, focusText, icon, loadSettings, onPickText, play, saveMark } from './studio-core.js';
import { cfgGroup, cfgLine, cfgRow, layoutRow, linkRow, lookPicker, partSwitches, popover, statusDots, textCount, textItems, textRow, textsEditor, tvTop } from './studio-parts.js';
import { presetBar } from './event-presets.js';
import { camerasPanel, stopCameras } from './studio-cameras.js';
import { matchPanel } from './studio-match.js';
import { outputsNow, screensPanel, stopScreens } from './studio-screens.js';

const $ = id => document.getElementById(id);

// play: the scene the step shows; spot: a text the preview points at instead; groups: its texts
const STAGES = [
  { id: 'idle', label: 'Idle', icon: 'moon', note: 'Between matches', play: 'idle', groups: ['Event', 'Logo', 'Idle screen'] },
  { id: 'upnext', label: 'Up next', icon: 'users', note: 'Two players in the Autodarts lobby', spot: 'lobby_kicker', groups: ['Up next'], match: true },
  { id: 'bulloff', label: 'Bull-off', icon: 'target', note: 'Who throws first', play: 'bulloff', groups: ['Bull-off'] },
  { id: 'intro', label: 'Intro', icon: 'swords', note: 'The match starts', play: 'intro', groups: ['Player intro'] },
  { id: 'live', label: 'Live', icon: 'play', note: 'During the legs', play: 'live', groups: ['Scoreboard', 'Player card', 'Darts of the visit', 'Mini dartboard', 'Big moments'], live: true },
  { id: 'leg', label: 'Leg', icon: 'flag', note: 'After each leg', play: 'leg', groups: ['Cards'] },
  { id: 'match', label: 'Match end', icon: 'trophy', note: 'The winner', play: 'match', groups: ['Statistics'] }
];
// These take the whole page
const SETUP = [
  { id: 'cameras', label: 'Cameras', icon: 'video', note: 'Board and player, as the screens show them' },
  { id: 'screens', label: 'Screens', icon: 'tv', note: 'Where the Studio plays and how well' }
];
// Moments that interrupt the live scoreboard
const MOMENTS = [{ id: '180', label: '180', icon: 'flame' }, { id: 'bust', label: 'Bust', icon: 'x' }, { id: 'stinger', label: 'Transition', icon: 'shuffle' }];
// The overlay parts each step has (studio-parts.js PARTS)
const PARTS_OF = { idle: ['blur'], intro: ['intro'], live: ['overlay', 'player_card', 'visit', 'dartboard'] };
const DEFAULT_TITLE = 'AutoGlow Darts Studio';
const PLAY_THROUGH_MS = 4500;
const STATUS_MS = 2000;

let page = null;            // the built page; built on the first visit
let currentId = 'idle';     // the step (or cameras, screens) shown, kept between visits
let stepId = 'idle';        // the step to go back to from there
let scene = null;           // what "Show on TVs" plays: the step's scene or a moment
let statusTimer = null;
let playTimer = null;
let lastState = null;
let matchView = null;

const stepOf = id => STAGES.find(s => s.id === id) || SETUP.find(s => s.id === id);

// quiet: back after a highlight, without the transition
function showStage(stage, quiet = false) {
  if (stage.play) play(stage.play, quiet);
  else if (stage.spot) focusText(stage.spot, stage.label);
}

// --- The TV button: the output's address and how to open it ----------------------------------------
function tvButton() {
  const btn = h('button', { type: 'button', class: 'stu-btn', 'data-pop': '', title: 'Output for the TV or OBS' }, icon('tv', 16), 'TV');
  // An address with its copy button
  const address = url => {
    const copy = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Copy', 'aria-label': 'Copy the address' }, icon('copy', 16));
    copy.addEventListener('click', () => navigator.clipboard?.writeText(url).then(() => toast.success('Output address copied.'), () => toast.info(url)));
    return h('div', { class: 'stu-tv-url' }, h('code', {}, url), copy);
  };
  btn.addEventListener('click', () => {
    // Every open screen, QR code, Play on TV, HDMI: Studio › Screens
    const screensBtn = h('button', { type: 'button', class: 'stu-btn', title: 'Every open screen, the QR code, Play on TV and this PC\'s screens' }, icon('tv', 14), 'Screens');
    screensBtn.addEventListener('click', () => { document.querySelector('.stu-pop')?.remove(); page?.select('screens'); });
    const url = core.settings.output_url || `${location.origin}/studio/live`;
    // /tv picks per screen: the full page, the light page, or one video drawn by this PC (web/studio/start.html)
    const tv = core.settings.tv_url || `${location.origin}/tv`;
    popover(btn, h('div', { class: 'stu-tv' },
      h('span', { class: 'stu-h', title: 'Each TV gets what it can play: the full page, a lighter page, or one video drawn by this PC. It remembers what worked.' }, 'Open this on a TV'),
      address(tv),
      h('span', { class: 'stu-h' }, 'In OBS or on a PC'),
      address(url),
      h('div', { class: 'stu-row' },
        h('a', { class: 'stu-btn', href: '/studio/live', target: '_blank', rel: 'noopener', title: '1920×1080. Double-click it for fullscreen; add ?chroma=green for a green background.' }, icon('external', 14), 'Output'),
        h('a', { class: 'stu-btn', href: '/studio/live?demo=1', target: '_blank', rel: 'noopener', title: 'With a made-up match, for trying looks' }, icon('external', 14), 'Demo'),
        screensBtn)));
  });
  return btn;
}

// --- The page ------------------------------------------------------------------------------------
function build(host) {
  // The list: the step's own settings, then what holds for the whole Studio
  const stepBox = h('div', { class: 'cfg-part' });
  const places = h('div', { class: 'cfg-part' });
  const panel = h('div', { class: 'cfg-all' }, stepBox, cfgGroup('Look', lookPicker()), places);
  const wide = h('div', { class: 'stu-wide' });
  const sendScene = h('span', { class: 'stu-send-scene' });
  const sendBtn = h('button', { type: 'button', class: 'stu-btn stu-send', title: 'Plays on every open output right away, also during a game; the game takes over again after a few seconds' }, icon('tv', 16), 'Show on TVs', sendScene);
  const playBtn = h('button', { type: 'button', class: 'stu-btn stu-play', title: 'Walk through the whole show in the preview' }, icon('play', 16), 'Play through');
  const frame = h('iframe', { src: 'about:blank', title: 'Studio preview (demo match): click a text to change it', allow: 'camera; fullscreen', tabindex: '-1' });
  const dots = statusDots(state => { lastState = state; matchView?.update(state); });
  const bar = presetBar({
    beforeSwitch: flush,
    afterSwitch: async () => { endDraft(); await loadSettings(); select(currentId); },
    suggestName: () => (core.settings.title && core.settings.title !== DEFAULT_TITLE ? core.settings.title : '')
  });

  const showEl = h('div', { class: 'stu-group stu-show', role: 'tablist', 'aria-label': 'The show' }, h('span', { class: 'stu-pill' }), h('span', { class: 'stu-progress' }),
    ...STAGES.map(it => {
      const b = h('button', { type: 'button', role: 'tab', class: 'stu-stage', 'data-id': it.id, title: it.note }, icon(it.icon, 22), h('span', {}, it.label));
      b.addEventListener('click', () => { stopPlayThrough(); select(it.id); });
      return b;
    }));
  const placePill = () => {
    const btn = showEl.querySelector('.stu-stage.is-on');
    showEl.classList.toggle('has-pill', !!btn);
    if (!btn) return;
    const pill = showEl.querySelector('.stu-pill');
    pill.style.left = `${btn.offsetLeft}px`;
    pill.style.width = `${btn.offsetWidth}px`;
    // On a narrow screen the steps scroll sideways: keep the chosen one in view
    if (showEl.scrollWidth > showEl.clientWidth) showEl.scrollTo({ left: btn.offsetLeft - showEl.clientWidth / 2 + btn.offsetWidth / 2, behavior: 'smooth' });
  };
  new ResizeObserver(placePill).observe(showEl);

  // Cameras and screens: what is set, and the way there
  const fillPlaces = () => {
    const cams = core.settings.cameras || {};
    const now = cam => [!cam || cam.kind === 'none' || (cam.kind === 'url' ? !cam.url : !cam.device_id) ? 'No camera' : cam.kind === 'url' ? cam.url : cam.label || cam.device_id];
    places.replaceChildren(cfgGroup('Cameras and screens',
      linkRow('Board camera', 'cam-board', now(cams.board), () => select('cameras')),
      linkRow('Player camera', 'cam-player', now(cams.player), () => select('cameras')),
      linkRow('Screens', 'screens', [screensOpen], () => select('screens'))));
  };
  const screensOpen = h('span', {}, '…');
  const countScreens = async () => {
    const n = await outputsNow().then(r => r.live, () => null);
    const text = n == null ? '…' : n ? `${n} open` : 'No screen open';
    if (screensOpen.textContent !== text && screensOpen.dataset.n !== String(n)) { screensOpen.dataset.n = n; screensOpen.textContent = text; }
  };

  const setScene = (id, label) => {
    scene = id;
    sendBtn.hidden = !id;
    sendScene.textContent = label ? `· ${label}` : '';
  };

  // Moments under the live step: try one in the preview, then send it with "Show on TVs"
  const moments = () => cfgLine('Moments', ...MOMENTS.map(m => {
    const b = h('button', { type: 'button', class: 'stu-btn stu-chip' }, icon(m.icon, 14), m.label);
    b.addEventListener('click', () => {
      play(m.id);
      setScene(m.id, m.label);
      b.animate([{ transform: 'scale(.9)' }, { transform: 'scale(1)' }], { duration: 220, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
    });
    return b;
  }));

  const select = id => {
    const item = stepOf(id) || STAGES[0];
    const stage = STAGES.includes(item) ? item : null;
    currentId = item.id;
    if (stage) stepId = item.id;
    showEl.querySelectorAll('.stu-stage').forEach(b => {
      const on = b.dataset.id === item.id;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-selected', String(on));
    });
    placePill();
    showEl.querySelector('.stu-progress').style.transform = `scaleX(${(STAGES.indexOf(stage) + 1) / STAGES.length})`;
    host.classList.toggle('is-wide', !stage);
    setScene(stage?.play || null, null);
    stopCameras();
    stopScreens();
    matchView = null;

    if (stage) {
      showStage(stage);
      if (stage.match) {
        matchView = matchPanel();
        if (lastState) matchView.update(lastState);
      }
      const back = () => showStage(stage, true);
      const parts = PARTS_OF[stage.id];
      const texts = textCount(stage.groups);
      wide.replaceChildren();
      fillPlaces();
      const fk = stepBox.contains(document.activeElement) ? document.activeElement.dataset.fk : null;
      stepBox.replaceChildren(cfgGroup([stage.label, h('small', {}, stage.note)],
        matchView,
        parts ? partSwitches(parts) : null,
        stage.live ? layoutRow() : null,
        stage.live ? moments() : null,
        // Every text of the step: the preview is where texts are changed
        cfgRow('Texts', 'texts', [texts === 1 ? '1 text' : `${texts} texts`], textsEditor(stage.groups, { onLeave: back, toggles: false }))));
      if (fk) stepBox.querySelector(`[data-fk="${fk}"]`)?.focus();
    } else {
      play('idle');
      const backBtn = h('button', { type: 'button', class: 'stu-btn' }, icon('left', 16), 'Back');
      backBtn.addEventListener('click', () => select(stepId));
      wide.replaceChildren(h('div', { class: 'stu-title', title: item.note }, backBtn, h('h2', {}, item.label)), item.id === 'screens' ? screensPanel() : camerasPanel());
    }
  };

  const stopPlayThrough = () => {
    clearInterval(playTimer);
    playTimer = null;
    playBtn.classList.remove('is-on');
    playBtn.replaceChildren(icon('play', 16), 'Play through');
  };
  playBtn.addEventListener('click', () => {
    if (playTimer) { stopPlayThrough(); return; }
    let i = 0;
    select(STAGES[0].id);
    playBtn.classList.add('is-on');
    playBtn.replaceChildren(icon('x', 16), 'Stop');
    playTimer = setInterval(() => {
      i += 1;
      if (i >= STAGES.length) { stopPlayThrough(); return; }
      select(STAGES[i].id);
    }, PLAY_THROUGH_MS);
  });
  sendBtn.addEventListener('click', async () => {
    if (!scene) return;
    sendBtn.animate([{ transform: 'scale(.92)' }, { transform: 'scale(1)' }], { duration: 240, easing: 'cubic-bezier(.2,.9,.3,1.2)' });
    if (await cue(scene)) toast.success('Playing on the screens.');
  });
  // The preview takes scenes once it has loaded
  frame.addEventListener('load', () => {
    if (frame.getAttribute('src') === 'about:blank') return;
    setTimeout(() => { const s = STAGES.find(x => x.id === currentId); if (s) showStage(s); }, 800);
  });

  host.replaceChildren(
    tvTop('Studio', bar, saveMark(), tvButton()),
    h('div', { class: 'stu-body' },
      h('div', { class: 'stu-left' },
        showEl,
        h('div', { class: 'stu-screen' }, frame, h('span', { class: 'stu-edit-pill', 'aria-hidden': 'true' }, icon('edit', 12), 'Click a text to change it')),
        h('div', { class: 'stu-controls' }, playBtn, h('span', { class: 'stu-spacer' }), sendBtn),
        dots),
      panel,
      wide));
  // A text clicked in the preview: its field opens right there
  onPickText(({ keys, rect }) => {
    const items = textItems(keys);
    if (!items.length || !frame.isConnected) return;
    stopPlayThrough();
    const f = frame.getBoundingClientRect();
    const box = { left: f.left + rect.left, top: f.top + rect.top, right: f.left + rect.right, bottom: f.top + rect.bottom };
    const s = STAGES.find(x => x.id === currentId);
    const back = () => { if (s) showStage(s, true); else focusText(null); };
    popover({ getBoundingClientRect: () => box }, h('div', { class: 'stu-tedit' }, items.map(it => textRow(it, { onLeave: back, labelled: true }))));
    requestAnimationFrame(() => document.querySelector('.stu-tedit input')?.focus());
  });

  return { select, frame, dots, bar, stopPlayThrough, countScreens };
}

async function renderStudio() {
  const host = $('studioPage');
  try {
    await loadSettings();
    page ||= build(host);
    page.frame.setAttribute('src', `/studio/live?demo=1&edit=${editToken}`);
    page.select(currentId);
    page.bar.refresh();
    const status = () => { page.dots.refresh(); page.countScreens(); };
    status();
    clearInterval(statusTimer);
    statusTimer = setInterval(status, STATUS_MS);
  } catch (err) {
    toast.error(`Could not load the Studio: ${err.message}`);
  }
}

// The preview and camera pictures keep cameras busy: free them when the page is left
function leaveStudio() {
  if (!page) return;
  page.stopPlayThrough();
  clearInterval(statusTimer);
  stopCameras();
  stopScreens();
  page.frame.setAttribute('src', 'about:blank');
  flush().finally(endDraft);
  document.querySelector('.stu-pop')?.remove();
}

export function initStudio() {
  window.renderStudio = renderStudio;
  window.leaveStudio = leaveStudio;
}
