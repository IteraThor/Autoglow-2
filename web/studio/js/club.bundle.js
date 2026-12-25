(() => {
  // js/tv-compat.js
  window.__started = 1;
  if (!Array.prototype.flatMap) {
    Object.defineProperty(Array.prototype, "flatMap", {
      configurable: true,
      writable: true,
      value(fn, self) {
        return this.reduce((out, x, i, a) => out.concat(fn.call(self, x, i, a)), []);
      }
    });
  }
  if (!Object.fromEntries) {
    Object.fromEntries = (it) => {
      const o = {};
      for (const [k, v] of it) o[k] = v;
      return o;
    };
  }
  if (!Promise.prototype.finally) {
    Object.defineProperty(Promise.prototype, "finally", {
      configurable: true,
      writable: true,
      value(fn) {
        return this.then((v) => Promise.resolve(fn()).then(() => v), (e) => Promise.resolve(fn()).then(() => {
          throw e;
        }));
      }
    });
  }
  if (!Element.prototype.replaceChildren) {
    Element.prototype.replaceChildren = function() {
      while (this.firstChild) this.removeChild(this.firstChild);
      for (let i = 0; i < arguments.length; i++) {
        const n = arguments[i];
        this.appendChild(typeof n === "string" ? document.createTextNode(n) : n);
      }
    };
  }

  // js/tournament-dom.js
  var EASE = "cubic-bezier(.2, .8, .2, 1)";
  var calm = () => document.documentElement.classList.contains("calm");
  function sameKind(a, b) {
    return a.nodeType === b.nodeType && a.nodeName === b.nodeName;
  }
  function patchNode(old, fresh, entered) {
    if (old.nodeType !== 1) {
      if (old.nodeValue !== fresh.nodeValue) old.nodeValue = fresh.nodeValue;
      return;
    }
    for (const a of [...old.attributes]) if (!fresh.hasAttribute(a.name)) old.removeAttribute(a.name);
    for (const a of fresh.attributes) if (old.getAttribute(a.name) !== a.value) old.setAttribute(a.name, a.value);
    if (!old.classList.contains("num")) patchChildren(old, fresh, entered);
  }
  function patchChildren(old, fresh, entered) {
    const keyed = /* @__PURE__ */ new Map();
    for (const c of old.children) if (c.dataset.k) keyed.set(c.dataset.k, c);
    let cur2 = old.firstChild;
    for (const n of [...fresh.childNodes]) {
      const key = n.nodeType === 1 ? n.dataset.k : "";
      let match = null;
      if (key) match = keyed.get(key);
      else if (cur2 && sameKind(cur2, n) && !(cur2.nodeType === 1 && cur2.dataset.k)) match = cur2;
      if (match && sameKind(match, n)) {
        if (match === cur2) cur2 = cur2.nextSibling;
        else old.insertBefore(match, cur2);
        if (key) keyed.delete(key);
        patchNode(match, n, entered);
      } else {
        old.insertBefore(n, cur2);
        entered.push(n);
      }
    }
    while (cur2) {
      const next2 = cur2.nextSibling;
      old.removeChild(cur2);
      cur2 = next2;
    }
  }
  function patch(el, html) {
    if (el._html === html) return false;
    el._html = html;
    const before = /* @__PURE__ */ new Map();
    el.querySelectorAll("[data-flip]").forEach((n) => before.set(n.dataset.flip, n.getBoundingClientRect()));
    const tpl = document.createElement("template");
    tpl.innerHTML = html;
    const entered = [];
    patchChildren(el, tpl.content, entered);
    el.querySelectorAll("[data-flip]").forEach((n) => {
      const a = before.get(n.dataset.flip);
      if (!a) return;
      const b = n.getBoundingClientRect();
      const dx = a.left - b.left;
      const dy = a.top - b.top;
      if (Math.abs(dx) > 1 || Math.abs(dy) > 1) n.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: 650, easing: EASE });
    });
    let i = 0;
    for (const n of entered) {
      if (n.nodeType !== 1) continue;
      for (const e of [...n.hasAttribute("data-in") ? [n] : [], ...n.querySelectorAll("[data-in]")]) {
        e.animate(calm() ? [{ opacity: 0 }, { opacity: 1 }] : [{ opacity: 0, transform: "translateY(1.4rem)" }, { opacity: 1, transform: "none" }], { duration: 480, delay: Math.min(i, 10) * 55, easing: EASE, fill: "backwards" });
        i += 1;
      }
    }
    return true;
  }
  function reset(el) {
    el.replaceChildren();
    el._html = void 0;
    el._slots = void 0;
  }

  // js/tournament-model.js
  var esc = (s) => String(s != null ? s : "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

  // js/tournament-ticker.js
  var SPEED = { slow: 8, normal: 12, fast: 17 };
  var itemHTML = ([tag, html]) => `<span class="tk-i${tag ? "" : " own"}">${tag ? `<em>${esc(tag)}</em>` : '<i class="tk-star"></i>'}<span>${html}</span></span>`;
  function makeTicker(el) {
    let shown = "";
    let waiting = null;
    let speed = SPEED.normal;
    const track = document.createElement("div");
    track.className = "tk-run";
    el.replaceChildren(track);
    const lay = (html) => {
      shown = html;
      track.style.animation = "none";
      track.innerHTML = `<div class="tk-u">${html}</div>`;
      const unit2 = track.firstChild;
      const one = unit2.scrollWidth || 1;
      const reps = Math.max(1, Math.ceil(el.clientWidth / one));
      unit2.innerHTML = html.repeat(reps);
      track.appendChild(unit2.cloneNode(true));
      const rem = parseFloat(document.documentElement.style.fontSize) || 10;
      void track.offsetWidth;
      track.style.animation = "";
      track.style.animationDuration = `${(unit2.scrollWidth / (speed * rem)).toFixed(2)}s`;
    };
    track.addEventListener("animationiteration", () => {
      if (waiting !== null) {
        const w = waiting;
        waiting = null;
        lay(w);
      }
    });
    return {
      update(items, cfg2) {
        const sp = SPEED[cfg2.ticker_speed] || SPEED.normal;
        const html = items.map(itemHTML).join("");
        el.hidden = !html;
        if (!html) {
          shown = "";
          waiting = null;
          return;
        }
        if (sp !== speed || !shown) {
          speed = sp;
          return lay(html);
        }
        if (html !== shown) waiting = html;
      },
      // After a resize or a new text size, lay it out again
      relayout() {
        if (shown) lay(waiting != null ? waiting : shown);
        waiting = null;
      }
    };
  }

  // js/lite.js
  var TV = /web0s|webos|netcast|tizen|smart-?tv|hbbtv|bravia|viera|vidaa|android ?tv|google ?tv|\baft[a-z0-9]+\b|crkey|roku/i;
  var params = new URLSearchParams(location.search);
  var asked = params.get("lite");
  var LITE = asked === "1" || asked !== "0" && TV.test(navigator.userAgent);
  var AUTO = params.get("auto") === "1" && window.self === window.top;
  var MIN_FPS = 18;
  var SAMPLE_MS = 3e3;
  var EVERY_MS = 1e4;
  function startLite(page) {
    if (LITE) document.documentElement.classList.add("lite");
    if (AUTO) tellTv();
    if (!AUTO && (LITE || asked === "0" || window.self !== window.top)) return;
    let slow = 0;
    const sample = () => {
      if (document.hidden) {
        setTimeout(sample, EVERY_MS);
        return;
      }
      const t0 = performance.now();
      let frames = 0;
      let hidden = false;
      const onHide = () => {
        hidden = true;
      };
      document.addEventListener("visibilitychange", onHide);
      const count = () => {
        frames++;
        const ms = performance.now() - t0;
        if (ms < SAMPLE_MS && !hidden) {
          requestAnimationFrame(count);
          return;
        }
        document.removeEventListener("visibilitychange", onHide);
        const fps = frames / ms * 1e3;
        slow = !hidden && fps < MIN_FPS ? slow + 1 : 0;
        if (slow < 2) {
          setTimeout(sample, slow ? 0 : EVERY_MS);
          return;
        }
        const go = () => {
          if (AUTO) {
            location.replace(`/tv?failed=${LITE ? "lite" : "page"}${params.get("debug") ? "&debug=1" : ""}`);
            return;
          }
          const q = new URLSearchParams(location.search);
          q.set("lite", "1");
          location.replace(`${location.pathname}?${q}`);
        };
        fetch("/api/studio/output-log", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ camera: page, message: `Too slow here (${fps.toFixed(1)} fps): ${AUTO ? LITE ? "the video next" : "trying the light page" : "light mode"}`, secure: window.isSecureContext, webcodecs: typeof VideoDecoder !== "undefined" })
        }).then(go, go);
      };
      requestAnimationFrame(count);
    };
    setTimeout(sample, 1500);
  }
  function tellTv() {
    const update = (change) => {
      try {
        const r = JSON.parse(localStorage.getItem("agTv")) || {};
        change(r);
        localStorage.setItem("agTv", JSON.stringify(r));
      } catch (e) {
      }
    };
    setInterval(() => update((r) => {
      r.alive = Date.now();
    }), 1e4);
    setTimeout(() => update((r) => {
      r.mode = LITE ? "lite" : "page";
      r.ok = true;
    }), 45e3);
  }

  // js/club-i18n.js
  var DE = {
    // Frame
    "Club Stats": "Clubstatistik",
    "Leaderboard": "Rangliste",
    "Player of the month": "Spieler des Monats",
    "Spotlight": "Im Rampenlicht",
    "Club records": "Clubrekorde",
    "Rivalry": "Rivalit\xE4t",
    "On fire": "In Topform",
    "The club in numbers": "Der Club in Zahlen",
    "Where the club hits": "Wo der Club trifft",
    "Recent results": "Letzte Ergebnisse",
    "Milestones": "Meilensteine",
    "Fun stats": "Kuriose Statistik",
    "Reconnecting\u2026": "Verbinde neu\u2026",
    "Play the first games \u2013 the numbers show up here": "Spielt die ersten Partien \u2013 hier erscheinen die Zahlen",
    "Nothing to show yet": "Noch nichts zu zeigen",
    // Periods
    "Today": "Heute",
    "This week": "Diese Woche",
    "All time": "Gesamt",
    "Season {}": "Saison {}",
    "Last 30 days": "Letzte 30 Tage",
    // Stats
    "Average": "Average",
    "First 9 average": "First-9-Average",
    "Checkout rate": "Checkout-Quote",
    "Win rate": "Siegquote",
    "180s": "180er",
    "140+ visits": "140+ Aufnahmen",
    "100+ visits": "100+ Aufnahmen",
    "Highest checkout": "H\xF6chstes Checkout",
    "Best leg": "Bestes Leg",
    "Club rating": "Club-Rating",
    "Treble rate": "Triple-Quote",
    "Double rate": "Doppel-Quote",
    "Games played": "Gespielte Partien",
    "Games": "Partien",
    "Wins": "Siege",
    "Legs": "Legs",
    "Rating": "Rating",
    "Best average": "Bester Average",
    "Best first 9": "Bester First-9-Average",
    "Best checkout rate": "Beste Checkout-Quote",
    "Best win rate": "Beste Siegquote",
    "Most 180s": "Die meisten 180er",
    "Most 140+": "Die meisten 140+",
    "Most 100+": "Die meisten 100+",
    "Best treble rate": "Beste Triple-Quote",
    "Best double rate": "Beste Doppel-Quote",
    "Most games": "Die meisten Partien",
    "Rating gain": "Rating-Plus",
    "darts": "Darts",
    "times": "mal",
    "games": "Partien",
    "Form": "Form",
    "Last {} games": "Letzte {} Partien",
    "Where {} hits": "Wo {} trifft",
    "{} darts": "{} Darts",
    // Records
    "Fewest darts \xB7 501": "Wenigste Darts \xB7 501",
    "Most 180s in a match": "Die meisten 180er in einer Partie",
    "Best match average": "Bester Average einer Partie",
    "Best first 9 in a match": "Bester First-9 einer Partie",
    "Longest win streak": "L\xE4ngste Siegesserie",
    "NEW": "NEU",
    // Rivalry, fire
    "Last {}": "Letzte {}",
    "{} games played": "{} Partien gespielt",
    "Rating climber": "Rating-Aufsteiger",
    "Win streak": "Siegesserie",
    "Average up": "Average-Sprung",
    "wins in a row": "Siege in Folge",
    // Counters
    "Darts thrown": "Geworfene Darts",
    "Checkouts": "Checkouts",
    "Legs played": "Gespielte Legs",
    "Ton+ visits": "Aufnahmen 100+",
    "+{} today": "+{} heute",
    "Most hit": "Am h\xE4ufigsten",
    // Milestones
    "{} games": "{} Partien",
    "First 180": "Erste 180",
    "{} \xD7 180": "{} \xD7 180",
    "First ton-plus checkout ({})": "Erstes Checkout \xFCber 100 ({})",
    "Done": "Geschafft",
    // Fun
    "Bed & breakfast": "Bed & Breakfast",
    "A visit of exactly 26 \u2013 the classic 20, 1, 5": "Eine Aufnahme von genau 26 \u2013 der Klassiker 20, 1, 5",
    "Shanghai": "Shanghai",
    "Single, double and treble of one number in one visit": "Single, Doppel und Triple einer Zahl in einer Aufnahme",
    "Three in a bed": "Drei in einem Bett",
    "All three darts in the same double or treble": "Alle drei Darts im selben Doppel oder Triple",
    "Off the board": "Daneben",
    "Darts that missed the board": "Darts, die das Board verfehlt haben",
    "Bust king": "Bust-K\xF6nig",
    "Busted visits": "\xDCberworfene Aufnahmen",
    "Madhouse": "Madhouse",
    "Legs finished on double 1": "Legs auf Doppel 1 beendet",
    "Double trouble": "Doppel-Drama",
    "Most darts at a double in one leg": "Die meisten Darts aufs Doppel in einem Leg",
    "Marathon leg": "Marathon-Leg",
    "Most darts needed to win a leg": "Die meisten Darts f\xFCr ein gewonnenes Leg",
    "Wrong neighbour": "Falscher Nachbar",
    "Single 1s and 5s \u2013 right next to the 20": "Einfache 1en und 5en \u2013 direkt neben der 20",
    "Bullseye club": "Bullseye-Club",
    "Bullseyes hit": "Getroffene Bullseyes",
    "Bag of nuts": "Bag of Nuts",
    "A visit of exactly 45": "Eine Aufnahme von genau 45",
    "Night owl": "Nachteule",
    "The latest game of the night": "Die sp\xE4teste Partie der Nacht",
    "Bullseyes": "Bullseyes",
    "Busts": "Busts",
    "Shanghais": "Shanghais",
    // Ticker
    "New record": "Neuer Rekord",
    "Result": "Ergebnis",
    "Milestone": "Meilenstein",
    "Leader": "Spitze"
  };
  var lang = "en";
  function setLang(l) {
    lang = l === "de" || l !== "en" && /^de\b/i.test(navigator.languages && navigator.languages[0] || navigator.language || "") ? "de" : "en";
    document.documentElement.lang = lang;
    return lang;
  }
  function t(en, ...args) {
    const s = lang === "de" && DE[en] || en;
    let i = 0;
    return s.replace(/\{\}/g, () => {
      var _a;
      return String((_a = args[i++]) != null ? _a : "");
    });
  }
  var locale = () => lang === "de" ? "de-DE" : "en-GB";
  function fmt(v, places = 0) {
    const n = Number(v) || 0;
    try {
      return n.toLocaleString(locale(), { minimumFractionDigits: places, maximumFractionDigits: places });
    } catch (err) {
      return n.toFixed(places);
    }
  }
  function monthName(ts) {
    try {
      return new Date(ts * 1e3).toLocaleDateString(locale(), { month: "long" });
    } catch (err) {
      return "";
    }
  }
  function day(ts) {
    try {
      return new Date(ts * 1e3).toLocaleDateString(locale(), { day: "numeric", month: "short", year: "numeric" });
    } catch (err) {
      return "";
    }
  }
  function time(ts) {
    try {
      return new Date(ts * 1e3).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
    } catch (err) {
      return "";
    }
  }
  function today() {
    try {
      return (/* @__PURE__ */ new Date()).toLocaleDateString(locale(), { weekday: "long", day: "numeric", month: "long" });
    } catch (err) {
      return "";
    }
  }
  function clock() {
    try {
      return (/* @__PURE__ */ new Date()).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
    } catch (err) {
      return "";
    }
  }
  function periodName(period, from) {
    if (period === "today") return t("Today");
    if (period === "week") return t("This week");
    if (period === "month" || period === "last_month") return monthName(from || Date.now() / 1e3);
    if (period === "season") return t("Season {}", new Date((from || Date.now() / 1e3) * 1e3).getFullYear());
    return t("All time");
  }

  // js/club-board.js
  var ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  var R = { bull: 6.35 / 170, outerBull: 15.9 / 170, trebleIn: 99 / 170, trebleOut: 107 / 170, doubleIn: 162 / 170, doubleOut: 1 };
  var VB = 1.32;
  var f = (n) => n.toFixed(4);
  function piece(r0, r1, a0, a1) {
    const p = (r, a) => `${f(r * Math.sin(a * Math.PI / 180))} ${f(-r * Math.cos(a * Math.PI / 180))}`;
    return `M${p(r1, a0)}A${r1} ${r1} 0 0 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 0 0 ${p(r0, a0)}Z`;
  }
  var cached = "";
  function face() {
    if (cached) return cached;
    let s = `<circle class="db-rim" r="${VB - 0.01}"/><circle class="db-back" r="1.04"/>`;
    ORDER.forEach((n, i) => {
      const a0 = i * 18 - 9;
      const a1 = i * 18 + 9;
      const even = i % 2 === 0;
      s += `<path class="${even ? "db-a" : "db-b"}" d="${piece(R.outerBull, R.trebleIn, a0, a1)}"/>`;
      s += `<path class="${even ? "db-c" : "db-d"}" d="${piece(R.trebleIn, R.trebleOut, a0, a1)}"/>`;
      s += `<path class="${even ? "db-a" : "db-b"}" d="${piece(R.trebleOut, R.doubleIn, a0, a1)}"/>`;
      s += `<path class="${even ? "db-c" : "db-d"}" d="${piece(R.doubleIn, R.doubleOut, a0, a1)}"/>`;
      const a = i * 18 * Math.PI / 180;
      s += `<text class="db-n" x="${f(1.17 * Math.sin(a))}" y="${f(-1.17 * Math.cos(a) + 0.045)}">${n}</text>`;
    });
    s += `<circle class="db-d" r="${f(R.outerBull)}"/><circle class="db-c" r="${f(R.bull)}"/>`;
    s += `<g class="db-w">${[R.trebleIn, R.trebleOut, R.doubleIn, R.doubleOut, R.outerBull].map((r) => `<circle r="${f(r)}"/>`).join("")}</g>`;
    cached = s;
    return s;
  }
  function dartPos(d) {
    if (typeof d.x === "number" && typeof d.y === "number") return { x: d.x, y: d.y };
    if (d.n === 25) return d.m === 2 ? { x: 0, y: 0 } : { x: 0, y: -(R.bull + R.outerBull) / 2 };
    const i = ORDER.indexOf(d.n);
    if (i < 0 || !d.m) return { x: 0.75, y: -0.75 };
    const r = d.m === 3 ? (R.trebleIn + R.trebleOut) / 2 : d.m === 2 ? (R.doubleIn + R.doubleOut) / 2 : 0.4;
    const a = i * 18 * Math.PI / 180;
    return { x: r * Math.sin(a), y: r * Math.cos(a) };
  }
  function board({ darts = [], heat = false, cls = "" } = {}) {
    const pins = darts.map((d, i) => {
      const p = dartPos(d);
      return `<g class="db-pin" transform="translate(${f(p.x)} ${f(-p.y)})"><g class="db-pop" style="animation-delay:${(0.5 + i * 0.4).toFixed(1)}s"><circle r=".075"/><text y=".032">${i + 1}</text></g></g>`;
    }).join("");
    return `<div class="dbw ${cls}"><svg class="db" viewBox="${-VB} ${-VB} ${VB * 2} ${VB * 2}" aria-hidden="true">${face()}${pins}</svg>${heat ? '<canvas class="db-heat"></canvas>' : ""}</div>`;
  }
  function palette(accentRgb2) {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 1;
    const g = c.getContext("2d");
    const grad = g.createLinearGradient(0, 0, 256, 0);
    grad.addColorStop(0, `rgba(${accentRgb2}, 1)`);
    grad.addColorStop(0.45, "#ff5a1f");
    grad.addColorStop(0.78, "#ffc531");
    grad.addColorStop(1, "#ffffff");
    g.fillStyle = grad;
    g.fillRect(0, 0, 256, 1);
    return g.getImageData(0, 0, 256, 1).data;
  }
  function paintHeat(canvas, heat, accentRgb2) {
    if (!canvas || !heat || !heat.bins || !heat.bins.length) return;
    const W = 420;
    canvas.width = W;
    canvas.height = W;
    const ctx2 = canvas.getContext("2d");
    const cell = 2 * heat.r / heat.size;
    const px = (u) => (u + VB) / (2 * VB) * W;
    const max = Math.max(...heat.bins.map((b) => b[2]));
    const rad = cell / (2 * VB) * W * 2.4;
    for (const [i, j, n] of heat.bins) {
      const cx = px(-heat.r + (i + 0.5) * cell);
      const cy = px(heat.r - (j + 0.5) * cell);
      const a = Math.pow(n / max, 0.6) * 0.6;
      const g = ctx2.createRadialGradient(cx, cy, 0, cx, cy, rad);
      g.addColorStop(0, `rgba(0, 0, 0, ${a.toFixed(3)})`);
      g.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx2.fillStyle = g;
      ctx2.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
    }
    const lut = palette(accentRgb2 || "47, 123, 255");
    const img = ctx2.getImageData(0, 0, W, W);
    const d = img.data;
    for (let p = 0; p < d.length; p += 4) {
      const a = d[p + 3];
      if (!a) continue;
      const o = a * 4;
      d[p] = lut[o];
      d[p + 1] = lut[o + 1];
      d[p + 2] = lut[o + 2];
      d[p + 3] = Math.min(255, a * 2.2);
    }
    ctx2.putImageData(img, 0, 0);
  }

  // js/club-scenes.js
  var ctx = { cfg: {}, data: null, roster: /* @__PURE__ */ new Map() };
  var esc2 = (s) => String(s == null ? "" : s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
  var hue = (n) => String(n || "").split("").reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  var initials = (n) => String(n || "").split(/\s+/).filter(Boolean).map((w) => w[0]).join("").slice(0, 2).toUpperCase() || "?";
  var I = {
    trophy: '<path d="M8 21h8M12 17v4M7 4h10v5a5 5 0 0 1-10 0V4zM7 6H4a3 3 0 0 0 3 4M17 6h3a3 3 0 0 1-3 4"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    target: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.2"/>',
    gauge: '<path d="M4 15a8 8 0 1 1 16 0"/><path d="M12 15l4-5"/><circle cx="12" cy="15" r="1.4"/>',
    flame: '<path d="M12 2c1 4 6 6 6 12a6 6 0 0 1-12 0c0-3 2-5 3-6 0 2 1 3 2 3 0-4-1-6 1-9z"/>',
    up: '<path d="M4 17l6-6 4 4 7-7M15 8h6v6"/>',
    dart: '<path d="M3 21l9-9M14 4l6 6-4 1-3-3 1-4zM12 12l-2-2"/>',
    star: '<path d="M12 3l2.6 5.6 6.1.7-4.5 4.2 1.2 6L12 16.6 6.6 19.5l1.2-6L3.3 9.3l6.1-.7z"/>',
    hash: '<path d="M5 9h14M5 15h14M10 4L8 20M16 4l-2 16"/>',
    layers: '<path d="M12 3l9 5-9 5-9-5 9-5z"/><path d="M3 13l9 5 9-5"/>',
    check: '<path d="M4 12l5 5L20 6"/>',
    users: '<circle cx="9" cy="8" r="4"/><path d="M2 21v-1a6 6 0 0 1 6-6h2a6 6 0 0 1 6 6v1"/><path d="M16 3.5a4 4 0 0 1 0 7.5M22 21v-1a6 6 0 0 0-4-5.6"/>',
    moon: '<path d="M20 15A8 8 0 1 1 9 4a7 7 0 0 0 11 11z"/>'
  };
  var icon = (name, cls = "") => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || I.star}</svg>`;
  function av(p, cls = "") {
    const r = ctx.roster.get(p.member);
    const img = ctx.cfg.photos !== false && r && r.image ? `/api/studio/images/${encodeURIComponent(r.image)}` : "";
    return img ? `<span class="av pic ${cls}"><img src="${esc2(img)}" alt="" decoding="async"></span>` : `<span class="av ${cls}" style="--h:${hue(p.name)}">${esc2(initials(p.name))}</span>`;
  }
  var nick = (p) => (ctx.roster.get(p.member) || {}).nickname || "";
  var num = (v, places = 0, cls = "") => `<b class="cnt ${cls}" data-count="${Number(v) || 0}" data-places="${places}">${fmt(v, places)}</b>`;
  var STAT = {
    average: { label: "Average", head: "Best average", places: 1 },
    first9: { label: "First 9 average", head: "Best first 9", places: 1 },
    checkout_pct: { label: "Checkout rate", head: "Best checkout rate", places: 1, unit: "%" },
    win_pct: { label: "Win rate", head: "Best win rate", places: 0, unit: "%" },
    t180: { label: "180s", head: "Most 180s" },
    t140: { label: "140+ visits", head: "Most 140+" },
    t100: { label: "100+ visits", head: "Most 100+" },
    best_checkout: { label: "Highest checkout", head: "Highest checkout" },
    best_leg: { label: "Best leg", head: "Best leg", unit: "darts" },
    rating: { label: "Club rating", head: "Club rating" },
    treble_pct: { label: "Treble rate", head: "Best treble rate", places: 1, unit: "%" },
    double_pct: { label: "Double rate", head: "Best double rate", places: 1, unit: "%" },
    games: { label: "Games played", head: "Most games" },
    wins: { label: "Wins" },
    bnb: { label: "Bed & breakfast" },
    busts: { label: "Busts" },
    bullseye: { label: "Bullseyes" },
    offboard: { label: "Off the board" },
    shanghai: { label: "Shanghais" }
  };
  var unit = (stat) => {
    const u = (STAT[stat] || {}).unit;
    return !u ? "" : u === "%" ? '<small class="u">%</small>' : `<small class="u">${esc2(t(u))}</small>`;
  };
  var value = (stat, v, cls = "") => `${num(v, (STAT[stat] || {}).places || 0, cls)}${unit(stat)}`;
  var brand = () => ctx.cfg.title || t("Club Stats");
  var head = (kicker, title, sub = "") => `<div class="sh">${kicker ? `<div class="sh-k" data-in><i></i>${esc2(kicker)}</div>` : ""}<h1 class="sh-h" data-in>${esc2(title)}</h1>${sub ? `<div class="sh-s" data-in>${esc2(sub)}</div>` : ""}</div>`;
  function formChart(form) {
    if (!form || form.length < 2) return "";
    const W = 1e3;
    const H = 260;
    const vals = form.map((f2) => f2.average);
    const lo = Math.min(...vals) - 4;
    const hi = Math.max(...vals) + 4;
    const pts = form.map((f2, i) => [40 + i * (W - 80) / (form.length - 1), H - 30 - (f2.average - lo) / (hi - lo || 1) * (H - 60)]);
    const line = pts.map((p) => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(" ");
    return `<svg class="fc" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polygon class="fc-a" points="40,${H} ${line} ${W - 40},${H}"/><polyline class="fc-l" data-draw points="${line}"/>${pts.map((p, i) => `<circle class="fc-d${form[i].won ? " w" : ""}" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="11"/>`).join("")}</svg>`;
  }
  var rays = () => `<svg class="rays" viewBox="-100 -100 200 200" aria-hidden="true">${Array.from({ length: 18 }, (_, i) => {
    const a = i * 20 * Math.PI / 180;
    const b = (i * 20 + 9) * Math.PI / 180;
    return `<polygon points="0,0 ${(140 * Math.sin(a)).toFixed(1)},${(-140 * Math.cos(a)).toFixed(1)} ${(140 * Math.sin(b)).toFixed(1)},${(-140 * Math.cos(b)).toFixed(1)}"/>`;
  }).join("")}</svg>`;
  function leaders(stat) {
    const D = ctx.data;
    const rows = ((D.leaders || {})[stat] || []).slice(0, ctx.cfg.leaders_rows || 8);
    if (!rows.length) return "";
    const m = STAT[stat] || { head: stat };
    const lower = stat === "best_leg";
    const pod = (i) => {
      const r = rows[i];
      if (!r) return '<div class="pd pd-e"></div>';
      return `<div class="pd p${i + 1}" data-k="pd-${esc2(r.member)}"><div class="pd-pic" data-in>${av(r)}</div><div class="pd-n" data-in>${esc2(r.name)}</div><div class="pd-b" data-rise><span class="pd-m">${i + 1}</span><div class="pd-v">${value(stat, r.value)}</div><small class="pd-g">${fmt(r.games)} ${esc2(t("games"))}</small></div></div>`;
    };
    const rest = rows.slice(3);
    const best = rows[0].value || 1;
    const width = (v) => Math.max(0.06, Math.min(1, lower ? best / (v || best) : v / best)).toFixed(3);
    const list = rest.map((r, i) => `<div class="lr" data-in data-k="lr-${esc2(r.member)}"><span class="lr-k">${i + 4}</span>${av(r)}<span class="lr-n">${esc2(r.name)}</span><span class="lr-bar"><i data-grow style="transform:scaleX(${width(r.value)})"></i></span><span class="lr-v">${value(stat, r.value)}</span></div>`).join("");
    return `<div class="s-lead${rest.length ? "" : " solo"}">${head(`${t("Leaderboard")} \xB7 ${periodName(ctx.cfg.leaders_period, D.from.leaders)}`, t(m.head || m.label))}
    <div class="pdm">${pod(1)}${pod(0)}${pod(2)}</div>${rest.length ? `<div class="lrs">${list}</div>` : ""}</div>`;
  }
  function potm() {
    const p = ctx.data.potm;
    if (!p) return "";
    const label = p.stat === "rating_gain" ? t("Rating gain") : t((STAT[p.stat] || {}).label || p.stat);
    const big = p.stat === "rating_gain" ? `<b class="cnt" data-count="${p.value}" data-places="0" data-plus>+${fmt(p.value)}</b>` : value(p.stat, p.value);
    const chips = [["games", p.games, 0, "Games"], ["wins", p.wins, 0, "Wins"], ["average", p.average, 1, "Average"], ["t180", p.t180, 0, "180s"]].filter((c) => c[0] !== p.stat).slice(0, 3).map(([, v, places, l]) => `<div class="pm-c" data-in>${num(v || 0, places)}<small>${esc2(t(l))}</small></div>`).join("");
    const n = nick(p);
    return `<div class="s-potm"><div class="pm-glow" aria-hidden="true"></div>${rays()}<div class="pm-pic" data-in>${av(p, "xl")}</div>
    <div class="pm-t"><div class="sh-k" data-in><i></i>${esc2(t("Player of the month"))} \xB7 ${esc2(monthName(p.from))}</div>
      <h1 class="pm-n" data-in>${esc2(p.name)}</h1>${n ? `<div class="pm-nick" data-in>\u201C${esc2(n)}\u201D</div>` : ""}
      <div class="pm-big" data-in>${big}<small>${esc2(label)}</small></div>
      <div class="pm-cs">${chips}</div>
      ${p.form && p.form.length > 1 ? `<div class="pm-form" data-in>${formChart(p.form)}</div>` : ""}</div></div>`;
  }
  function spotlight(p) {
    const cfg2 = ctx.cfg;
    const tiles = (cfg2.spotlight_tiles || []).map((stat) => {
      const v = stat === "rating" ? p.rating : (p.stats || {})[stat];
      if (v == null) return "";
      return `<div class="tl" data-in><small>${esc2(t((STAT[stat] || {}).label || stat))}</small><div class="tl-v">${value(stat, v)}</div></div>`;
    }).join("");
    const heat = cfg2.spotlight_heat !== false && p.heat && p.heat.n > 0;
    const form = cfg2.spotlight_form !== false ? formChart(p.form) : "";
    const ch = p.rating_change;
    const n = nick(p);
    return `<div class="s-spot${heat ? "" : " no-heat"}">
    <div class="sp-who"><div class="sp-pic" data-in>${av(p, "xl")}</div><h1 class="sp-n" data-in>${esc2(p.name)}</h1>${n ? `<div class="sp-nick" data-in>\u201C${esc2(n)}\u201D</div>` : ""}
      ${p.rating != null ? `<div class="sp-r" data-in><small>${esc2(t("Rating"))}</small>${num(p.rating)}${ch ? `<span class="sp-ch ${ch > 0 ? "up" : "down"}">${ch > 0 ? "\u25B2" : "\u25BC"} ${fmt(Math.abs(ch))}</span>` : ""}</div>` : ""}</div>
    <div class="sp-mid"><div class="sh-k" data-in><i></i>${esc2(t("Spotlight"))} \xB7 ${esc2(periodName(cfg2.spotlight_period, ctx.data.from.spotlight))}</div>
      <div class="tls">${tiles}</div>
      ${form ? `<div class="sp-form" data-in><small>${esc2(t("Form"))} \xB7 ${esc2(t("Last {} games", p.form.length))}</small>${form}</div>` : ""}</div>
    ${heat ? `<div class="sp-board" data-in>${board({ heat: true })}<small>${esc2(t("Where {} hits", p.name))} \xB7 ${esc2(t("{} darts", fmt(p.heat.n)))}</small></div>` : ""}</div>`;
  }
  var RECORD = {
    checkout: ["Highest checkout", "trophy", 0, ""],
    best_leg: ["Fewest darts \xB7 501", "bolt", 0, "darts"],
    t180: ["Most 180s in a match", "target", 0, ""],
    average: ["Best match average", "gauge", 1, ""],
    first9: ["Best first 9 in a match", "gauge", 1, ""],
    streak: ["Longest win streak", "flame", 0, "wins in a row"]
  };
  function records() {
    const want = ctx.cfg.records_list || [];
    const list = want.map((k) => (ctx.data.records || []).find((r) => r.key === k)).filter(Boolean);
    if (!list.length) return "";
    const cards = list.map((r) => {
      const [label, ic, places, u] = RECORD[r.key];
      return `<div class="rc${r.new ? " is-new" : ""}" data-in data-k="rc-${r.key}">${r.new ? `<span class="rc-new">${esc2(t("NEW"))}</span>` : ""}<div class="rc-ic">${icon(ic)}</div><div class="rc-l">${esc2(t(label))}</div>
      <div class="rc-v">${num(r.value, places)}${u ? `<small class="u">${esc2(t(u))}</small>` : ""}</div><div class="rc-who">${av(r)}<b>${esc2(r.name)}</b></div><div class="rc-d">${esc2(day(r.at))}</div></div>`;
    }).join("");
    return `<div class="s-rec">${head(periodName(ctx.cfg.records_period === "season" ? "season" : "all", ctx.data.now), t("Club records"))}<div class="rcs n${list.length}">${cards}</div></div>`;
  }
  function rivalry() {
    const R2 = ctx.data.rivalry;
    if (!R2) return "";
    const { a, b } = R2;
    const total = a.wins + b.wins || 1;
    const last = (R2.last || []).map((i) => {
      const p = i === 0 ? a : b;
      return `<span class="rv-l ${i === 0 ? "a" : "b"}" data-in>${esc2(initials(p.name))}</span>`;
    }).join("");
    const side = (p, cls) => `<div class="rv-p ${cls}"><div class="rv-pic" data-in>${av(p, "xl")}</div><div class="rv-n" data-in>${esc2(p.name)}</div></div>`;
    return `<div class="s-riv">${head(`${t("Rivalry")} \xB7 ${periodName(ctx.cfg.rivalry_period, 0)}`, t("{} games played", fmt(R2.games)))}
    ${side(a, "a")}<div class="rv-mid"><small data-in>${esc2(t("Wins"))}</small><div class="rv-s" data-in>${num(a.wins)}<i>:</i>${num(b.wins)}</div>
      <div class="rv-bar" data-in><i class="a" data-grow style="transform:scaleX(${(a.wins / total).toFixed(3)})"></i><i class="b" data-grow-r style="transform:scaleX(${(b.wins / total).toFixed(3)})"></i></div>
      <div class="rv-legs" data-in>${esc2(t("Legs"))} <b>${fmt(a.legs)}</b> \u2013 <b>${fmt(b.legs)}</b></div>
      ${last ? `<small data-in>${esc2(t("Last {}", (R2.last || []).length))}</small><div class="rv-ls">${last}</div>` : ""}</div>${side(b, "b")}</div>`;
  }
  function fire() {
    const F = ctx.data.fire || {};
    const cards = (ctx.cfg.fire_items || []).map((k) => {
      const p = F[k];
      if (!p) return "";
      if (k === "rating") return `<div class="fc-c" data-in><div class="fc-k">${icon("up")}${esc2(t("Rating climber"))}</div>${av(p, "lg")}<div class="fc-n">${esc2(p.name)}</div><div class="fc-v"><b class="cnt" data-count="${p.value}" data-places="0" data-plus>+${fmt(p.value)}</b></div><div class="fc-s">${fmt(p.before)} \u2192 ${fmt(p.after)}</div></div>`;
      if (k === "streak") return `<div class="fc-c" data-in><div class="fc-k">${icon("flame")}${esc2(t("Win streak"))}</div>${av(p, "lg")}<div class="fc-n">${esc2(p.name)}</div><div class="fc-v">${num(p.value)}</div><div class="fc-dots">${Array.from({ length: Math.min(p.value, 12) }, (_, i) => `<i style="animation-delay:${(0.6 + i * 0.12).toFixed(2)}s"></i>`).join("")}</div><div class="fc-s">${esc2(t("wins in a row"))}</div></div>`;
      return `<div class="fc-c" data-in><div class="fc-k">${icon("gauge")}${esc2(t("Average up"))}</div>${av(p, "lg")}<div class="fc-n">${esc2(p.name)}</div><div class="fc-v"><b class="cnt" data-count="${p.value}" data-places="1" data-plus>+${fmt(p.value, 1)}</b></div><div class="fc-s">${fmt(p.before, 1)} \u2192 ${fmt(p.after, 1)}</div></div>`;
    }).filter(Boolean);
    if (!cards.length) return "";
    return `<div class="s-fire">${head(periodName(ctx.cfg.fire_period, ctx.data.from.fire), t("On fire"))}<div class="fcs n${cards.length}">${cards.join("")}</div></div>`;
  }
  var COUNTER = { darts: ["Darts thrown", "dart"], games: ["Games played", "layers"], t180: ["180s", "target"], tons: ["Ton+ visits", "hash"], checkouts: ["Checkouts", "check"], legs: ["Legs played", "star"] };
  function counters() {
    const C = ctx.data.counters;
    if (!C || !C.period.games) return "";
    const items = (ctx.cfg.counters_items || []).filter((k) => COUNTER[k]);
    if (!items.length) return "";
    const showToday = ctx.cfg.counters_period !== "today";
    const tiles = items.map((k) => `<div class="ct" data-in>${icon(COUNTER[k][1], "ct-ic")}${num(C.period[k])}<div class="ct-l">${esc2(t(COUNTER[k][0]))}</div>${showToday && C.today[k] ? `<div class="ct-t">${esc2(t("+{} today", fmt(C.today[k])))}</div>` : ""}</div>`).join("");
    return `<div class="s-cnt">${head(periodName(ctx.cfg.counters_period, ctx.data.from.counters), t("The club in numbers"))}<div class="cts n${items.length}">${tiles}</div></div>`;
  }
  function heatmap() {
    const H = ctx.data.heat;
    if (!H || !H.n) return "";
    const top = H.top || [];
    const most = top.length ? top[0].n : 1;
    const rows = top.map((f2, i) => `<div class="hm-r" data-in><b>${esc2(f2.field)}</b><span class="hm-bar"><i data-grow style="transform:scaleX(${(f2.n / most).toFixed(3)})"></i></span><span>${fmt(f2.n)}\xD7</span></div>`).join("");
    return `<div class="s-heat"><div class="hm-board" data-in>${board({ heat: true })}</div>
    <div class="hm-side">${head(`${t("Where the club hits")} \xB7 ${periodName(ctx.cfg.heat_period, ctx.data.from.heat)}`, t("{} darts", fmt(H.n)))}<small class="hm-k" data-in>${esc2(t("Most hit"))}</small><div class="hm-rs">${rows}</div></div></div>`;
  }
  function results() {
    const list = (ctx.data.results || []).slice(0, ctx.cfg.results_count || 6);
    if (!list.length) return "";
    const card = (g) => {
      const [a, b] = g.players;
      const side = (p, cls) => `<div class="rs-p ${cls}${p.won ? " w" : ""}">${av(p)}<b>${esc2(p.name)}</b></div>`;
      const more = g.players.length > 2 ? ` \xB7 +${g.players.length - 2}` : "";
      return `<div class="rs" data-in data-k="rs-${esc2(g.id)}">${side(a, "a")}<div class="rs-s"><b class="${a.won ? "w" : ""}">${a.score}</b><i>\u2013</i><b class="${b.won ? "w" : ""}">${b.score}</b></div>${side(b, "b")}
      <small>${esc2(g.board)} \xB7 ${esc2(time(g.at))} \xB7 ${esc2(day(g.at))} \xB7 ${esc2(g.base)}${more}</small></div>`;
    };
    return `<div class="s-res">${head(brand(), t("Recent results"))}<div class="rss n${list.length}">${list.map(card).join("")}</div></div>`;
  }
  var MILE = {
    games: (v) => t("{} games", fmt(v)),
    first180: () => t("First 180"),
    t180: (v) => t("{} \xD7 180", fmt(v)),
    darts: (v) => t("{} darts", fmt(v)),
    tonplus: (v) => t("First ton-plus checkout ({})", v)
  };
  function milestones() {
    const want = ctx.cfg.milestones_items || [];
    const list = (ctx.data.milestones || []).filter((m) => want.includes(m.kind)).slice(0, 6);
    if (!list.length) return "";
    const rows = list.map((m) => {
      const right = m.done ? `<div class="ms-done">${icon("check")}<span>${esc2(t("Done"))}</span><small>${esc2(day(m.at))}</small></div>` : `<div class="ms-prog"><span class="ms-bar"><i data-grow style="transform:scaleX(${Math.min(1, m.value / m.target).toFixed(3)})"></i></span><small>${fmt(m.value)} / ${fmt(m.target)}</small></div>`;
      return `<div class="ms${m.done ? " is-done" : ""}" data-in data-k="ms-${esc2(m.member)}-${m.kind}">${av(m)}<div class="ms-t"><b>${esc2(m.name)}</b><span>${esc2(MILE[m.kind](m.target))}</span></div>${right}</div>`;
    }).join("");
    return `<div class="s-ms">${head(brand(), t("Milestones"))}<div class="mss n${list.length}">${rows}</div></div>`;
  }
  var FUN = {
    bnb: ["Bed & breakfast", "A visit of exactly 26 \u2013 the classic 20, 1, 5", "times"],
    shanghai: ["Shanghai", "Single, double and treble of one number in one visit", "times"],
    bed: ["Three in a bed", "All three darts in the same double or treble", "times"],
    offboard: ["Off the board", "Darts that missed the board", "darts"],
    busts: ["Bust king", "Busted visits", "times"],
    madhouse: ["Madhouse", "Legs finished on double 1", "times"],
    double_trouble: ["Double trouble", "Most darts at a double in one leg", "darts"],
    marathon: ["Marathon leg", "Most darts needed to win a leg", "darts"],
    neighbours: ["Wrong neighbour", "Single 1s and 5s \u2013 right next to the 20", "darts"],
    bullseye: ["Bullseye club", "Bullseyes hit", "times"],
    bagnuts: ["Bag of nuts", "A visit of exactly 45", "times"],
    nightowl: ["Night owl", "The latest game of the night", ""]
  };
  function fun(key) {
    const F = (ctx.data.fun || {})[key];
    if (!F || !F.leaders || !F.leaders.length) return "";
    const [title, desc, u] = FUN[key];
    const lead = F.leaders[0];
    const show2 = (r) => key === "nightowl" ? esc2(time(r.at)) : fmt(r.value);
    const big = key === "nightowl" ? `<b class="fn-time">${esc2(time(lead.at))}</b>` : num(lead.value);
    const others = F.leaders.slice(1).map((r, i) => `<div class="fn-o" data-in><span>${i + 2}</span>${av(r)}<b>${esc2(r.name)}</b><em>${show2(r)}</em></div>`).join("");
    const ex = F.example;
    const pic = ex && ex.darts && ex.darts.length ? `<div class="fn-board" data-in>${board({ darts: ex.darts })}<small>${esc2(ex.name)} \xB7 ${esc2(day(ex.at))}</small></div>` : `<div class="fn-art" data-in>${icon(key === "nightowl" ? "moon" : key === "busts" || key === "offboard" ? "bolt" : key === "bullseye" ? "target" : "dart")}</div>`;
    return `<div class="s-fun">${pic}<div class="fn-t">${head(`${t("Fun stats")} \xB7 ${periodName(ctx.cfg.fun_period, ctx.data.from.fun)}`, t(title), t(desc))}
    <div class="fn-lead" data-in>${av(lead, "lg")}<div><b class="fn-n">${esc2(lead.name)}</b><div class="fn-v">${big}${u ? `<small class="u">${esc2(t(u))}</small>` : ""}</div></div></div>
    ${others ? `<div class="fn-os">${others}</div>` : ""}</div></div>`;
  }
  function empty() {
    return `<div class="s-empty"><div class="em-board" data-in>${board()}</div><h1 data-in>${esc2(t("Nothing to show yet"))}</h1><p data-in>${esc2(t("Play the first games \u2013 the numbers show up here"))}</p></div>`;
  }
  function tickerItems() {
    const D = ctx.data;
    const cfg2 = ctx.cfg;
    const on = Object.assign({ records: true, results: true, milestones: true, fun: true, leaders: true }, cfg2.ticker_items || {});
    const own = String(cfg2.ticker_text || "").split("\n").map((s) => s.trim()).filter(Boolean).map((s) => ["", esc2(s)]);
    if (!D) return own;
    const out = [];
    if (on.records) {
      for (const r of (D.records || []).filter((x) => x.new)) {
        const [label, , places] = RECORD[r.key];
        out.push([t("New record"), `${esc2(t(label))} <b>${fmt(r.value, places)}</b> <small>${esc2(r.name)}</small>`]);
      }
    }
    if (on.leaders) {
      const stat = (cfg2.leaders_stats || [])[0];
      const rows = stat ? ((D.leaders || {})[stat] || []).slice(0, 3) : [];
      if (rows.length) out.push([t((STAT[stat] || {}).head || stat), rows.map((r, i) => `${i + 1}. ${esc2(r.name)} <b>${fmt(r.value, (STAT[stat] || {}).places || 0)}</b>`).join("<i>\xB7</i>")]);
    }
    if (on.results) {
      for (const g of (D.results || []).slice(0, 4)) {
        const [a, b] = g.players;
        out.push([t("Result"), `${esc2(a.name)} <b>${a.score}\u2013${b.score}</b> ${esc2(b.name)} <small>${esc2(g.board)}</small>`]);
      }
    }
    if (on.milestones) {
      for (const m of (D.milestones || []).filter((x) => x.done).slice(0, 3)) out.push([t("Milestone"), `${esc2(m.name)} <b>${esc2(MILE[m.kind](m.target))}</b>`]);
    }
    if (on.fun) {
      for (const k of (cfg2.fun_items || []).filter((k2) => ((D.fun || {})[k2] || {}).leaders && D.fun[k2].leaders.length).slice(0, 3)) {
        const r = D.fun[k].leaders[0];
        out.push([t(FUN[k][0]), `${esc2(r.name)} <b>${k === "nightowl" ? esc2(time(r.at)) : fmt(r.value)}</b>`]);
      }
    }
    return out.concat(own);
  }

  // js/club.js
  var DATA_MS = 3e4;
  var SETTINGS_MS = 3e3;
  var ROSTER_MS = 3e4;
  var BACK_MS = 5e3;
  var EASE2 = "cubic-bezier(.2, .8, .2, 1)";
  var $ = (id) => document.getElementById(id);
  startLite("Club Stats");
  var sc = $("sc");
  var query = new URLSearchParams(location.search);
  var preview = query.has("preview");
  var still = query.get("still") || "";
  var fromTournament = query.get("from") === "tournament";
  var follow = query.get("follow") || "";
  var FOLLOW_MS = 1e3;
  var BOARD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  var THEMES = ["autodarts", "arena", "mono", "gazette", "blueprint", "pop", "worldcup"];
  var NAMES = {
    leaders: "Leaderboard",
    potm: "Player of the month",
    spotlight: "Spotlight",
    records: "Club records",
    rivalry: "Rivalry",
    fire: "On fire",
    counters: "The club in numbers",
    heatmap: "Where the club hits",
    results: "Recent results",
    milestones: "Milestones",
    fun: "Fun stats"
  };
  var DEFAULTS = {
    theme: "arena",
    accent: "",
    lang: "auto",
    title: "",
    subtitle: "",
    logo: "",
    event_logo: "",
    clock: true,
    photos: true,
    scenes: [],
    leaders_stats: ["average", "t180", "checkout_pct", "best_checkout"],
    leaders_period: "month",
    leaders_rows: 8,
    potm_stat: "average",
    potm_period: "month",
    spotlight_players: [],
    spotlight_count: 2,
    spotlight_period: "season",
    spotlight_tiles: ["average", "checkout_pct", "t180", "best_checkout"],
    spotlight_form: true,
    spotlight_heat: true,
    records_list: ["checkout", "best_leg", "t180", "average", "streak"],
    records_period: "all",
    rivalry_mode: "most",
    rivalry_period: "all",
    fire_items: ["rating", "streak", "jump"],
    fire_period: "week",
    counters_items: ["darts", "t180", "games"],
    counters_period: "month",
    heat_period: "month",
    results_count: 6,
    milestones_items: ["games", "first180", "t180", "darts", "tonplus"],
    fun_items: [],
    fun_count: 3,
    fun_period: "month",
    inactive_weeks: 4,
    min_games: 3,
    ticker: true,
    ticker_speed: "normal",
    ticker_items: {},
    ticker_text: "",
    text: "normal",
    calm: false,
    safe: 0
  };
  var cfg = ctx.cfg;
  var saved = {};
  var draft = null;
  var studioDraft = null;
  var savedHold = "";
  var holdId = -1;
  var peekHold = null;
  var lang2 = "";
  var ticker = null;
  var calm2 = () => document.documentElement.classList.contains("calm");
  var fitted = "";
  function fit() {
    const k = 1 - 2 * (cfg.safe || 0) / 100;
    const [w, h] = cfg.text === "large" ? [166.4, 93.6] : [192, 108];
    const root = document.documentElement;
    root.style.setProperty("--sw", w);
    root.style.setProperty("--sh", h);
    root.style.fontSize = `${Math.min(innerWidth * k / w, innerHeight * k / h)}px`;
    const key = `${root.style.fontSize}|${w}`;
    if (key !== fitted) {
      fitted = key;
      if (ticker) ticker.relayout();
    }
  }
  var accentRgb = () => getComputedStyle(document.documentElement).getPropertyValue("--accent-rgb").trim();
  function resolveCfg() {
    const before = JSON.stringify(cfg);
    const oldTheme = cfg.theme;
    const src = Object.assign({}, DEFAULTS, saved, draft || {}, studioDraft || {});
    if (THEMES.indexOf(src.theme) < 0) src.theme = "arena";
    if (THEMES.indexOf(query.get("theme")) >= 0) src.theme = query.get("theme");
    Object.keys(cfg).forEach((k) => delete cfg[k]);
    Object.assign(cfg, src);
    const root = document.documentElement;
    root.dataset.theme = cfg.theme;
    root.classList.toggle("calm", !!cfg.calm || LITE);
    root.classList.toggle("no-pics", cfg.photos === false);
    const hex = /^#?([0-9a-f]{6})$/i.exec(cfg.accent || "");
    if (hex) root.style.setProperty("--accent-rgb", [0, 2, 4].map((i) => parseInt(hex[1].slice(i, i + 2), 16)).join(", "));
    else root.style.removeProperty("--accent-rgb");
    const l = setLang(cfg.lang);
    const langChanged = l !== lang2;
    lang2 = l;
    $("offline").textContent = t("Reconnecting\u2026");
    fit();
    if (before === JSON.stringify(cfg) && !langChanged) return;
    header();
    if (still) return;
    if (dataQuery() !== lastQuery) loadDataSoon();
    else if (ctx.data) refresh(true);
    if ((langChanged || oldTheme !== cfg.theme) && ticker) ticker.relayout();
  }
  async function loadSettings() {
    try {
      const r = await fetch("/api/club-screen", { cache: "no-store" });
      if (r.ok) {
        const body = await r.json();
        const all = body.data || body;
        const hold = all.hold || {};
        delete all.hold;
        saved = all;
        resolveCfg();
        if (hold.id !== holdId) {
          const first = holdId < 0;
          holdId = hold.id;
          if (savedHold !== (hold.scene || "")) {
            savedHold = hold.scene || "";
            if (!first) restartRound();
          }
        }
      }
    } catch (err) {
    }
    setTimeout(loadSettings, SETTINGS_MS);
  }
  async function loadRoster() {
    try {
      const r = await fetch("/api/studio", { cache: "no-store" });
      if (r.ok) {
        const body = await r.json();
        const st = body.data || body;
        ctx.roster = new Map((st.players || []).map((p) => [p.id, p]));
      }
    } catch (err) {
    }
    setTimeout(loadRoster, ROSTER_MS);
  }
  var lastQuery = "";
  var dataTimer = null;
  function dataQuery() {
    const p = {
      inactive: (cfg.inactive_weeks || 0) * 7,
      min: cfg.min_games,
      lp: cfg.leaders_period,
      pp: cfg.potm_period,
      ps: cfg.potm_stat,
      sp: cfg.spotlight_period,
      rp: cfg.records_period,
      vp: cfg.rivalry_period,
      vm: cfg.rivalry_mode,
      fp: cfg.fire_period,
      cp: cfg.counters_period,
      hp: cfg.heat_period,
      np: cfg.fun_period,
      rn: cfg.results_count
    };
    return Object.keys(p).map((k) => `${k}=${encodeURIComponent(p[k] == null ? "" : p[k])}`).join("&");
  }
  function loadDataSoon() {
    clearTimeout(dataTimer);
    dataTimer = setTimeout(loadData, 300);
  }
  async function loadData() {
    clearTimeout(dataTimer);
    const q = dataQuery();
    try {
      const r = await fetch(`/api/club/showcase?${q}`, { cache: "no-store" });
      if (!r.ok) throw new Error(r.status);
      const body = await r.json();
      const d = body.data || body;
      if (d.status && d.status !== "ok") throw new Error(d.error || d.status);
      const first = !ctx.data;
      ctx.data = d;
      lastQuery = q;
      $("offline").hidden = true;
      if (first) {
        tellState();
        next();
      } else refresh(q !== lastShownQuery);
      lastShownQuery = q;
    } catch (err) {
      $("offline").hidden = false;
    }
    dataTimer = setTimeout(loadData, DATA_MS);
  }
  var lastShownQuery = "";
  var round = [];
  var pos = -1;
  var cur = null;
  var timer = null;
  var spotPos = 0;
  var funPos = 0;
  function sceneSlides(id, secs) {
    const D = ctx.data;
    if (!D) return [];
    if (id === "leaders") {
      return (cfg.leaders_stats || []).filter((st) => ((D.leaders || {})[st] || []).length).map((st) => ({ id, key: `leaders:${st}`, secs, html: () => leaders(st) }));
    }
    if (id === "spotlight") {
      let list = D.spotlight || [];
      const pick = cfg.spotlight_players || [];
      if (pick.length) list = pick.map((m) => list.find((p) => p.member === m)).filter(Boolean);
      if (!list.length) return [];
      const n = Math.min(cfg.spotlight_count || 1, list.length);
      const out = [];
      for (let i = 0; i < n; i++) {
        const member = list[(spotPos + i) % list.length].member;
        const find = () => (ctx.data.spotlight || []).find((x) => x.member === member);
        out.push({ id, key: `spot:${member}`, secs, html: () => find() ? spotlight(find()) : "", heat: () => (find() || {}).heat });
      }
      spotPos = (spotPos + n) % list.length;
      return out;
    }
    if (id === "fun") {
      const keys = (cfg.fun_items || []).filter((k) => ((D.fun || {})[k] || {}).leaders && D.fun[k].leaders.length);
      if (!keys.length) return [];
      const n = Math.min(cfg.fun_count || 1, keys.length);
      const out = [];
      for (let i = 0; i < n; i++) {
        const k = keys[(funPos + i) % keys.length];
        out.push({ id, key: `fun:${k}`, secs, html: () => fun(k) });
      }
      funPos = (funPos + n) % keys.length;
      return out;
    }
    if (id === "heatmap") return D.heat && D.heat.n ? [{ id, key: "heatmap", secs, html: heatmap, heat: () => ctx.data.heat }] : [];
    const fn = { potm, records, rivalry, fire, counters, results, milestones }[id];
    return fn && fn() ? [{ id, key: id, secs, html: fn }] : [];
  }
  function buildRound() {
    const hold = peekHold != null ? peekHold : savedHold;
    if (hold) {
      const s = (cfg.scenes || []).find((x) => x.id === hold);
      const held = s ? sceneSlides(hold, s.secs) : [];
      if (held.length) return held;
    }
    return (cfg.scenes || []).filter((s) => s.on !== false).flatMap((s) => sceneSlides(s.id, s.secs));
  }
  function next() {
    clearTimeout(timer);
    for (let tries = 0; tries < 60; tries++) {
      pos += 1;
      if (pos >= round.length) {
        round = buildRound();
        pos = 0;
      }
      if (!round.length) break;
      const sl = round[pos];
      const html = sl.html();
      if (!html) continue;
      show(sl, html);
      timer = setTimeout(next, sl.secs * 1e3);
      return;
    }
    show(null, empty());
    timer = setTimeout(next, 1e4);
  }
  function restartRound() {
    round = buildRound();
    pos = -1;
    next();
  }
  function refresh(settingsChanged) {
    tellState();
    if (settingsChanged) {
      const fresh = buildRound();
      const at = cur ? fresh.findIndex((s) => s.key === cur.key) : -1;
      if (at < 0) {
        round = fresh;
        pos = -1;
        next();
        return;
      }
      round = fresh;
      pos = at;
    }
    if (!cur) {
      if (round.length || buildRound().length) restartRound();
    } else {
      const html = cur.html();
      if (!html) next();
      else {
        patch(sc, html);
        settle();
      }
    }
    updateTicker();
    dots();
  }
  var wipe = $("wipe");
  function show(sl, html) {
    const key = sl ? sl.key : "empty";
    cur = sl;
    dots();
    progress(sl);
    tellNow();
    if (sc.dataset.key === key) {
      patch(sc, html);
      settle();
      return;
    }
    const sceneChange = (sc.dataset.scene || "") !== (sl ? sl.id : "empty");
    const fill = () => {
      sc.dataset.key = key;
      sc.dataset.scene = sl ? sl.id : "empty";
      reset(sc);
      patch(sc, html);
      enter();
    };
    if (!sc.dataset.key) return fill();
    if (calm2()) {
      const out2 = sc.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 450, easing: "ease-in", fill: "forwards" });
      out2.onfinish = () => {
        fill();
        out2.cancel();
        sc.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 800, easing: EASE2 });
      };
      return;
    }
    if (sceneChange) {
      wipe.querySelector("b").textContent = sl ? t(NAMES[sl.id]) : "";
      wipe.hidden = false;
      const k = "skewX(-12deg)";
      const w = wipe.animate([
        { transform: `translateX(-135%) ${k}` },
        { transform: `translateX(-12%) ${k}`, offset: 0.42 },
        { transform: `translateX(-8%) ${k}`, offset: 0.6 },
        { transform: `translateX(135%) ${k}` }
      ], { duration: 1300, easing: "cubic-bezier(.65, 0, .35, 1)" });
      w.onfinish = () => {
        wipe.hidden = true;
      };
      setTimeout(fill, 560);
      return;
    }
    const out = sc.animate([{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateX(-4rem)" }], { duration: 320, easing: "ease-in", fill: "forwards" });
    out.onfinish = () => {
      fill();
      out.cancel();
      sc.animate([{ opacity: 0, transform: "translateX(5rem)" }, { opacity: 1, transform: "none" }], { duration: 600, easing: EASE2 });
    };
  }
  function countUp(el, delay) {
    const to = Number(el.dataset.count);
    const places = Number(el.dataset.places) || 0;
    const plus = el.hasAttribute("data-plus");
    if (!isFinite(to)) return;
    const put = (v) => {
      el.textContent = `${plus && v >= 0 ? "+" : ""}${fmt(v, places)}`;
    };
    put(0);
    const t0 = performance.now() + delay;
    const step = (now) => {
      const k = Math.max(0, Math.min(1, (now - t0) / 1200));
      put(to * (1 - Math.pow(1 - k, 3)));
      if (k < 1) el._raf = requestAnimationFrame(step);
    };
    el._raf = requestAnimationFrame(step);
  }
  function enter() {
    settle();
    if (calm2()) return;
    sc.querySelectorAll("[data-count]").forEach((el, i) => countUp(el, 350 + Math.min(i, 12) * 70));
    sc.querySelectorAll("[data-grow], [data-grow-r]").forEach((el, i) => {
      el.animate([{ transform: "scaleX(0)" }, { transform: el.style.transform || "none" }], { duration: 1100, delay: 450 + Math.min(i, 12) * 80, easing: EASE2, fill: "backwards" });
    });
    sc.querySelectorAll("[data-rise]").forEach((el, i) => {
      el.animate([{ transform: "scaleY(0)" }, { transform: "none" }], { duration: 900, delay: 250 + i * 140, easing: EASE2, fill: "backwards" });
    });
    sc.querySelectorAll("[data-draw]").forEach((el) => {
      try {
        const len = el.getTotalLength();
        el.style.strokeDasharray = `${len}`;
        el.animate([{ strokeDashoffset: `${len}` }, { strokeDashoffset: "0" }], { duration: 1800, delay: 600, easing: EASE2, fill: "backwards" });
      } catch (err) {
      }
    });
  }
  var FIT = ".pm-n, .sp-n, .rv-n, .fn-n, .pd-n, .sh-h, .rs-p b, .lr-n, .rc-who b, .fc-n, .ms-t b, .tl small, .rc-l";
  function settle() {
    const c = sc.querySelector(".db-heat");
    if (c && cur && cur.heat) paintHeat(c, cur.heat(), accentRgb());
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 10;
    sc.querySelectorAll(FIT).forEach((el) => {
      el.style.fontSize = "";
      const over = el.scrollWidth / (el.clientWidth || 1);
      if (over > 1.01) el.style.fontSize = `${(Math.max(0.55, 0.98 / over) * parseFloat(getComputedStyle(el).fontSize) / rem).toFixed(2)}rem`;
    });
  }
  function dots() {
    const ids = [];
    round.forEach((s) => {
      if (ids.indexOf(s.id) < 0) ids.push(s.id);
    });
    patch($("dots"), ids.length > 1 ? ids.map((id) => `<i class="${cur && cur.id === id ? "on" : ""}" data-k="d-${id}"></i>`).join("") : "");
  }
  function progress(sl) {
    const bar = $("bar");
    bar.style.animation = "none";
    void bar.offsetWidth;
    bar.style.animation = sl ? `ftbar ${sl.secs}s linear forwards` : "none";
  }
  function header() {
    const logo = cfg.logo === "event" ? cfg.event_logo ? `/api/dashboard/logo/${encodeURIComponent(cfg.event_logo)}` : "" : cfg.logo ? `/api/club-screen/logo/${encodeURIComponent(cfg.logo)}` : "";
    const players = ctx.data ? (ctx.data.players || []).length : 0;
    patch($("hd"), `<div class="hd-logo">${logo ? `<img src="${esc2(logo)}" alt="">` : icon("target")}</div>
    <div class="hd-t"><h2>${esc2(cfg.title || t("Club Stats"))}</h2><div class="hd-s">${esc2(cfg.subtitle || today())}</div></div>
    ${players ? `<div class="hd-p">${icon("users")}<b>${players}</b></div>` : ""}${cfg.clock ? `<div class="hd-c">${esc2(clock())}</div>` : ""}`);
  }
  function updateTicker() {
    const items = cfg.ticker ? tickerItems() : [];
    ticker.update(items, cfg);
    $("stage").classList.toggle("with-tk", items.length > 0);
  }
  var tell = (m) => {
    if (preview && !still && parent !== window) parent.postMessage(m, location.origin);
  };
  function tellNow() {
    const own = cur ? round.filter((s) => s.id === cur.id) : [];
    const i = own.indexOf(cur);
    tell({ type: "club-now", scene: cur ? cur.id : "", from: i / own.length, to: (i + 1) / own.length, secs: cur ? cur.secs : 0, hold: savedHold });
  }
  function tellState() {
    if (!preview || still) return;
    const at = [spotPos, funPos];
    const slides = {};
    cfg.scenes.forEach((s) => {
      slides[s.id] = sceneSlides(s.id, s.secs).length;
    });
    [spotPos, funPos] = at;
    tell({ type: "club-state", cfg: Object.assign({}, cfg), data: ctx.data, roster: ctx.roster, slides });
  }
  function startStill() {
    document.documentElement.classList.add("still");
    addEventListener("message", (e) => {
      const m = e.data || {};
      if (e.origin !== location.origin || m.type !== "club-state") return;
      saved = Object.assign({}, m.cfg, { clock: false });
      ctx.data = m.data;
      ctx.roster = m.roster;
      resolveCfg();
      header();
      spotPos = funPos = 0;
      cur = sceneSlides(still, 1)[0] || null;
      patch(sc, cur ? cur.html() : empty());
      settle();
    });
  }
  async function checkTournament() {
    try {
      const r = await fetch("/api/tournament/local", { cache: "no-store" });
      const body = await r.json();
      const T = (body.data || body).tournament;
      if (T && !T.casual && T.status !== "finished") {
        const back = query.get("back") || "";
        location.replace(`/tournament/live${/^\?[\w=&%.:-]*$/.test(back) ? back : ""}`);
        return;
      }
    } catch (err) {
    }
    setTimeout(checkTournament, BACK_MS);
  }
  async function checkBoard() {
    try {
      const r = await fetch("/api/autodarts/status", { cache: "no-store" });
      const body = await r.json();
      const st = body.data || body;
      const mid = st.match && st.match.in_game ? String(st.match.active_match_id || "") : "";
      const board2 = [follow, st.match && st.match.board_id, st.connection && st.connection.board_id].map((b) => String(b || "")).find((b) => BOARD_ID.test(b)) || "";
      if (mid && mid !== query.get("left") && BOARD_ID.test(board2)) {
        const back = new URL(location.href);
        back.searchParams.delete("left");
        const to = new URL(`https://play.autodarts.com/boards/${board2}/follow`);
        to.searchParams.set("agtv", "1");
        to.searchParams.set("agmid", mid);
        to.searchParams.set("agback", back.href);
        location.replace(to.href);
        return;
      }
    } catch (err) {
    }
    setTimeout(checkBoard, FOLLOW_MS);
  }
  ticker = makeTicker($("tk"));
  addEventListener("resize", fit);
  resolveCfg();
  if (preview) $("hint").hidden = true;
  document.addEventListener("dblclick", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else if (document.documentElement.requestFullscreen) document.documentElement.requestFullscreen().catch(() => {
    });
  });
  setTimeout(() => $("hint").classList.add("gone"), 4e3);
  if (!still) setInterval(header, 1e4);
  if (document.fonts && document.fonts.ready) document.fonts.ready.then(() => ticker.relayout());
  if (preview && !still && "BroadcastChannel" in window) {
    const ch = new BroadcastChannel("autoglow-clubstats-draft");
    ch.onmessage = (e) => {
      const m = e.data || {};
      if (m.type === "draft") draft = m.settings;
      else if (m.type === "clear") draft = null;
      else if (m.type === "hold") {
        savedHold = m.scene || "";
        restartRound();
        return;
      } else if (m.type === "peek") {
        peekHold = m.scene == null ? null : m.scene;
        restartRound();
        return;
      } else return;
      resolveCfg();
    };
    document.addEventListener("click", () => {
      if (cur) ch.postMessage({ type: "edit", scene: cur.id });
    });
    new BroadcastChannel("autoglow-studio-draft").onmessage = (e) => {
      const m = e.data || {};
      if (m.type === "draft") studioDraft = m.settings.look_sync === false ? null : { theme: m.settings.theme, accent: m.settings.accent };
      else if (m.type === "clear") studioDraft = null;
      else return;
      resolveCfg();
    };
  }
  if (still) startStill();
  else Promise.all([loadSettings(), loadRoster()]).then(() => {
    header();
    loadData();
  });
  if (fromTournament && !preview) checkTournament();
  if (follow && !preview) checkBoard();
})();
