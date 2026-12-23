// AutoGlow 2 - Settings page: a section menu on the left, one section shown at a time.
// Everything applies at once, except the access PIN: its fields are a draft until Save PIN writes them,
// and Cancel (or leaving the page and choosing Discard) clears them.

import { api } from '../core/api.js';
import { appStore } from '../core/store.js';
import { router } from '../core/router.js';
import { toast } from '../core/toast.js';
import { confirmLeave } from './lighting-guard.js';

const PIN_FIELDS = ['pinCurrentInput', 'pinNewInput', 'pinConfirmInput'];
const $ = id => document.getElementById(id);

let removePin = false;     // "Remove PIN" armed, applied on Save
let saving = false;

const pinValue = id => $(id)?.value ?? '';

const pinChanged = () => removePin || PIN_FIELDS.some(id => pinValue(id) !== '');

export const isDirty = () => pinChanged();

function renderRemove() {
  const btn = $('btnRemovePin');
  if (!btn) return;
  btn.setAttribute('aria-pressed', String(removePin));
  btn.textContent = removePin ? 'PIN will be removed on save' : 'Remove PIN';
  // New-PIN fields make no sense while removing
  ['pinNewInput', 'pinConfirmInput'].forEach(id => { if ($(id)) $(id).disabled = removePin; });
}

function refresh() {
  renderRemove();
  if ($('btnSettingsSave')) $('btnSettingsSave').disabled = !isDirty() || saving;
  if ($('btnSettingsDiscard')) $('btnSettingsDiscard').disabled = saving;
}

// Clear the PIN fields and fold them away
export function reset() {
  removePin = false;
  PIN_FIELDS.forEach(id => { if ($(id)) $(id).value = ''; });
  if ($('pinDetails')) $('pinDetails').open = false;
  refresh();
}

// Returns an error message, or null when the PIN fields are fine
function pinProblem() {
  if (!pinChanged()) return null;
  const enabled = window.isPinEnabled?.();
  if (enabled && !pinValue('pinCurrentInput').trim()) return 'Enter your current PIN.';
  if (removePin) return null;
  const next = pinValue('pinNewInput').trim();
  if (!next) return 'Enter a new PIN.';
  if (next !== pinValue('pinConfirmInput').trim()) return 'PIN confirmation does not match.';
  return null;
}

// Resolves true when everything that changed was saved
export async function save() {
  if (saving || !isDirty()) return true;
  const problem = pinProblem();
  if (problem) {
    toast.error(problem);
    return false;
  }
  if (removePin && !await window.confirmDialog({
    title: 'Remove the access PIN?',
    body: 'Anyone on your network will be able to control AutoGlow.',
    confirmLabel: 'Remove PIN',
    danger: true
  })) return false;

  saving = true;
  refresh();
  let ok = true;
  try {
    if (pinChanged()) {
      const removed = removePin;
      ok = await window.savePinSettings(removePin);
      if (ok) {
        toast.success(removed ? 'PIN removed' : 'PIN saved');
        saving = false;
        reset();
      }
    }
  } finally {
    saving = false;
    refresh();
  }
  return ok;
}

const LEAVE_BODY = 'You typed a new PIN that is not saved yet. Save it, or discard to keep the PIN as it is.';

// Section menu: one section at a time, the last one opened is remembered per browser
const SECTION_KEY = 'autoglow.settingsSection';

function showSection(sec) {
  const navs = [...document.querySelectorAll('.st-nav-item[data-sec]')];
  if (!navs.some(b => b.dataset.sec === sec)) sec = navs[0]?.dataset.sec;
  navs.forEach(b => b.setAttribute('aria-current', String(b.dataset.sec === sec)));
  document.querySelectorAll('.st-sec[data-sec]').forEach(el => el.classList.toggle('is-on', el.dataset.sec === sec));
  try { localStorage.setItem(SECTION_KEY, sec); } catch { /* private window: this visit only */ }
}

function savedSection() {
  try { return localStorage.getItem(SECTION_KEY) || ''; } catch { return ''; }
}

// Interface size: a per-browser view preference, so it applies at once instead of waiting for Save
const SCALE_KEY = 'autoglow.uiScale';

function currentScale() {
  try { return parseFloat(localStorage.getItem(SCALE_KEY)) || 1; } catch { return 1; }
}

function applyScale(scale) {
  document.documentElement.style.setProperty('--ui-scale', String(scale));
  try { localStorage.setItem(SCALE_KEY, String(scale)); } catch { /* private window: this visit only */ }
  document.querySelectorAll('#uiScaleSwitch [data-scale]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(parseFloat(btn.dataset.scale) === scale));
  });
}

// Flow Matrix chart direction: also per browser; the Flow Matrix reads it each time it draws
const FLOW_VIEW_KEY = 'autoglow_flow_view';

function applyFlowView(view) {
  try { localStorage.setItem(FLOW_VIEW_KEY, view); } catch { /* private window: this visit only */ }
  document.querySelectorAll('#flowViewSwitch [data-view]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.view === view));
  });
}

function currentFlowView() {
  try { return localStorage.getItem(FLOW_VIEW_KEY) === 'horizontal' ? 'horizontal' : 'vertical'; } catch { return 'vertical'; }
}

// Offline controllers in Lighting's segment bar: also per browser; Lighting reads it each time it draws
const OFFLINE_KEY = 'autoglow_show_offline';

function applyOffline(choice) {
  try { localStorage.setItem(OFFLINE_KEY, choice); } catch { /* private window: this visit only */ }
  $('offlineToggle')?.setAttribute('aria-checked', String(choice === 'show'));
}

function currentOffline() {
  try { return localStorage.getItem(OFFLINE_KEY) === 'show' ? 'show' : 'hide'; } catch { return 'hide'; }
}

// Settings › Autodarts lobby: stored in AutoGlow (the AutoGlow Bridge reads it), applies at once
function showHolder(remove) {
  document.querySelectorAll('#lobbyHolderSwitch [data-holder]').forEach(btn => {
    btn.setAttribute('aria-pressed', String((btn.dataset.holder === 'remove') === remove));
  });
}

async function setHolder(remove) {
  showHolder(remove);
  try {
    const saved = await api.post('/api/tournament/lobby-settings', { remove_holder: remove });
    showHolder(!!saved.remove_holder);
    toast.success(remove ? 'New lobbies start without the account holder' : 'New lobbies keep the account holder');
  } catch (e) {
    showHolder(!remove);
    toast.error(e.message || 'Could not save');
  }
}

// Settings › Autodarts: Autodarts' own Tournaments and Stats menu items and its start page's player card,
// shown or hidden by the AutoGlow Bridge
function showMenuItems(s) {
  document.querySelectorAll('[data-menu-item]').forEach(group => {
    const hide = !!s[group.dataset.menuItem];
    group.querySelectorAll('[data-hide]').forEach(btn => btn.setAttribute('aria-pressed', String((btn.dataset.hide === 'true') === hide)));
  });
}

async function setMenuItem(key, hide) {
  const before = { [key]: !hide };
  showMenuItems({ [key]: hide });
  try {
    showMenuItems(await api.post('/api/tournament/lobby-settings', { [key]: hide }));
    toast.success(hide ? 'Hidden in Autodarts' : 'Shown in Autodarts');
  } catch (e) {
    showMenuItems(before);
    toast.error(e.message || 'Could not save');
  }
}

export function initSettings() {
  window.settingsPage = { save, reset, isDirty };

  router.addLeaveGuard((from) => (from.pane === 'tab-settings' && isDirty()
    ? confirmLeave({ body: LEAVE_BODY, save, discard: reset })
    : true));
  window.addEventListener('beforeunload', event => {
    if (isDirty()) event.preventDefault();
  });

  const pane = $('tab-settings');
  pane.addEventListener('input', refresh);
  pane.addEventListener('change', refresh);
  $('btnRemovePin')?.addEventListener('click', () => {
    removePin = !removePin;
    refresh();
  });
  // Language: per browser like the size; switching reloads the page in the other language
  document.querySelectorAll('#langSwitch [data-lang]').forEach(btn => {
    btn.setAttribute('aria-pressed', String(btn.dataset.lang === window.agI18n.lang));
    btn.addEventListener('click', () => { if (btn.dataset.lang !== window.agI18n.lang) window.agI18n.set(btn.dataset.lang); });
  });
  document.querySelectorAll('#uiScaleSwitch [data-scale]').forEach(btn => {
    btn.addEventListener('click', () => applyScale(parseFloat(btn.dataset.scale)));
  });
  applyScale(currentScale());
  document.querySelectorAll('#flowViewSwitch [data-view]').forEach(btn => {
    btn.addEventListener('click', () => applyFlowView(btn.dataset.view));
  });
  applyFlowView(currentFlowView());
  $('offlineToggle').addEventListener('click', () => applyOffline(currentOffline() === 'show' ? 'hide' : 'show'));
  applyOffline(currentOffline());
  document.querySelectorAll('#lobbyHolderSwitch [data-holder]').forEach(btn => {
    btn.addEventListener('click', () => setHolder(btn.dataset.holder === 'remove'));
  });
  document.querySelectorAll('[data-menu-item] [data-hide]').forEach(btn => {
    btn.addEventListener('click', () => setMenuItem(btn.closest('[data-menu-item]').dataset.menuItem, btn.dataset.hide === 'true'));
  });
  api.get('/api/tournament/lobby-settings').then(s => { showHolder(!!s.remove_holder); showMenuItems(s); }).catch(() => {});
  $('btnSettingsSave').addEventListener('click', save);
  $('btnSettingsDiscard').addEventListener('click', reset);

  document.querySelectorAll('.st-nav-item[data-sec]').forEach(btn => {
    btn.addEventListener('click', () => showSection(btn.dataset.sec));
  });
  showSection(savedSection());

  refresh();

  api.get('/api/status')
    .then(s => { if (s.version) $('appVersion').textContent = `AutoGlow 2 · v${s.version}`; })
    .catch(() => {});
}
