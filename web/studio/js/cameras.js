// AutoGlow Studio output - the two camera views, their layouts and the blurred idle background.
// Layouts (split / board / player) move the views with transform + clip-path only, which TVs animate smoothly.
// They follow the shape of each picture as framed: a portrait (turned) or 4:3 camera gets a column as wide
// as its picture and the other camera fills the rest, so no blurred fill shows beside it.

import { ctx, el } from './ctx.js';
import { applyFraming, pictureRect } from './framing.js';
import { drawSoft, isReady, setMedia } from './fill.js';
import { dartZoom, outputDelay, resetDartZoom } from './darts.js';
import { createLiveCamera, h264Supported, MEDIA_SELECTOR } from './livecam.js';
import { LITE } from './lite.js';
import { createWebrtcCamera, webrtcSupported } from './webrtc.js';

const BLUR_MS = LITE ? 1000 : 150;
const LAYOUTS = ['split', 'board', 'player'];

let camsBox = null;
let boxes = {};
let cameraKey = '';
const streams = [];
let blurCanvas = null;
let blurTimer = null;

export function initCameras(cams, canvas) {
  camsBox = cams;
  boxes = { board: cams.querySelector('#camBoard'), player: cams.querySelector('#camPlayer') };
  blurCanvas = canvas;
  // A picture's size is known (or changed) once its first frame arrived; framing.js works out the
  // straighten on the same events, so the layout follows a frame later
  let queued = 0;
  const again = () => { if (!queued) queued = requestAnimationFrame(() => { queued = 0; arrange(); }); };
  for (const box of Object.values(boxes)) {
    for (const type of ['load', 'loadedmetadata', 'resize']) box.addEventListener(type, again, true);
  }
  // The window size changes how many picture lines a camera needs
  let resized = 0;
  window.addEventListener('resize', () => { clearTimeout(resized); resized = setTimeout(updateNeeds, 400); });
}

// A slot is in use when it has a source; "No camera" (or none chosen yet) leaves it out of every layout
export const hasCamera = cam => !!cam && (((cam.kind === 'server' || cam.kind === 'device') && !!cam.device_id) || (cam.kind === 'url' && !!cam.url));

// The player camera of this computer is off until the lobby's switch turns it on (src/player_camera.rs);
// the same camera as the board's, a browser camera or a URL is not switched
const playerSwitched = cams => cams.player?.kind === 'server' && cams.player.device_id !== cams.board?.device_id;
const playerShown = cams => hasCamera(cams.player) && (ctx.demo || ctx.playerCamera || !playerSwitched(cams));

// Which cameras are in use: 'both', 'board', 'player' or 'none'
export function camerasInUse() {
  const cams = ctx.settings?.cameras || {};
  const board = hasCamera(cams.board), player = playerShown(cams);
  return board && player ? 'both' : board ? 'board' : player ? 'player' : 'none';
}

// The layout that can be shown with the cameras in use: one camera always fills the screen, and with
// none the overlays keep their split places over the background
export function fitLayout(layout) {
  const want = LAYOUTS.includes(layout) ? layout : 'split';
  const use = camerasInUse();
  return use === 'both' ? want : use === 'none' ? 'split' : use;
}

// Shows a layout and returns the one actually shown
export function setLayout(layout) {
  const name = fitLayout(layout);
  const use = camerasInUse();
  if (camsBox.dataset.layout !== name) camsBox.dataset.layout = name;
  if (camsBox.dataset.cams !== use) camsBox.dataset.cams = use;
  arrange();
  applyPace();
  return name;
}

// --- Where each camera goes ---------------------------------------------------------------------------
// Each camera box is a full 1920x1080 frame with its picture framed in it; a layout shows a part of it
// (clip-path) at a place and size on screen (transform). The part shown always lies inside the picture.
const W = 1920;
const H = 1080;
const FULL_TOL = 24;          // px: a picture this close to the full width counts as filling it
const MIN_COL = 360;          // px: the narrowest camera column
const MAX_FILL = 1.5;         // the most a camera is zoomed in to fill its column
const PIP_LANDSCAPE = 302.4;  // px: height of the corner picture (0.28 of the screen)
const PIP_PORTRAIT = 400;     // a portrait corner picture is taller, so it is not tiny
const PIP_RIGHT = 46.4;
const PIP_TOP = 56;
const PIP_RADIUS = 11.2;
const FULL = { x0: 0, y0: 0, x1: W, y1: H };
const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
const px = v => `${(Math.round(v * 100) / 100 || 0)}px`;

// The part of the box the camera's picture covers as framed, in box px; the whole box while unknown
function natural(slot) {
  const r = pictureRect(boxes[slot]);
  if (!r) return FULL;
  const n = { x0: clamp(r[0] + W / 2, 0, W), y0: clamp(r[1] + H / 2, 0, H), x1: clamp(r[2] + W / 2, 0, W), y1: clamp(r[3] + H / 2, 0, H) };
  return n.x1 - n.x0 < 64 || n.y1 - n.y0 < 64 ? FULL : n;
}

// How wide the picture is on screen at full height
const fullWidth = n => (n.x1 - n.x0) * H / (n.y1 - n.y0);

// Show the middle of picture part `n` of `box` covering screen rect [x, y, w, h]
function place(box, n, [sx, sy, sw, sh], radius = 0, z = 1) {
  const k = Math.max(sw / (n.x1 - n.x0), sh / (n.y1 - n.y0));
  const vw = sw / k;
  const vh = sh / k;
  const lx = clamp((n.x0 + n.x1 - vw) / 2, n.x0, n.x1 - vw);
  const ty = clamp((n.y0 + n.y1 - vh) / 2, n.y0, n.y1 - vh);
  const transform = `translate(${px(sx - lx * k)}, ${px(sy - ty * k)}) scale(${Math.round(k * 10000) / 10000})`;
  const clip = `inset(${px(ty)} ${px(W - lx - vw)} ${px(H - ty - vh)} ${px(lx)} round ${px(radius / k)})`;
  if (box.style.transform !== transform) box.style.transform = transform;
  if (box.style.clipPath !== clip) box.style.clipPath = clip;
  box.style.zIndex = String(z);
  box._k = k;
  // The shown part around the box centre: the dart zoom (framing.js) centres darts in it
  box._view = [lx - W / 2, ty - H / 2, lx + vw - W / 2, ty + vh - H / 2];
}

// One camera full screen, the other as picture-in-picture top right (portrait: a tall card)
function withCorner(full, nFull, corner, nCorner) {
  place(full, nFull, [0, 0, W, H]);
  const portrait = fullWidth(nCorner) < W - FULL_TOL;
  const ph = portrait ? PIP_PORTRAIT : PIP_LANDSCAPE;
  const pw = Math.min(W * PIP_LANDSCAPE / H, fullWidth(nCorner) * ph / H);
  place(corner, nCorner, [W - PIP_RIGHT - pw, PIP_TOP, pw, ph], PIP_RADIUS, 2);
}

function arrange() {
  if (!camsBox) return;
  const layout = camsBox.dataset.layout;
  const nb = natural('board');
  const np = natural('player');
  let seam = 0; // x of the line between two side-by-side cameras
  if (camsBox.dataset.cams !== 'both') {
    // One camera: its whole picture (a lone portrait camera keeps the blurred fill beside it)
    place(boxes.board, FULL, [0, 0, W, H]);
    place(boxes.player, FULL, [0, 0, W, H]);
  } else {
    const ab = fullWidth(nb);
    const ap = fullWidth(np);
    if (layout === 'split') {
      // Side by side, each as wide as its picture's share: two 16:9 cameras get their centre halves
      seam = clamp(W * ab / (ab + ap), MIN_COL, W - MIN_COL);
    } else {
      // The camera in focus keeps its picture's width, the other one fills the rest
      const focusBoard = layout !== 'player';
      const af = focusBoard ? ab : ap;
      const ao = focusBoard ? ap : ab;
      let other = W - af;
      if (af >= W - FULL_TOL || other < MIN_COL) {
        if (focusBoard) withCorner(boxes.board, nb, boxes.player, np);
        else withCorner(boxes.player, np, boxes.board, nb);
      } else {
        other = Math.min(other, Math.max(MIN_COL, ao * MAX_FILL));
        seam = focusBoard ? W - other : other;
      }
    }
    if (seam) {
      // Board camera left, player camera right in every layout, so switching only moves the seam
      place(boxes.board, nb, [0, 0, seam, H]);
      place(boxes.player, np, [seam, 0, W - seam, H]);
    }
  }
  camsBox.dataset.columns = seam ? '2' : '1';
  updateNeeds();
  const divider = camsBox.querySelector('.cam-divider');
  if (divider && seam) divider.style.left = px(seam - 2);
  // The scoreboard sits at the seam in the split layout (live.css .dock), never off the screen
  camsBox.parentElement?.style.setProperty('--seam', px(clamp(seam || W / 2, 64, W - 648)));
}

// Light mode: what each camera is needed for right now. Behind the idle screen or a card: a picture a
// second; the small corner picture: small and calm; else as much as the TV manages, zoomed in with more
// pixels
let onAir = false;
function paceOf(slot) {
  const layout = camsBox.dataset.layout;
  if (!onAir) return { interval: 1000, width: 640 };
  if (layout !== 'split' && layout !== slot) return { interval: 200, width: 640 };
  return { interval: 66, width: Math.min(1280, Math.round(960 * Math.max(1, Number(ctx.settings?.cameras?.[slot]?.zoom) || 1))) };
}

function applyPace() {
  if (!LITE) return;
  for (const slot of ['board', 'player']) {
    const live = boxes[slot].querySelector('canvas.cam-live');
    if (live) live.setPace(paceOf(slot));
  }
}

// Whether the scene on screen shows the cameras themselves (main.js)
export function setOnAir(on) {
  onAir = on;
  applyPace();
  updateNeeds();
}

// --- How sharp each camera must be on this screen (WebRTC quality steps, studio_webrtc.rs) -------------
// The picture lines of the camera's own picture that this screen shows: its framed size in the box ×
// the layout's scale × the stage's scale on the window × the screen's pixel density. Off air (idle
// screen, cards) a camera only feeds the blurred background or a dimmed picture: the smallest step.
function needLines(slot) {
  if (!onAir) return 1;
  const box = boxes[slot];
  const stage = camsBox.parentElement;
  const stageScale = stage ? stage.getBoundingClientRect().width / W : 1;
  const r = pictureRect(box);
  const f = box._framing;
  const sideways = f && (f.rot === 90 || f.rot === 270);
  // The source's height runs across the screen when the camera is turned
  const span = r ? (sideways ? r[2] - r[0] : r[3] - r[1]) : H;
  const dart = slot === 'board' ? (dartZoom()?.zoom || 1) : 1;
  return Math.round(span * (box._k || 1) * stageScale * (window.devicePixelRatio || 1) * dart);
}

function updateNeeds() {
  if (!camsBox) return;
  for (const slot of ['board', 'player']) {
    const video = boxes[slot].querySelector('video.cam-rtc');
    if (video && video.setNeed) video.setNeed(needLines(slot));
  }
}

function emptyCam(box, title, note, action) {
  const empty = el('div', 'cam-empty');
  empty.append(el('span', null, title));
  if (note) empty.append(el('small', null, note));
  if (action) {
    const btn = el('button', 'cam-action', action.label);
    btn.type = 'button';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = action.busy;
      const ok = await action.run();
      btn.textContent = ok ? action.done : action.label;
      btn.disabled = ok;
    });
    empty.append(btn);
  }
  box.replaceChildren(empty);
}

// The Board Manager streams its cameras only while Autodarts runs; this is its Start button
const STOPPED = 'Autodarts is stopped';
async function startAutodarts() {
  try {
    const res = await fetch('/api/studio/autodarts/start', { method: 'POST' });
    return res.ok;
  } catch {
    return false;
  }
}

function stopStreams() {
  while (streams.length) streams.pop().getTracks().forEach(t => t.stop());
  // Close the MJPEG connections so AutoGlow can release cameras that are no longer shown
  Object.values(boxes).forEach(box => {
    box.querySelectorAll('img').forEach(img => { img.onerror = null; img.src = ''; });
    box.querySelectorAll('canvas.cam-live, video.cam-rtc').forEach(c => c.closeStream());
  });
}

// Cameras that could not be played as H.264 here: they stay on MJPEG until the page is reloaded
const mjpegOnly = new Set();

// Camera on the AutoGlow computer, decoded off the main thread (livecam.js): as H.264 from its graphics
// chip when it can encode and this browser can decode it, else as MJPEG
function serverCamera(box, cam, title, key) {
  // With the dart zoom on, every camera runs `delay` seconds late (the same for all, so they stay in sync)
  const delay = outputDelay();
  const query = `cam=${encodeURIComponent(cam.device_id)}&res=${encodeURIComponent(ctx.settings?.camera_resolution || '720p')}${delay ? `&delay=${delay}` : ''}${ctx.demo ? '&preview=1' : ''}&t=${Date.now()}`;
  const retry = () => { if (cameraKey === key) serverCamera(box, cam, title, key); };
  // Without WebCodecs (a TV or phone on http://<LAN address>) the same H.264 comes over WebRTC
  if (ctx.settings?.h264_cameras && !h264Supported() && webrtcSupported() && !mjpegOnly.has(cam.device_id)) {
    const video = createWebrtcCamera(`/api/studio/webrtc?${query}`, {
      need: needLines(box === boxes.board ? 'board' : 'player'),
      onError: (reason, status) => {
        // WebRTC or its H.264 does not work here (no encoder, blocked network, old browser): MJPEG
        if (status === 0 || status === 415 || status === 500 || reason.startsWith('No H.264')) {
          reportCameraProblem(title, `${reason} - MJPEG instead`, status);
          mjpegOnly.add(cam.device_id);
          retry();
        } else {
          showCameraError(box, title, reason, retry, status);
        }
      },
      onEnded: () => { reportCameraProblem(title, 'WebRTC connection lost', 'ended'); setTimeout(retry, 1000); }
    });
    setMedia(box, video);
    return;
  }
  if (ctx.settings?.h264_cameras && h264Supported() && !mjpegOnly.has(cam.device_id)) {
    const video = createLiveCamera(`/api/studio/video?${query}`, {
      format: 'h264',
      onError: (reason, status) => {
        video.closeStream();
        // The camera itself is fine but not as H.264 here (no encoder, or this browser cannot play
        // it): MJPEG instead
        if (status === 415 || status === 0 || reason.startsWith('No H.264')) {
          mjpegOnly.add(cam.device_id);
          retry();
        } else {
          showCameraError(box, title, reason, retry, status);
        }
      },
      onEnded: () => { video.closeStream(); reportCameraProblem(title, 'Stream ended or stalled', 'ended'); setTimeout(retry, 1000); }
    });
    setMedia(box, video);
    return;
  }
  const url = `/api/studio/frame?${query}`;
  const canvas = createLiveCamera(url, {
    pace: LITE ? paceOf(box === boxes.board ? 'board' : 'player') : null,
    onError: (reason, status) => showError(reason, status),
    // AutoGlow restarted or the camera went away: connect again while it is still the chosen one
    onEnded: () => { canvas.closeStream(); reportCameraProblem(title, 'Stream ended or stalled', 'ended'); setTimeout(retry, 1000); }
  });
  const showError = (reason, status) => {
    canvas.closeStream();
    showCameraError(box, title, reason, retry, status);
  };
  setMedia(box, canvas);
}

// Camera problems also go to the AutoGlow log: a TV has no developer tools to see them
const reported = new Map();
function reportCameraProblem(title, reason, status) {
  const key = `${title}|${reason}|${status}`;
  if (Date.now() - (reported.get(key) || 0) < 60000) return;
  reported.set(key, Date.now());
  fetch('/api/studio/output-log', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ camera: title, message: reason || '', status: status ?? null, secure: window.isSecureContext, webcodecs: typeof VideoDecoder !== 'undefined' })
  }).catch(() => {});
}

// Why a camera shows no picture, with Autodarts' Start button when its cameras are stopped; tried again
function showCameraError(box, title, reason, retry, status) {
  reportCameraProblem(title, reason, status);
  const action = (reason || '').startsWith(STOPPED)
    ? { label: 'Start Autodarts', busy: 'Starting…', done: 'Started', run: async () => { const ok = await startAutodarts(); if (ok) setTimeout(retry, 1500); return ok; } }
    : null;
  emptyCam(box, title, reason || 'Camera not reachable', action);
  // Try again while this camera is still the chosen one (e.g. Autodarts let go of it)
  setTimeout(retry, 5000);
}

async function browserCamera(box, cam, title) {
  if (!navigator.mediaDevices?.getUserMedia) {
    emptyCam(box, title, 'This is a camera of another browser. In AutoGlow › Studio choose a camera of the AutoGlow computer to show it on every device.');
    return;
  }
  const want = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  try {
    let stream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { ...want, deviceId: { exact: cam.device_id } }, audio: false });
    } catch (err) {
      // Device ids can change; fall back to the camera with the same name
      const devices = await navigator.mediaDevices.enumerateDevices();
      const match = devices.find(d => d.kind === 'videoinput' && cam.label && d.label === cam.label);
      if (!match) throw err;
      stream = await navigator.mediaDevices.getUserMedia({ video: { ...want, deviceId: { exact: match.deviceId } }, audio: false });
    }
    streams.push(stream);
    const video = el('video');
    video.muted = true;
    video.autoplay = true;
    video.playsInline = true;
    video.srcObject = stream;
    setMedia(box, video);
  } catch (err) {
    emptyCam(box, title, `${cam.label || 'Camera'} not available: ${err.message || err.name}`);
  }
}

function startCamera(box, cam, title, chroma) {
  applyFraming(box, cam);
  box.dataset.kind = cam.kind || 'none';
  if (chroma) { box.replaceChildren(); return; }
  if (cam.kind === 'server' && cam.device_id) {
    serverCamera(box, cam, title, cameraKey);
  } else if (cam.kind === 'device' && cam.device_id) {
    browserCamera(box, cam, title);
  } else if (cam.kind === 'url' && cam.url) {
    // Video files/streams play in <video>; anything else (MJPEG, snapshots) as an image
    const isVideo = /\.(mp4|webm|ogg|m3u8)(\?|$)/i.test(cam.url);
    const media = el(isVideo ? 'video' : 'img');
    if (isVideo) { media.muted = true; media.autoplay = true; media.loop = true; media.playsInline = true; }
    media.src = cam.url;
    media.onerror = () => emptyCam(box, title, `Stream not reachable: ${cam.url}`);
    setMedia(box, media);
  } else {
    emptyCam(box, title, 'Choose a camera in AutoGlow › Studio');
  }
}

// What decides the stream itself; framing (rotation, zoom, pan, mirror) changes without reconnecting
const streamKey = cam => cam && [cam.kind, cam.device_id, cam.label, cam.url];

export function applyCameras(chroma) {
  const cams = ctx.settings?.cameras || {};
  applyFraming(boxes.board, cams.board || {});
  applyFraming(boxes.player, cams.player || {});
  arrange();
  const player = playerShown(cams);
  const key = JSON.stringify([streamKey(cams.board), player && streamKey(cams.player), ctx.settings?.camera_resolution, chroma, outputDelay()]);
  if (key === cameraKey) return;
  cameraKey = key;
  resetDartZoom();
  stopStreams();
  for (const [slot, title] of [['board', 'Board camera'], ['player', 'Player camera']]) {
    if (slot === 'player' ? player : hasCamera(cams[slot])) startCamera(boxes[slot], cams[slot], title, chroma);
    else boxes[slot].replaceChildren();
  }
}

// --- Idle background: the board camera, softly blurred (fill.js), behind the idle screen ---------------
function drawBlur() {
  const source = boxes.board.querySelector(MEDIA_SELECTOR) || boxes.player.querySelector(MEDIA_SELECTOR);
  if (!blurCanvas || !isReady(source)) return;
  const box = source.closest('.cam');
  if (drawSoft(source, blurCanvas, Number(box?.dataset.rot || 0), box?.classList.contains('mirror') ? -1 : 1)) {
    blurCanvas.classList.add('has-frame');
  }
}

export function setBlur(on) {
  clearInterval(blurTimer);
  blurTimer = null;
  if (on) {
    drawBlur();
    blurTimer = setInterval(drawBlur, BLUR_MS);
  }
}
