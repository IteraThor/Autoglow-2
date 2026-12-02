(() => {
  var __defProp = Object.defineProperty;
  var __defProps = Object.defineProperties;
  var __getOwnPropDescs = Object.getOwnPropertyDescriptors;
  var __getOwnPropSymbols = Object.getOwnPropertySymbols;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __propIsEnum = Object.prototype.propertyIsEnumerable;
  var __defNormalProp = (obj, key, value) => key in obj ? __defProp(obj, key, { enumerable: true, configurable: true, writable: true, value }) : obj[key] = value;
  var __spreadValues = (a, b) => {
    for (var prop in b || (b = {}))
      if (__hasOwnProp.call(b, prop))
        __defNormalProp(a, prop, b[prop]);
    if (__getOwnPropSymbols)
      for (var prop of __getOwnPropSymbols(b)) {
        if (__propIsEnum.call(b, prop))
          __defNormalProp(a, prop, b[prop]);
      }
    return a;
  };
  var __spreadProps = (a, b) => __defProps(a, __getOwnPropDescs(b));

  // js/camera-worker.js
  var controller = null;
  var received = 0;
  var dropped = 0;
  var bytesRead = 0;
  var Bytes = class {
    constructor() {
      this.buf = new Uint8Array(1 << 20);
      this.len = 0;
    }
    push(value) {
      if (this.len + value.length > this.buf.length) {
        const bigger = new Uint8Array(Math.max(this.buf.length * 2, this.len + value.length));
        bigger.set(this.buf.subarray(0, this.len));
        this.buf = bigger;
      }
      this.buf.set(value, this.len);
      this.len += value.length;
    }
    consume(n) {
      this.buf.copyWithin(0, n, this.len);
      this.len -= n;
    }
  };
  var pace = null;
  var REST = 1.5;
  var wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  async function pullFrames(url, fail) {
    let seq = 0;
    let sourceWidth = 0;
    const next = async () => {
      let res;
      try {
        res = await fetch(`${url}&after=${seq}`, { cache: "no-store" });
        if (res.ok) {
          const blob = await res.blob();
          seq = Number(res.headers.get("X-Seq")) || 0;
          received++;
          bytesRead += blob.size;
          return { blob, lag: { sent: Number(res.headers.get("X-Sent")), encode: 0, queued: 0, arrived: Date.now(), decoded: 0 } };
        }
      } catch (e) {
        fail("Camera not reachable", -1);
        return null;
      }
      let message = "";
      try {
        message = (await res.json()).message || "";
      } catch (e) {
      }
      fail(message, res.status);
      return null;
    };
    let coming = next();
    for (; ; ) {
      const used = coming;
      const got = await used;
      if (!got) return;
      const started = performance.now();
      if (!pace) coming = next();
      try {
        const options = { premultiplyAlpha: "none", colorSpaceConversion: "none" };
        if (pace && sourceWidth > pace.width * 1.2) {
          options.resizeWidth = pace.width;
          options.resizeQuality = "low";
        }
        const frame = await createImageBitmap(got.blob, options);
        if (!options.resizeWidth) sourceWidth = frame.width;
        got.lag.decoded = Date.now();
        self.postMessage({ type: "frame", frame, received, dropped, bytes: bytesRead, lag: got.lag }, [frame]);
      } catch (e) {
      }
      if (pace) {
        const worked = performance.now() - started;
        await wait(Math.max(pace.interval - worked, worked * REST));
        if (coming === used) coming = next();
      }
    }
  }
  var MAX_DECODE_QUEUE = 4;
  function boxHeader(buf, at, len) {
    if (at + 8 > len) return null;
    const view = new DataView(buf.buffer, buf.byteOffset + at, 8);
    const size = view.getUint32(0);
    const type = String.fromCharCode(buf[at + 4], buf[at + 5], buf[at + 6], buf[at + 7]);
    return size >= 8 ? { size, type } : null;
  }
  function avcC(init) {
    for (let i = 4; i + 4 <= init.length; i++) {
      if (init[i] === 97 && init[i + 1] === 118 && init[i + 2] === 99 && init[i + 3] === 67) {
        const size = new DataView(init.buffer, init.byteOffset + i - 4, 4).getUint32(0);
        return init.slice(i + 4, i - 4 + size);
      }
    }
    return null;
  }
  function isKeyframe(data) {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let pos = 0; pos + 5 <= data.length; ) {
      if ((data[pos + 4] & 31) === 5) return true;
      pos += 4 + view.getUint32(pos);
    }
    return false;
  }
  function h264Reader(codec, fail) {
    const bytes = new Bytes();
    let init = new Uint8Array(0);
    let decoder = null;
    let needKey = true;
    let timestamp = 0;
    let stamp = null;
    const lags = /* @__PURE__ */ new Map();
    const output = (frame) => {
      const lag = lags.get(frame.timestamp) || null;
      lags.delete(frame.timestamp);
      if (lag) lag.decoded = Date.now();
      self.postMessage({ type: "frame", frame, received, dropped, bytes: bytesRead, lag }, [frame]);
    };
    const configure = async () => {
      const config = { codec, description: avcC(init), hardwareAcceleration: "prefer-hardware", optimizeForLatency: true };
      let ok = false;
      try {
        ok = (await VideoDecoder.isConfigSupported(config)).supported;
      } catch (e) {
      }
      if (!ok) {
        delete config.hardwareAcceleration;
        try {
          ok = (await VideoDecoder.isConfigSupported(config)).supported;
        } catch (e) {
        }
      }
      if (!ok) {
        fail(`This browser cannot decode ${codec}`, 415);
        return;
      }
      decoder = new VideoDecoder({ output, error: (e) => fail(`Video decoder: ${e.message}`, 0) });
      decoder.configure(config);
    };
    return {
      push(value) {
        bytes.push(value);
        const { buf } = bytes;
        let at = 0;
        let moof = false;
        for (; ; ) {
          const head = boxHeader(buf, at, bytes.len);
          if (!head || at + head.size > bytes.len) break;
          const box = buf.subarray(at, at + head.size);
          if (head.type === "ftyp" || head.type === "moov") {
            const joined = new Uint8Array(init.length + box.length);
            joined.set(init);
            joined.set(box, init.length);
            init = joined;
            if (head.type === "moov") configure();
          } else if (head.type === "agts" && head.size >= 24) {
            const v = new DataView(buf.buffer, buf.byteOffset + at + 8, 16);
            stamp = { sent: v.getUint32(0) * 4294967296 + v.getUint32(4), encode: v.getUint32(8), queued: v.getUint32(12) };
          } else if (head.type === "moof") {
            moof = true;
          } else if (head.type === "mdat" && moof) {
            moof = false;
            received++;
            const data = box.slice(8);
            const key = isKeyframe(data);
            if (decoder && decoder.state === "configured" && decoder.decodeQueueSize > MAX_DECODE_QUEUE) needKey = true;
            const stamped = stamp;
            stamp = null;
            if (!decoder || decoder.state !== "configured" || needKey && !key) {
              dropped++;
            } else {
              needKey = false;
              timestamp += 33333;
              if (stamped) {
                lags.set(timestamp, __spreadProps(__spreadValues({}, stamped), { arrived: Date.now(), decoded: 0 }));
                if (lags.size > 60) lags.delete(lags.keys().next().value);
              }
              decoder.decode(new EncodedVideoChunk({ type: key ? "key" : "delta", timestamp, data }));
            }
          }
          at += head.size;
        }
        if (moof) {
          let back = 0;
          let prev = null;
          for (let p = 0; p < at; ) {
            const h = boxHeader(buf, p, bytes.len);
            if (h.type === "moof") back = prev && prev.type === "agts" ? prev.at : p;
            prev = { type: h.type, at: p };
            p += h.size;
          }
          at = back;
        }
        if (at) bytes.consume(at);
      },
      close() {
        if (decoder && decoder.state !== "closed") decoder.close();
      }
    };
  }
  async function open(url, format) {
    close();
    if (format !== "h264") {
      pullFrames(url, (message, status) => self.postMessage({ type: "error", message, status }));
      return;
    }
    const ctrl = new AbortController();
    controller = ctrl;
    let failed = false;
    const fail = (message, status) => {
      if (failed || ctrl.signal.aborted) return;
      failed = true;
      ctrl.abort();
      self.postMessage({ type: "error", message, status });
    };
    let res;
    try {
      res = await fetch(url, { signal: ctrl.signal, cache: "no-store" });
    } catch (e) {
      fail("Camera not reachable", -1);
      return;
    }
    if (!res.ok) {
      let message = "";
      try {
        message = (await res.json()).message || "";
      } catch (e) {
      }
      fail(message, res.status);
      return;
    }
    if (typeof VideoDecoder === "undefined") {
      fail("This browser has no video decoder (WebCodecs)", 415);
      return;
    }
    const reader = h264Reader(res.headers.get("X-Codec") || "avc1.640028", fail);
    ctrl.signal.addEventListener("abort", () => reader.close());
    const body = res.body.getReader();
    try {
      for (; ; ) {
        const { value, done } = await body.read();
        if (done || ctrl.signal.aborted) break;
        bytesRead += value.length;
        reader.push(value);
      }
    } catch (e) {
    }
    reader.close();
    if (!ctrl.signal.aborted) self.postMessage({ type: "ended" });
  }
  function close() {
    if (controller) controller.abort();
    controller = null;
  }
  self.onmessage = ({ data }) => {
    if ((data == null ? void 0 : data.type) === "open") {
      pace = data.pace || null;
      open(data.url, data.format || "mjpeg");
    } else if ((data == null ? void 0 : data.type) === "pace") pace = data.pace;
    else if ((data == null ? void 0 : data.type) === "close") close();
  };
})();
