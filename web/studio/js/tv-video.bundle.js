(() => {
  // js/ctx.js
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== void 0 && text !== null) node.textContent = String(text);
    return node;
  }

  // js/webrtc.js
  var FIRST_FRAME_MS = 12e3;
  var LOST_MS = 4e3;
  var webrtcSupported = () => typeof RTCPeerConnection !== "undefined";
  function createWebrtcCamera(url, { need = 1080, onError, onEnded } = {}) {
    const video2 = el("video", "cam-rtc");
    video2.muted = true;
    video2.autoplay = true;
    video2.playsInline = true;
    video2.setAttribute("playsinline", "");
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
      try {
        if (pc) pc.close();
      } catch (e) {
      }
      video2.srcObject = null;
    };
    const fail = (reason, status) => {
      if (!closed) {
        close();
        if (onError) onError(reason, status);
      }
    };
    const ended = () => {
      if (!closed) {
        close();
        if (onEnded) onEnded();
      }
    };
    video2.closeStream = close;
    const postNeed = () => {
      if (closed || !session || need === sentNeed) return;
      sentNeed = need;
      fetch(`/api/studio/webrtc/view?session=${session}&h=${need}`, { method: "POST" }).catch(() => {
      });
    };
    video2.setNeed = (lines2) => {
      need = Math.max(1, Math.round(lines2));
      clearTimeout(needTimer);
      needTimer = setTimeout(postNeed, 300);
    };
    let prev = null;
    video2.rtcStats = async () => {
      if (!pc || closed) return null;
      let inbound = null;
      try {
        const report = await pc.getStats();
        report.forEach((r) => {
          if (r.type === "inbound-rtp" && (r.kind || r.mediaType) === "video") inbound = r;
        });
      } catch (e) {
        return null;
      }
      if (!inbound) return null;
      const now = Date.now();
      const out = {
        kind: "webrtc",
        session,
        size: inbound.frameWidth ? `${inbound.frameWidth}\xD7${inbound.frameHeight}` : `${video2.videoWidth}\xD7${video2.videoHeight}`,
        fps: inbound.framesPerSecond != null ? Math.round(inbound.framesPerSecond) : null,
        freezes: inbound.freezeCount != null ? inbound.freezeCount : null,
        kbps: null,
        loss: null,
        buffer_ms: null
      };
      if (prev) {
        const seconds = (now - prev.at) / 1e3;
        if (seconds > 0) {
          out.kbps = Math.round((inbound.bytesReceived - prev.bytes) * 8 / seconds / 1e3);
          if (out.fps == null && inbound.framesDecoded != null) out.fps = Math.round((inbound.framesDecoded - prev.decoded) / seconds);
        }
        const lost = (inbound.packetsLost || 0) - prev.lost;
        const got = (inbound.packetsReceived || 0) - prev.received;
        out.loss = lost + got > 0 ? Math.round(1e3 * Math.max(0, lost) / (lost + got)) / 10 : 0;
        const emitted = (inbound.jitterBufferEmittedCount || 0) - prev.emitted;
        if (emitted > 0) out.buffer_ms = Math.round(1e3 * ((inbound.jitterBufferDelay || 0) - prev.delay) / emitted);
      }
      prev = {
        at: now,
        bytes: inbound.bytesReceived || 0,
        decoded: inbound.framesDecoded || 0,
        lost: inbound.packetsLost || 0,
        received: inbound.packetsReceived || 0,
        emitted: inbound.jitterBufferEmittedCount || 0,
        delay: inbound.jitterBufferDelay || 0
      };
      return out;
    };
    const show = (stream) => {
      if (video2.srcObject === stream) return;
      video2.srcObject = stream;
      const p = video2.play();
      if (p && p.catch) p.catch(() => {
      });
    };
    const onFrame = () => clearTimeout(firstTimer);
    video2.addEventListener("loadeddata", onFrame);
    (async () => {
      try {
        pc = new RTCPeerConnection({ iceServers: [] });
        if (pc.addTransceiver) pc.addTransceiver("video", { direction: "recvonly" });
        pc.ontrack = (e) => {
          try {
            if ("playoutDelayHint" in e.receiver) e.receiver.playoutDelayHint = 0;
          } catch (err) {
          }
          try {
            if ("jitterBufferTarget" in e.receiver) e.receiver.jitterBufferTarget = 0;
          } catch (err) {
          }
          show(e.streams && e.streams[0] ? e.streams[0] : new MediaStream([e.track]));
        };
        if (!("ontrack" in pc)) pc.onaddstream = (e) => show(e.stream);
        pc.oniceconnectionstatechange = () => {
          const state = pc.iceConnectionState;
          if (state === "failed" || state === "closed") ended();
          else if (state === "disconnected") {
            clearTimeout(lostTimer);
            lostTimer = setTimeout(ended, LOST_MS);
          } else if (state === "connected" || state === "completed") clearTimeout(lostTimer);
        };
        const offer = await pc.createOffer({ offerToReceiveVideo: true, offerToReceiveAudio: false });
        await pc.setLocalDescription(offer);
        const res = await fetch(`${url}&h=${sentNeed}`, { method: "POST", headers: { "Content-Type": "application/sdp" }, body: pc.localDescription.sdp });
        if (closed) return;
        if (!res.ok) {
          let message = `HTTP ${res.status}`;
          try {
            message = (await res.json()).message || message;
          } catch (e) {
          }
          fail(message, res.status);
          return;
        }
        session = res.headers.get("X-Session");
        const sdp = await res.text();
        if (closed) return;
        postNeed();
        await pc.setRemoteDescription({ type: "answer", sdp });
        firstTimer = setTimeout(() => fail("No WebRTC picture", 0), FIRST_FRAME_MS);
      } catch (err) {
        fail(`WebRTC: ${err && err.message || err}`, 0);
      }
    })();
    return video2;
  }

  // js/tv-video.js
  var params = new URLSearchParams(location.search);
  var DEBUG = params.get("debug") === "1";
  var info = document.getElementById("info");
  var lines = () => Math.round(window.innerHeight * (window.devicePixelRatio || 1));
  var fallback = () => location.replace(`/studio/live${location.search}`);
  var video = null;
  var failures = 0;
  function connect() {
    if (video) video.remove();
    video = createWebrtcCamera("/api/studio/webrtc?render=1", {
      need: lines(),
      onError: (message, status) => {
        if (status === 0 || status === 503 || ++failures >= 3) fallback();
        else setTimeout(connect, 3e3);
        if (DEBUG) info.textContent = message;
      },
      onEnded: () => setTimeout(connect, 1e3)
    });
    video.addEventListener("loadeddata", () => {
      failures = 0;
    });
    document.body.appendChild(video);
  }
  if (!webrtcSupported()) fallback();
  else {
    connect();
    let resized = 0;
    window.addEventListener("resize", () => {
      clearTimeout(resized);
      resized = setTimeout(() => video && video.setNeed && video.setNeed(lines()), 400);
    });
    const page = Math.random().toString(36).slice(2, 10);
    let ticks = 0;
    setInterval(async () => {
      const st = video && video.rtcStats ? await video.rtcStats() : null;
      if (!st) return;
      const n = (v) => v == null ? "\u2013" : v;
      if (DEBUG) info.textContent = `Video ${n(st.size)}  ${n(st.fps)} fps  ${n(st.kbps)} kbit/s
loss ${n(st.loss)} %  buffer ${n(st.buffer_ms)} ms  freezes ${n(st.freezes)}`;
      if (++ticks % 5 === 0) {
        const body = { page, scene: "video", screen: `${innerWidth}\xD7${innerHeight}@${(window.devicePixelRatio || 1).toFixed(2)}`, cameras: [Object.assign({ name: "Studio video" }, st)] };
        fetch("/api/studio/output-stats", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).catch(() => {
        });
      }
    }, 2e3);
  }
})();
