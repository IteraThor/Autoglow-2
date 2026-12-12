// AutoGlow Studio output - what this screen really gets from each camera, sent to AutoGlow every few
// seconds: GET /api/studio/outputs lists every output with the WebRTC sessions as AutoGlow sees them,
// and one line a minute per output goes to the AutoGlow log. A TV has no developer tools; this is how
// to see whether it gets a smooth picture. The lag readout (?debug=1) shows the same on the screen.

import { LITE } from './lite.js';

const EVERY_MS = LITE ? 20000 : 10000;
export const CAMERA_NAMES = { camBoard: 'Board camera', camPlayer: 'Player camera' };
const page = Math.random().toString(36).slice(2, 10);
const params = new URLSearchParams(location.search);
// This screen's id across page loads (the same as /tv and /studio/tv use): Studio › Screens switches its
// mode by it
const device = (() => {
  try {
    let id = localStorage.getItem('agTvId');
    if (!id) { id = Math.random().toString(36).slice(2, 10); localStorage.setItem('agTvId', id); }
    return id;
  } catch { return page; }
})();

// How smoothly this screen draws: frames in one second (null when hidden: a hidden page draws nothing)
function drawRate() {
  return new Promise(resolve => {
    if (document.hidden) { resolve(null); return; }
    const t0 = performance.now();
    let frames = 0;
    const done = setTimeout(() => resolve(null), 2500);
    const count = () => {
      frames++;
      const ms = performance.now() - t0;
      if (ms < 1000) { requestAnimationFrame(count); return; }
      clearTimeout(done);
      resolve(Math.round(frames * 1000 / ms));
    };
    requestAnimationFrame(count);
  });
}
const canvasPrev = new WeakMap();

// One camera box: how its picture arrives (webrtc, h264, mjpeg or other), size, fps, data, loss
export async function readCamera(cam) {
  const name = CAMERA_NAMES[cam.id] || cam.id;
  const rtc = cam.querySelector('video.cam-rtc');
  if (rtc && rtc.rtcStats) {
    const st = await rtc.rtcStats();
    return st ? { name, ...st } : { name, kind: 'webrtc', size: null };
  }
  const canvas = cam.querySelector('canvas.cam-live');
  if (canvas && canvas.lag) {
    const lag = canvas.lag;
    const now = Date.now();
    const prev = canvasPrev.get(canvas);
    canvasPrev.set(canvas, { at: now, bytes: lag.bytes });
    const recent = lag.samples.filter(s => now - s.shown <= 2000).length;
    return {
      name, kind: lag.format, size: `${canvas.width}×${canvas.height}`, fps: Math.round(recent / 2),
      kbps: prev && now > prev.at ? Math.round(((lag.bytes - prev.bytes) * 8) / ((now - prev.at) / 1000) / 1000) : null,
      loss: null, freezes: null
    };
  }
  if (cam.querySelector('img, video')) return { name, kind: 'other' };
  return null;
}

export function startOutputStats() {
  const send = async () => {
    const cams = document.querySelectorAll('.cam');
    const cameras = [];
    for (const cam of cams) {
      if (getComputedStyle(cam).display === 'none') continue;
      const st = await readCamera(cam);
      if (st) cameras.push(st);
    }
    const stage = document.getElementById('stage');
    const body = {
      page, device, cameras, lite: LITE, mode: LITE ? 'lite' : 'page',
      auto: params.get('auto') === '1',
      render: params.get('render') === '1',
      pc_screen: params.get('pc_screen') === '1',
      page_fps: await drawRate(),
      scene: stage ? stage.dataset.scene : null,
      layout: stage ? stage.dataset.layout : null,
      screen: `${innerWidth}×${innerHeight}@${(window.devicePixelRatio || 1).toFixed(2)}`
    };
    try {
      const r = await fetch('/api/studio/output-stats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const j = await r.json();
      // Switched in Studio › Screens: /tv opens the chosen mode and keeps it for this screen
      if (j.go && window.self === window.top && !body.render) location.replace(j.go);
    } catch { /* AutoGlow restarting */ }
  };
  setTimeout(send, 3000);
  setInterval(send, EVERY_MS);
}
