// AutoGlow Studio as one finished video, the WebRTC way (/studio/tv?via=webrtc, loaded by tv.html only
// where WebRTC can work): this PC draws the Studio page and sends it as H.264 (src/studio_render.rs); the
// TV only plays it. AutoGlow picks the quality step from this screen's height and the network. When
// WebRTC does not work here, tv.html takes the next way (window.agTv.failed).

import { createWebrtcCamera } from './webrtc.js';

const tv = window.agTv;
const info = document.getElementById('info');
// Picture lines this screen shows
const lines = () => Math.round(window.innerHeight * (window.devicePixelRatio || 1));

let video = null;
let failures = 0;

function connect() {
  if (video) video.remove();
  video = createWebrtcCamera('/api/studio/webrtc?render=1', {
    need: lines(),
    onError: (message, status) => {
      if (tv.debug) info.textContent = message;
      // No WebRTC/H.264 here (0), this PC cannot draw the video (503), or it keeps failing: next way
      if (status === 0 || status === 503 || ++failures >= 3) tv.failed('webrtc', message);
      else setTimeout(connect, 3000);
    },
    onEnded: () => setTimeout(connect, 1000)
  });
  video.addEventListener('loadeddata', () => { failures = 0; tv.playing(); });
  tv.place(video);
}

connect();
let resized = 0;
window.addEventListener('resize', () => {
  clearTimeout(resized);
  resized = setTimeout(() => video && video.setNeed && video.setNeed(lines()), 400);
});
// What arrives: on the screen with ?debug=1, and every 10 s to AutoGlow (its log and GET
// /api/studio/outputs), since a TV has no developer tools
let ticks = 0;
setInterval(async () => {
  const st = video && video.rtcStats ? await video.rtcStats() : null;
  if (!st) return;
  const n = v => (v == null ? '–' : v);
  if (tv.debug) info.textContent = `WebRTC ${n(st.size)}  ${n(st.fps)} fps  ${n(st.kbps)} kbit/s\nloss ${n(st.loss)} %  buffer ${n(st.buffer_ms)} ms  freezes ${n(st.freezes)}`;
  if (++ticks % 5 === 0) tv.report(st);
}, 2000);
