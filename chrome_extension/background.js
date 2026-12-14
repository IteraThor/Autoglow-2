// AutoGlow Bridge - background service worker.
// Keeps a WebSocket open to the local AutoGlow server and relays game data from one
// play.autodarts.com tab, so two tabs never double-fire events: the tab that last opened a
// lobby or match, else the oldest open one.

// 127.0.0.1, not "localhost": localhost can resolve to IPv6 ::1 first.
// AutoGlow only accepts the extension from Chrome on the same computer, on its default port
const SERVER_URL = 'http://127.0.0.1:8080';
const BRIDGE_URL = 'ws://127.0.0.1:8080/ws/autodarts-bridge';
const PING_MS = 20000;
const RECONNECT_MIN_MS = 1000;
const RECONNECT_MAX_MS = 30000;
const QUEUE_LIMIT = 50;
const QUEUE_MAX_AGE_MS = 5000; // Older game data would light the board for something already over
const SNAPSHOT_MAX_AGE_MS = 30 * 60 * 1000;

let socket = null;
let socketOpen = false;
let lastError = '';
let reconnectDelay = RECONNECT_MIN_MS;
let reconnectTimer = null;
let pingTimer = null;
let queue = [];
// Newest match state of the primary tab. Resent (as a replay, so it lights nothing) whenever AutoGlow
// connects, so the Studio scoreboard is complete right away instead of after the next dart.
let matchSnapshot = null; // { at, payload }
// Same for the lobby the tab has open, so the Studio shows the picked players after a reconnect
let lobbySnapshot = null; // { at, payload }

const tabs = new Map(); // tabId -> { port, url }
let primaryTabId = null;

// -----------------------------------------------------------------------------
// AutoGlow connection
// -----------------------------------------------------------------------------
function connect() {
  if (socket) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;

  const ws = new WebSocket(BRIDGE_URL);
  socket = ws;

  ws.onopen = () => {
    socketOpen = true;
    lastError = '';
    reconnectDelay = RECONNECT_MIN_MS;
    sendNow({ type: 'hello', version: chrome.runtime.getManifest().version });
    sendNow(primaryTabState());
    const now = Date.now();
    for (const snap of [lobbySnapshot, matchSnapshot]) {
      if (snap && now - snap.at <= SNAPSHOT_MAX_AGE_MS) sendNow({ ...snap.payload, replay: true });
    }
    for (const item of queue) {
      if (now - item.at <= QUEUE_MAX_AGE_MS) sendNow(item.payload);
    }
    queue = [];
    pingTimer = setInterval(() => sendNow({ type: 'ping' }), PING_MS);
    updateBadge();
  };

  ws.onclose = (ev) => {
    if (socket !== ws) return;
    if (!socketOpen) {
      lastError = ev.code === 1006
        ? 'AutoGlow not reachable (is it running?)'
        : `Connection closed (${ev.code})`;
    }
    socket = null;
    socketOpen = false;
    clearInterval(pingTimer);
    pingTimer = null;
    updateBadge();
    scheduleReconnect();
  };

  ws.onerror = () => {
    // onclose follows and handles reconnecting
  };
}

function scheduleReconnect() {
  if (reconnectTimer) return;
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connect();
  }, reconnectDelay);
  reconnectDelay = Math.min(RECONNECT_MAX_MS, reconnectDelay * 2);
}

function reconnectNow() {
  if (socket) {
    const old = socket;
    socket = null;
    socketOpen = false;
    clearInterval(pingTimer);
    old.close();
  }
  reconnectDelay = RECONNECT_MIN_MS;
  connect();
}

function sendNow(payload) {
  if (socket && socketOpen) socket.send(JSON.stringify(payload));
}

function relay(payload) {
  if (socket && socketOpen) {
    sendNow(payload);
    return;
  }
  queue.push({ at: Date.now(), payload });
  if (queue.length > QUEUE_LIMIT) queue.shift();
  connect();
}

function rememberSnapshot(msg) {
  const m = msg.type === 'ws' ? msg.message : null;
  if (m && m.channel === 'autodarts.matches' && typeof m.topic === 'string' && m.topic.endsWith('.state')) {
    matchSnapshot = { at: Date.now(), payload: msg };
  } else if (m && m.channel === 'autodarts.lobbies' && typeof m.topic === 'string' && m.topic.endsWith('.state')) {
    lobbySnapshot = { at: Date.now(), payload: msg };
  } else if (msg.type === 'http' && /\/gs\/v\d+\/lobbies\/[^/?#]+\/?(\?|$)/.test(msg.url || '') && msg.body && msg.body.id) {
    lobbySnapshot = { at: Date.now(), payload: msg };
  } else if (msg.type === 'http' && /\/gs\/v\d+\/matches\/[^/?#]+\/?(\?|$)/.test(msg.url || '') && msg.body && msg.body.id) {
    // The match the Autodarts app loaded, e.g. after a page reload in the middle of a game
    matchSnapshot = {
      at: Date.now(),
      payload: { type: 'ws', message: { channel: 'autodarts.matches', topic: `${msg.body.id}.state`, data: msg.body } }
    };
  }
}

// -----------------------------------------------------------------------------
// Autodarts tabs
// -----------------------------------------------------------------------------
function primaryTabState() {
  const tab = primaryTabId !== null ? tabs.get(primaryTabId) : null;
  return tab ? { type: 'tab', attached: true, url: tab.url } : { type: 'tab', attached: false };
}

function isGamePage(url) {
  return /^https:\/\/[^/]+\/(matches|lobby|lobbies)\/[^/?#]+/.test(url || '');
}

function setPrimary(tabId) {
  primaryTabId = tabId;
  matchSnapshot = null;
  lobbySnapshot = null;
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'autodarts-tab' || !port.sender || !port.sender.tab) return;
  const tabId = port.sender.tab.id;
  tabs.set(tabId, { port, url: port.sender.url || '' });
  // A tab opened straight on a lobby or match (a link, a reload) is the one being played in
  if (primaryTabId === null || isGamePage(port.sender.url)) setPrimary(tabId);

  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'tab') {
      const tab = tabs.get(tabId);
      if (tab) {
        const moved = !!msg.url && msg.url !== tab.url;
        tab.url = msg.url || tab.url;
        if (msg.lang) tab.lang = msg.lang; // the popup speaks the tab's language
        // A tab that opens a lobby or match is the one being played in (e.g. an online match joined
        // in a second tab). Only on navigation: a parked tab's keepalive must not take it back.
        if (moved && tabId !== primaryTabId && isGamePage(tab.url)) setPrimary(tabId);
      }
    }
    if (tabId !== primaryTabId) return;
    rememberSnapshot(msg);
    relay(msg);
    updateBadge();
  });

  port.onDisconnect.addListener(() => {
    const tab = tabs.get(tabId);
    if (tab && tab.port === port) tabs.delete(tabId);
    if (primaryTabId === tabId && !tabs.has(tabId)) {
      const ids = [...tabs.keys()];
      setPrimary(ids.find((id) => isGamePage(tabs.get(id).url)) ?? ids[0] ?? null);
      relay(primaryTabState());
    }
    updateBadge();
  });

  connect();
  updateBadge();
});

// -----------------------------------------------------------------------------
// Toolbar badge & popup
// -----------------------------------------------------------------------------
function updateBadge() {
  let text = 'OFF';
  let color = '#dc2626';
  if (socketOpen && primaryTabId !== null) {
    text = 'ON';
    color = '#16a34a';
  } else if (socketOpen) {
    text = '•';
    color = '#d97706';
  }
  chrome.action.setBadgeText({ text });
  chrome.action.setBadgeBackgroundColor({ color });
}

function status() {
  const tab = primaryTabId !== null ? tabs.get(primaryTabId) : null;
  return {
    serverUrl: SERVER_URL,
    connected: socketOpen,
    connecting: !!socket && !socketOpen,
    lastError,
    tabAttached: !!tab,
    tabUrl: tab ? tab.url : '',
    lang: tab ? tab.lang || '' : '',
    tabCount: tabs.size,
    version: chrome.runtime.getManifest().version
  };
}

// -----------------------------------------------------------------------------
// WLED menu in the play.autodarts.com header (content.js). The https page may not call localhost,
// so the requests go through here.
// -----------------------------------------------------------------------------
async function api(path, options) {
  const res = await fetch(SERVER_URL + path, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json();
}

async function wledList() {
  const hub = await api('/api/hub/status');
  return (hub.devices || [])
    .filter(d => d.enabled && d.ip)
    .map(d => ({ name: d.name || d.ip, ip: d.ip, online: d.online, on: d.on }));
}

function wledPower(on, ip) {
  // No ip: every controller, and AutoGlow treats the lights as switched off (standby)
  return api(on ? '/api/power/test_wake' : '/api/power/test_off', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(ip ? { ip } : {})
  });
}

// Local Tournament page (tournament.js): only AutoGlow's /api/tournament/* endpoints
async function tournamentApi(path, body) {
  // overlay-logo?name=…: the match screen's event logo (match.js)
  if (!/^[a-z-]+(\?name=[A-Za-z0-9%._-]*)?$/.test(path || '')) throw new Error('Unknown tournament request');
  const opts = body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) };
  const res = await fetch(`${SERVER_URL}/api/tournament/${path}`, opts);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && data.error.message) || data.message || `HTTP ${res.status}`);
  return data;
}

// Players page (players.js) and the tournament wizard's roster: read-only /api/club/* views
async function clubApi(path) {
  if (!/^[a-z-]+(\?[A-Za-z0-9=&%._-]*)?$/.test(path || '')) throw new Error('Unknown club request');
  const res = await fetch(`${SERVER_URL}/api/club/${path}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && data.error.message) || data.message || `HTTP ${res.status}`);
  return data;
}

// A quick new local player: just a name, through the same route the Players page uses
async function clubCreate(body) {
  const name = String((body && body.name) || '').trim().slice(0, 60);
  if (!name) throw new Error('Type a name first');
  const form = new FormData();
  form.append('name', name);
  const res = await fetch(`${SERVER_URL}/api/studio/players`, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && data.error.message) || data.message || `HTTP ${res.status}`);
  return data;
}

// A member's player card from the Players page: name, the details shown before a game, and a new picture
// (a data: URL) when one was picked. Every field is sent, as the server blanks the ones left out.
const CARD_FIELDS = ['alias', 'country', 'nickname', 'club', 'hometown', 'hand', 'dart_weight', 'favourite_double', 'playing_since', 'stat_average', 'stat_180s', 'stat_best_checkout'];
async function clubEdit(body) {
  const id = String((body && body.id) || '');
  if (!/^[a-f0-9]{6,32}$/.test(id)) throw new Error('Unknown player');
  const form = new FormData();
  form.append('name', String(body.name || '').trim().slice(0, 60));
  for (const k of CARD_FIELDS) form.append(k, String((body.fields && body.fields[k]) || '').slice(0, 200));
  if (typeof body.image === 'string' && body.image.startsWith('data:image/')) form.append('image', await (await fetch(body.image)).blob(), 'picture');
  const res = await fetch(`${SERVER_URL}/api/studio/players/${id}`, { method: 'POST', body: form });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data.error && data.error.message) || data.message || `HTTP ${res.status}`);
  return data;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg && msg.type === 'clubEdit') {
    clubEdit(msg.body)
      .then(data => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true; // Answered asynchronously
  }
  if (msg && msg.type === 'clubCreate') {
    clubCreate(msg.body)
      .then(data => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true; // Answered asynchronously
  }
  if (msg && msg.type === 'club') {
    clubApi(msg.path)
      .then(data => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true; // Answered asynchronously
  }
  if (msg && msg.type === 'tournament') {
    tournamentApi(msg.path, msg.body)
      .then(data => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true; // Answered asynchronously
  }
  if (msg && (msg.type === 'wledList' || msg.type === 'wledPower')) {
    (msg.type === 'wledList' ? wledList() : wledPower(msg.on, msg.ip))
      .then(data => sendResponse({ ok: true, data }))
      .catch((err) => sendResponse({ ok: false, error: String(err && err.message || err) }));
    return true; // Answered asynchronously
  }
  if (msg && msg.type === 'getStatus') {
    connect();
    sendResponse(status());
  } else if (msg && msg.type === 'reconnect') {
    // Sent by the popup's Reconnect button
    reconnectNow();
    sendResponse(status());
  }
});

// -----------------------------------------------------------------------------
// Startup: stay connected in the background whenever Chrome is running
// -----------------------------------------------------------------------------
chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('autoglow-keepalive', { periodInMinutes: 1 });
});
chrome.runtime.onStartup.addListener(() => {
  chrome.alarms.create('autoglow-keepalive', { periodInMinutes: 1 });
});
chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'autoglow-keepalive') connect();
});

updateBadge();
connect();
