// AutoGlow Studio - lag readout for /studio/live?debug=1: how late each camera picture is on this
// screen and where the time goes. AutoGlow stamps every frame with the time it sent it (studio_video.rs,
// the MJPEG X-Sent header); this page lines its clock up with AutoGlow's (/api/studio/clock) and compares.
//   Network  sent by AutoGlow -> arrived here (includes frames waiting in AutoGlow for a slow network)
//   Decode   arrived -> decoded       Draw  decoded -> on screen      Encode  H.264 encoder (on AutoGlow)
// Not measured: the time from the camera to AutoGlow (Autodarts' Board Manager).

import { ctx } from './ctx.js';
import { outputDelay } from './darts.js';
import { readCamera } from './outputstats.js';

const WINDOW_MS = 2000;
const CLOCK_EVERY_MS = 15000;
const NAMES = { camBoard: 'Board camera', camPlayer: 'Player camera' };

let offset = 0;        // AutoGlow's clock minus this screen's (ms)
let rtt = null;        // round trip of the best clock sample (ms)

async function syncClock() {
  let best = null;
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    try {
      const res = await fetch('/api/studio/clock', { cache: 'no-store' });
      const { now } = await res.json();
      const t1 = Date.now();
      if (!best || t1 - t0 < best.rtt) best = { rtt: t1 - t0, offset: now - (t0 + t1) / 2 };
    } catch { /* AutoGlow restarting */ }
  }
  if (best) ({ offset, rtt } = best);
}

const median = list => {
  if (!list.length) return null;
  const s = [...list].sort((a, b) => a - b);
  return s[Math.floor(s.length / 2)];
};

const ms = v => (v == null ? '–' : `${Math.round(v)} ms`);
const level = (v, ok, bad) => (v == null ? '' : v <= ok ? 'ok' : v <= bad ? 'warn' : 'bad');

function measure(canvas, prev) {
  const lag = canvas.lag;
  const now = Date.now();
  const samples = lag.samples.filter(s => now - s.shown <= WINDOW_MS);
  const seconds = prev ? (now - prev.at) / 1000 : 0;
  const mbit = prev && seconds > 0 ? ((lag.bytes - prev.bytes) * 8) / seconds / 1e6 : null;
  const net = median(samples.map(s => s.arrived + offset - s.sent));
  const decode = median(samples.map(s => s.decoded - s.arrived));
  const draw = median(samples.map(s => s.shown - s.decoded));
  const encode = lag.format === 'h264' ? median(samples.map(s => s.encode)) : null;
  const total = median(samples.map(s => s.shown + offset - s.sent + (s.encode || 0)));
  const queued = samples.length ? Math.max(...samples.map(s => s.queued || 0)) : null;
  return {
    at: now, bytes: lag.bytes, format: lag.format, size: `${canvas.width}×${canvas.height}`,
    fps: samples.length / (WINDOW_MS / 1000), mbit, net, decode, draw, encode, total, queued, stamped: samples.length > 0
  };
}

// One sentence on where the delay is
function verdict(m) {
  if (!m.stamped) return 'No stamped frames yet';
  if (m.net > 250 || m.queued >= 3) return `Network too slow for this stream (${m.mbit == null ? '?' : m.mbit.toFixed(1)} Mbit/s): try a cable, 5 GHz WiFi or a lower camera resolution`;
  if (m.decode + m.draw > 150) return 'This screen is slow to decode and draw the picture';
  if (m.encode > 150) return 'The H.264 encoder on the AutoGlow computer is slow';
  if (m.total <= 250) return 'AutoGlow → this screen is fast. Any delay you still see comes before AutoGlow (camera, Autodarts)';
  return 'Some delay between AutoGlow and this screen';
}

// --- WebRTC cameras (TVs, phones): what arrives here, and AutoGlow's side (step, network estimate) ----
let sessions = [];
async function pollSessions() {
  try {
    const res = await fetch('/api/studio/outputs', { cache: 'no-store' });
    sessions = (await res.json()).webrtc || [];
  } catch { /* AutoGlow restarting */ }
}

const mbit = kbps => (kbps == null ? '–' : `${(kbps / 1000).toFixed(1)} Mbit/s`);

function rtcVerdict(st, srv) {
  if (!st || !st.size) return 'Connecting…';
  if (st.loss > 3) return `Network loses ${st.loss}% of the packets: try a cable or 5 GHz WiFi`;
  if (srv && srv.estimate_kbps != null && srv.want_lines > parseInt(srv.step, 10) && srv.estimate_kbps < 6000) {
    return `The network (${mbit(srv.estimate_kbps)}) limits this camera to ${srv.step}: a cable or 5 GHz WiFi gives the full picture`;
  }
  if (st.fps != null && st.fps < 20) return 'Fewer frames than the camera sends: the network or this screen is too slow';
  return srv && srv.want_lines <= parseInt(srv.step, 10) ? `Sharp enough for its size on this screen (${srv.step})` : 'Smooth';
}

function rtcRow(name, st, srv, colors) {
  const lossColor = st?.loss == null ? colors[''] : st.loss <= 0.5 ? colors.ok : st.loss <= 3 ? colors.warn : colors.bad;
  const fpsColor = st?.fps == null ? colors[''] : st.fps >= 25 ? colors.ok : st.fps >= 18 ? colors.warn : colors.bad;
  return `<div style="margin-top:6px"><b>${name}</b> · WebRTC ${st?.size || '–'} · <span style="color:${fpsColor}">${st?.fps ?? '–'} fps</span> · ${mbit(st?.kbps)}</div>`
    + (srv ? `<div style="font-size:18px">Step ${srv.step} · needs ${srv.want_lines} lines · network ${srv.estimate_kbps == null ? 'not measured' : mbit(srv.estimate_kbps)}</div>` : '')
    + `<div><span style="color:${lossColor}">Loss ${st?.loss ?? '–'}%</span> · Buffer ${ms(st?.buffer_ms)} · Freezes ${st?.freezes ?? '–'}`
    + (srv ? ` · RTT ${srv.rtt_ms} ms · Resent ${srv.nacks} · Step changes ${srv.step_changes}` : '') + '</div>'
    + `<div style="opacity:.85">${rtcVerdict(st, srv)}</div>`;
}

export function startLagMeter() {
  const box = document.createElement('div');
  box.className = 'lag-meter';
  box.style.cssText = 'position:fixed;left:12px;top:12px;z-index:100000;max-width:min(560px,calc(100vw - 24px));padding:10px 14px;'
    + 'border-radius:8px;background:rgba(0,0,0,.82);color:#fff;font:13px/1.45 ui-monospace,Menlo,Consolas,monospace;pointer-events:none';
  document.body.appendChild(box);
  const colors = { ok: '#4ade80', warn: '#facc15', bad: '#f87171', '': '#fff' };
  const cell = (label, v, ok, bad) => `<span style="color:${colors[level(v, ok, bad)]}">${label} ${ms(v)}</span>`;
  const prev = new WeakMap();

  syncClock();
  setInterval(syncClock, CLOCK_EVERY_MS);
  pollSessions();
  setInterval(pollSessions, 2000);
  setInterval(async () => {
    const rows = [];
    for (const cam of document.querySelectorAll('.cam')) {
      const canvas = cam.querySelector('canvas.cam-live');
      const name = NAMES[cam.id] || cam.id;
      if (cam.querySelector('video.cam-rtc')) {
        const st = await readCamera(cam);
        rows.push(rtcRow(name, st, sessions.find(x => String(x.id) === String(st?.session)), colors));
        continue;
      }
      if (!canvas?.lag) {
        if (cam.querySelector('img, video')) rows.push(`<div><b>${name}</b>: not an AutoGlow camera stream, not measured</div>`);
        continue;
      }
      const m = measure(canvas, prev.get(canvas));
      prev.set(canvas, m);
      rows.push(`<div style="margin-top:6px"><b>${name}</b> · ${m.format === 'h264' ? 'H.264' : 'MJPEG'} ${m.size} · ${m.fps.toFixed(0)} fps`
        + ` · ${m.mbit == null ? '–' : m.mbit.toFixed(1)} Mbit/s</div>`
        + `<div style="font-size:20px;color:${colors[level(m.total, 250, 600)]}">AutoGlow → screen ${ms(m.total)}</div>`
        + `<div>${cell('Network', m.net, 120, 300)} · ${cell('Decode', m.decode, 60, 150)} · ${cell('Draw', m.draw, 40, 100)}`
        + `${m.encode == null ? '' : ` · ${cell('Encode', m.encode, 60, 150)}`}`
        + `${m.queued == null ? '' : ` · <span style="color:${colors[m.queued >= 3 ? 'bad' : m.queued ? 'warn' : 'ok']}">Waiting ${m.queued}</span>`}</div>`
        + `<div style="opacity:.85">${verdict(m)}</div>`);
    }
    const zoom = outputDelay();
    box.innerHTML = `<div><b>Lag readout</b> · camera fps ${ctx.settings?.relay_fps ?? '?'} · dart zoom delay ${zoom ? `${zoom} s` : 'off'}`
      + ` · clock ±${rtt == null ? '?' : Math.round(rtt / 2)} ms</div>`
      + (rows.join('') || '<div>No camera on screen</div>')
      + '<div style="opacity:.6;margin-top:6px">Camera → AutoGlow is not measured</div>';
  }, 1000);
}
