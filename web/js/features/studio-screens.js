// AutoGlow 2 - Studio › Screens: where the Studio plays and how well.
//   Open on a TV   the /tv address (port 80: no port) and its QR code
//   Screens now    every open screen, green/yellow/red from its own reports (POST /api/studio/output-stats),
//                  with the mode it plays in; switching it takes effect with its next report (≤ 20 s)
//   Play on TV     TVs' own media players on the network (DLNA): the drawn video without a browser
//   This PC        its monitors (the Studio full screen on one: HDMI to the TV), its network as the TVs
//                  see it, and whether the drawn video eases off for dart detection (src/studio_guard.rs)

import { api } from '../core/api.js';
import { h, num } from '../core/dom.js';
import { toast } from '../core/toast.js';
import { icon } from './studio-core.js';
import { cfgGroup, cfgRow, infoTip, segmented } from './studio-parts.js';

const LIST_MS = 3000;
const PC_MS = 10000;
const GONE_S = 25;
const MODES = [
  { value: 'page', label: 'Page', icon: 'layout', title: 'The full Studio page' },
  { value: 'lite', label: 'Light', icon: 'zap', title: 'The page without WebGL and with calmer animations' },
  { value: 'video', label: 'Video', icon: 'video', title: 'One video drawn by this PC' }
];
const VIA = { webrtc: 'WebRTC', hls: 'HLS', mse: 'MSE', still: 'Pictures' };
const TV_UA = [
  [/web0s|webos|netcast/i, 'LG TV'], [/tizen/i, 'Samsung TV'], [/bravia/i, 'Sony TV'], [/viera/i, 'Panasonic TV'],
  [/vidaa/i, 'Hisense TV'], [/\baft[a-z0-9]+\b/i, 'Fire TV'], [/crkey/i, 'Chromecast'], [/android ?tv|google ?tv/i, 'Android TV'],
  [/roku/i, 'Roku'], [/smart-?tv|hbbtv/i, 'Smart TV']
];

let timers = [];
let alive = false;

export function stopScreens() {
  alive = false;
  timers.forEach(clearInterval);
  timers = [];
}

// The open screens, one per device (its newest page); live: how many still report
export async function outputsNow() {
  const r = await api('/api/studio/outputs');
  // The page this PC draws as video is not a screen of its own
  const byDevice = new Map();
  for (const o of (r.outputs || []).filter(o => !o.render).sort((a, b) => b.seconds_ago - a.seconds_ago)) byDevice.set(o.device || o.page, o);
  const screens = [...byDevice.values()].sort((a, b) => (a.client || '').localeCompare(b.client || ''));
  return { screens, live: screens.filter(o => o.seconds_ago <= GONE_S).length, switching: r.switching || [] };
}

const every = (fn, ms) => { fn(); timers.push(setInterval(() => { if (alive && !document.hidden) fn(); }, ms)); };

function copyText(text, done = 'Copied.') {
  navigator.clipboard?.writeText(text).then(() => toast.success(done), () => toast.info(text));
}

const address = url => {
  const copy = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Copy', 'aria-label': 'Copy the address' }, icon('copy', 16));
  copy.addEventListener('click', () => copyText(url, 'Address copied.'));
  return h('div', { class: 'stu-tv-url' }, h('code', {}, url), copy);
};

// --- What a screen is, from its browser ----------------------------------------------------------------
export function deviceOf(o) {
  const ua = o.agent || '';
  if (o.pc_screen) return { name: "This PC's screen", kind: 'monitor' };
  const browser = (/(Chrome|Firefox|Version)\/(\d+)/.exec(ua) || []).slice(1);
  const b = browser.length ? ` · ${browser[0] === 'Version' ? 'Safari' : browser[0]} ${browser[1]}` : '';
  for (const [re, name] of TV_UA) if (re.test(ua)) return { name, kind: 'tv', browser: b };
  if (/iPad/.test(ua)) return { name: 'iPad', kind: 'phone', browser: b };
  if (/iPhone/.test(ua)) return { name: 'iPhone', kind: 'phone', browser: b };
  if (/Android/.test(ua)) return { name: /Mobile/.test(ua) ? 'Android phone' : 'Android tablet', kind: 'phone', browser: b };
  if (/OBS\//.test(ua)) return { name: 'OBS', kind: 'monitor', browser: '' };
  if (/Windows/.test(ua)) return { name: 'Windows PC', kind: 'monitor', browser: b };
  if (/Macintosh/.test(ua)) return { name: 'Mac', kind: 'monitor', browser: b };
  if (/CrOS/.test(ua)) return { name: 'Chromebook', kind: 'monitor', browser: b };
  return { name: 'PC', kind: 'monitor', browser: b };
}

// green / yellow / red from what the screen measures; gone when it stopped reporting
export function healthOf(o) {
  if (o.seconds_ago > GONE_S) return { state: 'gone', why: 'Not reporting' };
  const cams = (o.cameras || []).filter(Boolean);
  const num = v => (typeof v === 'number' ? v : null);
  let worst = 'good';
  const why = [];
  const mark = (state, text) => {
    if (state === 'bad' || (state === 'poor' && worst === 'good')) worst = state;
    why.push(text);
  };
  if (o.mode === 'video') {
    const c = cams[0] || {};
    const fps = num(c.fps);
    const [poor, bad] = o.via === 'still' ? [3, 1] : [24, 15];
    if (fps !== null && fps < bad) mark('bad', `${fps} fps`);
    else if (fps !== null && fps < poor) mark('poor', `${fps} fps`);
    const loss = num(c.loss);
    if (loss !== null && loss > 5) mark('bad', `${loss}% lost`);
    else if (loss !== null && loss > 1) mark('poor', `${loss}% lost`);
  } else {
    const fps = num(o.page_fps);
    if (fps !== null && fps < 18) mark('bad', `draws ${fps} fps`);
    else if (fps !== null && fps < 24) mark('poor', `draws ${fps} fps`);
    for (const c of cams) {
      const f = num(c.fps);
      if (f !== null && f < 8) mark('poor', `${c.name}: ${f} fps`);
      const loss = num(c.loss);
      if (loss !== null && loss > 5) mark('poor', `${c.name}: ${loss}% lost`);
    }
  }
  return { state: worst, why: why.join(' · ') };
}

const modeLabel = o => (o.mode === 'video' ? `Video · ${VIA[o.via] || ''}` : o.mode === 'lite' ? 'Light page' : 'Full page');

function numbers(o) {
  const c = (o.cameras || [])[0] || {};
  if (o.mode === 'video') return [c.size, c.fps != null ? `${c.fps} fps` : null, c.kbps != null ? `${num(c.kbps / 1000, 1)} Mbit/s` : null].filter(Boolean).join(' · ');
  return [o.screen ? o.screen.split('@')[0] : null, o.page_fps != null ? `${o.page_fps} fps` : null].filter(Boolean).join(' · ');
}

function reportText(outputs) {
  return outputs.map(o => {
    const d = deviceOf(o);
    const cams = (o.cameras || []).map(c => `    ${c.name || ''} ${c.kind || ''} ${c.size || ''} ${c.fps ?? '?'}fps ${c.kbps ?? '?'}kbit/s loss ${c.loss ?? '?'}% freezes ${c.freezes ?? '?'} buffer ${c.buffer_ms ?? '?'}ms`).join('\n');
    return `${d.name}${d.browser || ''} ${o.client}  ${modeLabel(o)}  screen ${o.screen || '?'}  draws ${o.page_fps ?? '?'}fps  ${healthOf(o).state}  (${o.seconds_ago}s ago)\n    ${o.agent}\n${cams}`;
  }).join('\n\n');
}

// --- Screens now ---------------------------------------------------------------------------------------
function screensNow() {
  const list = h('div', { class: 'scr-list' });
  const copy = h('button', { type: 'button', class: 'stu-btn stu-chip', title: 'Everything the screens report, as text for support' }, icon('copy', 14), 'Copy report');
  let last = [];
  let key = '';
  copy.addEventListener('click', () => copyText(reportText(last) || 'No screen open', 'Report copied.'));
  const switchTo = async (o, mode) => {
    try {
      await api('/api/studio/outputs/switch', { method: 'POST', body: { device: o.device || o.page, mode } });
      toast.info('The screen switches within 20 seconds.');
      load();
    } catch (e) { toast.error(e.message); }
  };
  const row = (o, pending) => {
    const d = deviceOf(o);
    const hl = healthOf(o);
    const pick = segmented(MODES, pending || o.mode, m => switchTo(o, m), 'Mode');
    const auto = h('button', { type: 'button', class: 'stu-btn stu-iconbtn', title: 'Let the screen choose again (/tv)', 'aria-label': 'Choose by itself' }, icon('refresh', 15));
    auto.addEventListener('click', () => switchTo(o, 'auto'));
    return h('div', { class: 'scr-row', 'data-state': hl.state },
      h('i', { class: 'scr-dot', title: hl.why || (hl.state === 'good' ? 'Smooth' : '') }),
      icon(d.kind === 'tv' ? 'tv' : d.kind === 'phone' ? 'phone' : 'monitor', 22),
      h('div', { class: 'scr-name' },
        h('b', {}, d.name, h('small', {}, d.browser || '')),
        h('span', {}, h('em', {}, modeLabel(o)), ` ${numbers(o)}`, pending ? h('em', { class: 'scr-wait' }, ' → ', MODES.find(m => m.value === pending)?.label || 'Auto') : null),
        h('small', { title: o.agent }, o.client, hl.why ? ` · ${hl.why}` : '')),
      o.pc_screen ? null : h('div', { class: 'scr-ctl' }, pick, auto));
  };
  const load = async () => {
    try {
      const now = await outputsNow();
      last = now.screens;
      const pending = new Map(now.switching.map(s => [s.device, s.mode]));
      const k = JSON.stringify([last.map(o => [o.device, o.mode, o.via, numbers(o), healthOf(o)]), [...pending]]);
      if (k === key) return;
      key = k;
      list.replaceChildren(...(last.length ? last.map(o => row(o, pending.get(o.device || o.page))) : [h('div', { class: 'scr-empty' }, icon('tv', 28), h('span', {}, 'No screen open'))]));
    } catch { /* AutoGlow restarting */ }
  };
  every(load, LIST_MS);
  return cfgGroup('Screens now', list, h('div', { class: 'cfg-line' }, copy));
}

// --- Open on a TV: address and QR code -----------------------------------------------------------------
function openOnTv() {
  const box = h('div', { class: 'scr-open' });
  api('/api/studio/tv-qr').then(r => {
    const qr = h('div', { class: 'scr-qr', title: 'Phones and tablets: scan it' });
    qr.innerHTML = r.svg;
    box.replaceChildren(qr, h('div', { class: 'scr-open-text' }, address(r.url), portHint(r.url)));
  }).catch(e => box.replaceChildren(h('span', { class: 'scr-why' }, e.message)));
  return cfgGroup('Open on a TV', box);
}

// Without port 80 the address has :8080: the installer gives AutoGlow port 80
function portHint(url) {
  if (!/:\d+\/tv$/.test(url)) return null;
  return h('small', { class: 'scr-why' }, 'A shorter address without the port: run the AutoGlow installer again.',
    infoTip(h('p', {}, 'The installer lets AutoGlow use port 80 and opens it in the firewall. TVs then open:'), h('code', {}, url.replace(/:\d+\/tv$/, '/tv'))));
}

// --- Play on TV: the TV's own media player (DLNA) -----------------------------------------------------
function playOnTv() {
  const list = h('div', { class: 'scr-list' });
  const search = h('button', { type: 'button', class: 'stu-btn' }, icon('search', 16), 'Find TVs');
  const tsUrl = `${location.protocol}//${location.hostname}:${location.port || 80}/api/studio/tv.ts`;
  const run = async () => {
    search.disabled = true;
    search.classList.add('is-busy');
    try {
      const r = await api('/api/studio/dlna', { timeout: 20000 });
      list.replaceChildren(...(r.tvs.length ? r.tvs.map(tv => {
        const play = h('button', { type: 'button', class: 'stu-btn' }, icon('play', 14), 'Play');
        const stop = h('button', { type: 'button', class: 'stu-btn' }, icon('x', 14), 'Stop');
        const send = async on => {
          play.disabled = stop.disabled = true;
          try {
            await api('/api/studio/dlna', { method: 'POST', body: { id: tv.id, play: on }, timeout: 20000 });
            toast.success(on ? `Playing on ${tv.name}.` : `Stopped on ${tv.name}.`);
          } catch (e) { toast.error(e.message); }
          play.disabled = stop.disabled = false;
        };
        play.addEventListener('click', () => send(true));
        stop.addEventListener('click', () => send(false));
        return h('div', { class: 'scr-row' }, icon('cast', 22), h('div', { class: 'scr-name' }, h('b', {}, tv.name), h('small', {}, tv.model)), h('div', { class: 'scr-ctl' }, play, stop));
      }) : [h('div', { class: 'scr-empty' }, icon('cast', 28), h('span', {}, 'No TV with a media player found'))]));
    } catch (e) { list.replaceChildren(h('span', { class: 'scr-why' }, e.message)); }
    search.disabled = false;
    search.classList.remove('is-busy');
  };
  search.addEventListener('click', run);
  return cfgGroup('Play on a TV without its browser', h('div', { class: 'cfg-line' }, search,
    infoTip(h('p', {}, 'Most smart TVs since about 2010 play videos sent from the network (DLNA). The TV needs to be on. VLC and other players open this address:'), address(tsUrl))), list);
}

// --- This PC's own screens (HDMI) ----------------------------------------------------------------------
function pcScreens() {
  const list = h('div', { class: 'scr-monitors' });
  const why = h('small', { class: 'scr-why' });
  const load = async () => {
    try {
      const r = await api('/api/studio/pc-screen');
      why.textContent = r.error || r.why || '';
      const all = r.monitors || [];
      const minX = Math.min(...all.map(m => m.x), 0), minY = Math.min(...all.map(m => m.y), 0);
      list.replaceChildren(...all.map(m => {
        const on = r.monitor === m.id;
        const b = h('button', { type: 'button', class: `scr-monitor${on ? ' is-on' : ''}`, title: on ? 'Click to stop' : `Show the Studio full screen on ${m.name}` },
          h('span', { class: 'scr-monitor-pic', style: `aspect-ratio:${m.width}/${m.height}` }, on ? icon('play', 18) : icon('monitor', 18)),
          h('b', {}, m.name), h('small', {}, `${m.id} · ${m.width}×${m.height}${m.primary ? ' · main' : ''}`));
        b.addEventListener('click', async () => {
          if (!on && m.primary && !confirm('This covers your main screen with the Studio. Stop it here again. Go on?')) return;
          try { await api('/api/studio/pc-screen', { method: 'POST', body: { monitor: on ? null : m.id } }); } catch (e) { toast.error(e.message); }
          setTimeout(load, 1500);
        });
        b.dataset.x = m.x - minX;
        b.dataset.y = m.y - minY;
        return b;
      }));
    } catch (e) { why.textContent = e.message; }
  };
  load();
  timers.push(setInterval(() => { if (alive && !document.hidden) load(); }, PC_MS));
  return cfgGroup(["This PC's screens", infoTip(h('p', {}, 'A TV on this PC\'s HDMI port always works: no TV browser, no network. Click a screen to show the Studio on it full screen; it comes back after a restart.'))], list, why);
}

// --- This PC: network and dart detection -----------------------------------------------------------------
const ISSUES = {
  wifi: { text: 'A cable is best for this PC', icon: 'cable' },
  band_24: { text: 'WiFi on 2.4 GHz: 5 GHz is faster', icon: 'wifi' },
  power_save: { text: 'WiFi power saving is on', icon: 'wifi' },
  weak_signal: { text: 'Weak WiFi signal', icon: 'wifi' }
};

function thisPc() {
  const net = h('div', { class: 'scr-list' });
  const guard = h('div', { class: 'scr-list' });
  const powerOff = async reconnect => {
    try {
      const r = await api('/api/studio/network/power-save', { method: 'POST', body: { reconnect } });
      if (r.power_save) toast.info('Saved: it turns off when the WiFi reconnects.');
      else toast.success('WiFi power saving is off.');
      load();
    } catch (e) { toast.error(e.message); }
  };
  const load = async () => {
    let r;
    try { r = await api('/api/studio/pc'); } catch { return; }
    const n = r.network || {};
    const main = (n.links || []).find(l => l.main) || (n.links || [])[0];
    const issues = n.issues || [];
    const state = issues.includes('power_save') || issues.includes('weak_signal') ? 'bad' : issues.length ? 'poor' : 'good';
    const facts = main ? (main.type === 'wifi'
      ? [main.name, main.band, main.signal_dbm != null ? `${main.signal_dbm} dBm` : null, main.rate_mbit != null ? `${main.rate_mbit} Mbit/s` : null]
      : [main.device, main.rate_mbit != null ? `${main.rate_mbit} Mbit/s` : null]).filter(Boolean).join(' · ') : 'Not known';
    const fix = issues.includes('power_save') ? h('button', { type: 'button', class: 'stu-btn', title: 'TVs stutter when the PC answers late' }, icon('zap', 14), 'Turn power saving off') : null;
    fix?.addEventListener('click', () => powerOff(confirm('Reconnect the WiFi now so it applies at once? (a few seconds without network)')));
    net.replaceChildren(
      h('div', { class: 'scr-row', 'data-state': state },
        h('i', { class: 'scr-dot' }), icon(main?.type === 'ethernet' ? 'cable' : 'wifi', 22),
        h('div', { class: 'scr-name' }, h('b', {}, main?.type === 'ethernet' ? 'Cable' : 'WiFi'), h('span', {}, facts),
          issues.length ? h('div', { class: 'scr-issues' }, issues.map(i => h('span', { class: 'scr-issue' }, icon(ISSUES[i]?.icon || 'info', 13), ISSUES[i]?.text || i))) : null),
        fix ? h('div', { class: 'scr-ctl' }, fix) : null));
    const g = r.guard || {};
    const ad = g.autodarts;
    const gState = g.level > 0 ? 'poor' : 'good';
    const detail = [ad ? (ad.running ? `Autodarts ${ad.fps}/${ad.target} fps` : 'Autodarts stopped') : null, g.cpu != null ? `CPU ${g.cpu}%` : null].filter(Boolean).join(' · ');
    guard.replaceChildren(
      h('div', { class: 'scr-row', 'data-state': gState },
        h('i', { class: 'scr-dot' }), icon('cpu', 22),
        h('div', { class: 'scr-name' },
          h('b', {}, 'Dart detection first'),
          h('span', {}, g.drawing ? (g.level > 0 ? `Video eased off (level ${g.level} of 2)` : 'Video at full quality') : 'No video drawn now'),
          h('small', {}, detail)),
        h('div', { class: 'scr-ctl' }, infoTip(h('p', {}, 'While this PC draws the Studio video, Autodarts must keep its frame rate. When it falls behind, the video switches to the light page, then to a smaller picture; a calm minute later it comes back.')))));
  };
  every(load, PC_MS);
  return cfgGroup('This PC', net, guard);
}

// --- Which TVs work --------------------------------------------------------------------------------------
function whichTvs() {
  const rows = [
    ['PC, Mac, phone, tablet', 'Full page'],
    ['Smart TV from about 2018 on', 'Video (WebRTC), else Light page'],
    ['Older smart TV, old tablet', 'Video (HLS) or still pictures'],
    ['TV without a usable browser', 'Play on TV (DLNA), or HDMI from this PC'],
    ['The one that always works', 'An HDMI cable from this PC']
  ];
  return cfgGroup(null, cfgRow('Which screens work', 'scr-which', ['Expected'], h('table', { class: 'scr-table' }, rows.map(([a, b]) => h('tr', {}, h('td', {}, a), h('td', {}, b))))));
}

export function screensPanel() {
  stopScreens();
  alive = true;
  return h('div', { class: 'scr-panel' }, h('div', { class: 'cfg-all' }, openOnTv(), screensNow(), playOnTv()), h('div', { class: 'cfg-all' }, pcScreens(), thisPc(), whichTvs()));
}
