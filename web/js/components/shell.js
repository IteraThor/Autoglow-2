// AutoGlow 2 - App shell: menu highlight and the tabs of the current page

import { h } from '../core/dom.js';
import { appStore } from '../core/store.js';
import { VIEWS } from '../core/router.js';

const link = (path, label, on) => h('a', { class: 'view-tab', href: path, 'data-link': true, 'aria-current': on ? 'page' : null }, label);

function renderRail({ view }) {
  const rail = document.getElementById('appRail');
  const mark = (el, value) => (value ? el.setAttribute('aria-current', value) : el.removeAttribute('aria-current'));
  rail.querySelectorAll('[data-view]').forEach(el => mark(el, el.dataset.view === view.id && 'page'));
  // TVs and, on a phone, More: the item that holds the current page
  rail.querySelectorAll('[data-group]').forEach(el => mark(el, el.dataset.group === view.group && 'true'));
  const more = document.getElementById('railMore');
  mark(rail.querySelector('.rail-more-btn'), more.querySelector('[aria-current]') && 'true');
  if (more.matches(':popover-open')) more.hidePopover();
}

function renderViewBar({ view, sub }) {
  const bar = document.getElementById('viewBar');
  if (!bar) return;
  // Lighting has no tabs: the engine is chosen in Settings. The TV pages are in the menu; on a phone they are tabs.
  const tabs = view.group ? VIEWS.filter(v => v.group === view.group).map(v => link(v.path, v.label, v === view))
    : view.subs && view.id !== 'lighting' ? view.subs.map(s => link(`${view.path}/${s.id}`, s.label, s === sub)) : null;
  bar.hidden = !tabs;
  bar.classList.toggle('is-group', !!view.group);
  bar.replaceChildren(...(tabs ? [h('nav', { class: 'view-tabs', 'aria-label': view.group ? 'TVs' : view.label }, tabs)] : []));
}

function render() {
  const { route } = appStore.get();
  if (!route) return;
  renderRail(route);
  renderViewBar(route);
}

export function initShell() {
  appStore.subscribe(s => s.route, render);
}
