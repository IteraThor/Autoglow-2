// AutoGlow Studio as one finished video (/studio/tv): this PC draws the Studio page and sends it as H.264
// over WebRTC (src/studio_render.rs); the TV only plays it. AutoGlow picks the quality step from this
// screen's height and the network. Where WebRTC does not work here, the normal page (/studio/live).

import { createWebrtcCamera, webrtcSupported } from './webrtc.js';

const params = new URLSearchParams(location.search);
const DEBUG = params.get('debug') === '1';
const info = document.getElementById('info');
// Picture lines this screen shows
const lines = () => Math.round(window.innerHeight * (window.devicePixelRatio || 1));
const fallback = () => location.replace(`/studio/live${location.search}`);

let video = null;
let failures = 0;

function connect() {
  if (video) video.remove();
  video = createWebrtcCamera('/api/studio/webrtc?render=1', {
    need: lines(),
    onError: (message, status) => {
      // No WebRTC/H.264 here (0) or this PC cannot draw the video (503): the normal page
      if (status === 0 || status === 503 || ++failures >= 3) fallback();
      else setTimeout(connect, 3000);
      if (DEBUG) info.textContent = message;
    },
    onEnded: () => setTimeout(connect, 1000)
  });
  video.addEventListener('loadeddata', () => { failures = 0; });
  document.body.appendChild(video);
}

if (!webrtcSupported()) fallback();
else {
  connect();
  let resized = 0;
  window.addEventListener('resize', () => {
    clearTimeout(resized);
    resized = setTimeout(() => video && video.setNeed && video.setNeed(lines()), 400);
  });
  // What arrives: on the screen with ?debug=1, and every 10 s to AutoGlow (its log and GET
  // /api/studio/outputs), since a TV has no developer tools
  const page = Math.random().toString(36).slice(2, 10);
  let ticks = 0;
  setInterval(async () => {
    const st = video && video.rtcStats ? await video.rtcStats() : null;
    if (!st) return;
    const n = v => (v == null ? '–' : v);
    if (DEBUG) info.textContent = `Video ${n(st.size)}  ${n(st.fps)} fps  ${n(st.kbps)} kbit/s\nloss ${n(st.loss)} %  buffer ${n(st.buffer_ms)} ms  freezes ${n(st.freezes)}`;
    if (++ticks % 5 === 0) {
      const body = { page, scene: 'video', screen: `${innerWidth}×${innerHeight}@${(window.devicePixelRatio || 1).toFixed(2)}`, cameras: [Object.assign({ name: 'Studio video' }, st)] };
      fetch('/api/studio/output-stats', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }).catch(() => {});
    }
  }, 2000);
}
