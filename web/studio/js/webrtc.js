// AutoGlow Studio - a camera over WebRTC (src/studio_webrtc.rs), for outputs that cannot decode H.264
// themselves: a TV or phone opens http://<LAN address>, which is no secure context, so it has no
// WebCodecs. WebRTC works there, and the TV's video chip plays its H.264 (a third of the data of the
// H.264 for this PC, a tenth of MJPEG). The browser sends an offer, AutoGlow answers with its addresses.
// Old TV browsers (Chrome 56) have no addTransceiver/ontrack: the older offer option and onaddstream.
// AutoGlow picks a quality step per viewer from the network and from how many picture lines the camera
// needs on this screen: setNeed() tells it when that changes (layout, scene, window size).

import { el } from './ctx.js';

// No frame this long after connecting: WebRTC does not work here (blocked UDP, no H.264), MJPEG instead
const FIRST_FRAME_MS = 12000;
// Disconnected this long: connect again
const LOST_MS = 4000;

export const webrtcSupported = () => typeof RTCPeerConnection !== 'undefined';

export function createWebrtcCamera(url, { need = 1080, onError, onEnded } = {}) {
  const video = el('video', 'cam-rtc');
  video.muted = true;
  video.autoplay = true;
  video.playsInline = true;
  video.setAttribute('playsinline', '');
  let pc = null;
  let closed = false;
  let lostTimer = 0;
  let firstTimer = 0;
  let session = null;
  let sentNeed = Math.round(need);
  let needTimer = 0;

  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(lostTimer);
    clearTimeout(firstTimer);
    clearTimeout(needTimer);
    try { if (pc) pc.close(); } catch (e) { /* closed already */ }
    video.srcObject = null;
  };
  const fail = (reason, status) => { if (!closed) { close(); if (onError) onError(reason, status); } };
  const ended = () => { if (!closed) { close(); if (onEnded) onEnded(); } };
  video.closeStream = close;

  // How many picture lines the camera needs now; sent shortly after it settles (layouts animate)
  const postNeed = () => {
    if (closed || !session || need === sentNeed) return;
    sentNeed = need;
    fetch(`/api/studio/webrtc/view?session=${session}&h=${need}`, { method: 'POST' }).catch(() => {});
  };
  video.setNeed = lines => {
    need = Math.max(1, Math.round(lines));
    clearTimeout(needTimer);
    needTimer = setTimeout(postNeed, 300);
  };

  // What arrives (for the lag readout and the output report): picture size, fps, data, loss, freezes
  let prev = null;
  video.rtcStats = async () => {
    if (!pc || closed) return null;
    let inbound = null;
    try {
      const report = await pc.getStats();
      report.forEach(r => { if (r.type === 'inbound-rtp' && (r.kind || r.mediaType) === 'video') inbound = r; });
    } catch (e) { return null; }
    if (!inbound) return null;
    const now = Date.now();
    const out = {
      kind: 'webrtc', session,
      size: inbound.frameWidth ? `${inbound.frameWidth}×${inbound.frameHeight}` : `${video.videoWidth}×${video.videoHeight}`,
      fps: inbound.framesPerSecond != null ? Math.round(inbound.framesPerSecond) : null,
      freezes: inbound.freezeCount != null ? inbound.freezeCount : null,
      kbps: null, loss: null, buffer_ms: null
    };
    if (prev) {
      const seconds = (now - prev.at) / 1000;
      if (seconds > 0) {
        out.kbps = Math.round(((inbound.bytesReceived - prev.bytes) * 8) / seconds / 1000);
        if (out.fps == null && inbound.framesDecoded != null) out.fps = Math.round((inbound.framesDecoded - prev.decoded) / seconds);
      }
      const lost = (inbound.packetsLost || 0) - prev.lost;
      const got = (inbound.packetsReceived || 0) - prev.received;
      out.loss = lost + got > 0 ? Math.round((1000 * Math.max(0, lost)) / (lost + got)) / 10 : 0;
      const emitted = (inbound.jitterBufferEmittedCount || 0) - prev.emitted;
      if (emitted > 0) out.buffer_ms = Math.round((1000 * ((inbound.jitterBufferDelay || 0) - prev.delay)) / emitted);
    }
    prev = {
      at: now, bytes: inbound.bytesReceived || 0, decoded: inbound.framesDecoded || 0, lost: inbound.packetsLost || 0,
      received: inbound.packetsReceived || 0, emitted: inbound.jitterBufferEmittedCount || 0, delay: inbound.jitterBufferDelay || 0
    };
    return out;
  };

  const show = stream => {
    if (video.srcObject === stream) return;
    video.srcObject = stream;
    const p = video.play();
    if (p && p.catch) p.catch(() => {});
  };

  // The picture is on screen: from now on a lost connection is tried again, not given up
  const onFrame = () => clearTimeout(firstTimer);
  video.addEventListener('loadeddata', onFrame);

  (async () => {
    try {
      pc = new RTCPeerConnection({ iceServers: [] });
      if (pc.addTransceiver) pc.addTransceiver('video', { direction: 'recvonly' });
      pc.ontrack = e => {
        // Show frames as soon as they arrive (no smoothing buffer: this is live)
        try { if ('playoutDelayHint' in e.receiver) e.receiver.playoutDelayHint = 0; } catch (err) { /* older */ }
        try { if ('jitterBufferTarget' in e.receiver) e.receiver.jitterBufferTarget = 0; } catch (err) { /* older */ }
        show(e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]));
      };
      if (!('ontrack' in pc)) pc.onaddstream = e => show(e.stream);
      pc.oniceconnectionstatechange = () => {
        const state = pc.iceConnectionState;
        if (state === 'failed' || state === 'closed') ended();
        else if (state === 'disconnected') { clearTimeout(lostTimer); lostTimer = setTimeout(ended, LOST_MS); }
        else if (state === 'connected' || state === 'completed') clearTimeout(lostTimer);
      };
      const offer = await pc.createOffer({ offerToReceiveVideo: true, offerToReceiveAudio: false });
      await pc.setLocalDescription(offer);
      const res = await fetch(`${url}&h=${sentNeed}`, { method: 'POST', headers: { 'Content-Type': 'application/sdp' }, body: pc.localDescription.sdp });
      if (closed) return;
      if (!res.ok) {
        let message = `HTTP ${res.status}`;
        try { message = (await res.json()).message || message; } catch (e) { /* not JSON */ }
        fail(message, res.status);
        return;
      }
      session = res.headers.get('X-Session');
      const sdp = await res.text();
      if (closed) return;
      // The need may have changed while connecting
      postNeed();
      await pc.setRemoteDescription({ type: 'answer', sdp });
      firstTimer = setTimeout(() => fail('No WebRTC picture', 0), FIRST_FRAME_MS);
    } catch (err) {
      // No H.264 in this browser's WebRTC, or WebRTC switched off: status 0 means "use MJPEG"
      fail(`WebRTC: ${(err && err.message) || err}`, 0);
    }
  })();
  return video;
}
