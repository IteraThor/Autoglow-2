// AutoGlow Club Stats on a TV: every scene as HTML. club.js decides what runs when; these only draw
// one slide from the numbers (/api/club/showcase) and the settings (/api/club-screen). Things that
// come in carry data-in (they slide in one after the other), numbers that count up carry data-count,
// bars that grow carry data-grow.

import { t, fmt, day, time, periodName, monthName } from './club-i18n.js';
import { board } from './club-board.js';

// Filled by club.js: the settings, the numbers and the Studio players (pictures, nicknames)
export const ctx = { cfg: {}, data: null, roster: new Map() };

export const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const hue = n => String(n || '').split('').reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
const initials = n => String(n || '').split(/\s+/).filter(Boolean).map(w => w[0]).join('').slice(0, 2).toUpperCase() || '?';

// --- Little parts ----------------------------------------------------------------------------------
const I = {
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
export const icon = (name, cls = '') => `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${I[name] || I.star}</svg>`;

// A player's picture (Studio cut-outs are drawn as they are) or initials in a colour of their name
export function av(p, cls = '') {
  const r = ctx.roster.get(p.member);
  const img = ctx.cfg.photos !== false && r && r.image ? `/api/studio/images/${encodeURIComponent(r.image)}` : '';
  return img ? `<span class="av pic ${cls}"><img src="${esc(img)}" alt="" decoding="async"></span>`
    : `<span class="av ${cls}" style="--h:${hue(p.name)}">${esc(initials(p.name))}</span>`;
}
const nick = p => (ctx.roster.get(p.member) || {}).nickname || '';

// A number that counts up when its slide comes in
const num = (v, places = 0, cls = '') => `<b class="cnt ${cls}" data-count="${Number(v) || 0}" data-places="${places}">${fmt(v, places)}</b>`;

export const STAT = {
  average: { label: 'Average', head: 'Best average', places: 1 },
  first9: { label: 'First 9 average', head: 'Best first 9', places: 1 },
  checkout_pct: { label: 'Checkout rate', head: 'Best checkout rate', places: 1, unit: '%' },
  win_pct: { label: 'Win rate', head: 'Best win rate', places: 0, unit: '%' },
  t180: { label: '180s', head: 'Most 180s' },
  t140: { label: '140+ visits', head: 'Most 140+' },
  t100: { label: '100+ visits', head: 'Most 100+' },
  best_checkout: { label: 'Highest checkout', head: 'Highest checkout' },
  best_leg: { label: 'Best leg', head: 'Best leg', unit: 'darts' },
  rating: { label: 'Club rating', head: 'Club rating' },
  treble_pct: { label: 'Treble rate', head: 'Best treble rate', places: 1, unit: '%' },
  double_pct: { label: 'Double rate', head: 'Best double rate', places: 1, unit: '%' },
  games: { label: 'Games played', head: 'Most games' },
  wins: { label: 'Wins' },
  bnb: { label: 'Bed & breakfast' },
  busts: { label: 'Busts' },
  bullseye: { label: 'Bullseyes' },
  offboard: { label: 'Off the board' },
  shanghai: { label: 'Shanghais' }
};
const unit = stat => {
  const u = (STAT[stat] || {}).unit;
  return !u ? '' : u === '%' ? '<small class="u">%</small>' : `<small class="u">${esc(t(u))}</small>`;
};
const value = (stat, v, cls = '') => `${num(v, (STAT[stat] || {}).places || 0, cls)}${unit(stat)}`;

// The club's name, for scenes that need no other line above their title
const brand = () => ctx.cfg.title || t('Club Stats');

// The scene's title: a small line above (what and when) and the headline
const head = (kicker, title, sub = '') => `<div class="sh">${kicker ? `<div class="sh-k" data-in><i></i>${esc(kicker)}</div>` : ''}<h1 class="sh-h" data-in>${esc(title)}</h1>${sub ? `<div class="sh-s" data-in>${esc(sub)}</div>` : ''}</div>`;

// A line chart of the averages, wins as full dots
function formChart(form) {
  if (!form || form.length < 2) return '';
  const W = 1000;
  const H = 260;
  const vals = form.map(f => f.average);
  const lo = Math.min(...vals) - 4;
  const hi = Math.max(...vals) + 4;
  const pts = form.map((f, i) => [40 + (i * (W - 80)) / (form.length - 1), H - 30 - ((f.average - lo) / (hi - lo || 1)) * (H - 60)]);
  const line = pts.map(p => `${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  return `<svg class="fc" viewBox="0 0 ${W} ${H}" aria-hidden="true"><polygon class="fc-a" points="40,${H} ${line} ${W - 40},${H}"/><polyline class="fc-l" data-draw points="${line}"/>${pts.map((p, i) => `<circle class="fc-d${form[i].won ? ' w' : ''}" cx="${p[0].toFixed(1)}" cy="${p[1].toFixed(1)}" r="11"/>`).join('')}</svg>`;
}

// Rays behind the player of the month, turning slowly
const rays = () => `<svg class="rays" viewBox="-100 -100 200 200" aria-hidden="true">${Array.from({ length: 18 }, (_, i) => {
  const a = (i * 20) * Math.PI / 180;
  const b = (i * 20 + 9) * Math.PI / 180;
  return `<polygon points="0,0 ${(140 * Math.sin(a)).toFixed(1)},${(-140 * Math.cos(a)).toFixed(1)} ${(140 * Math.sin(b)).toFixed(1)},${(-140 * Math.cos(b)).toFixed(1)}"/>`;
}).join('')}</svg>`;

// --- Leaderboard: one stat, a podium and the rest as bars ------------------------------------------------
export function leaders(stat) {
  const D = ctx.data;
  const rows = ((D.leaders || {})[stat] || []).slice(0, ctx.cfg.leaders_rows || 8);
  if (!rows.length) return '';
  const m = STAT[stat] || { head: stat };
  const lower = stat === 'best_leg';
  const pod = i => {
    const r = rows[i];
    if (!r) return '<div class="pd pd-e"></div>';
    return `<div class="pd p${i + 1}" data-k="pd-${esc(r.member)}"><div class="pd-pic" data-in>${av(r)}</div><div class="pd-n" data-in>${esc(r.name)}</div><div class="pd-b" data-rise><span class="pd-m">${i + 1}</span><div class="pd-v">${value(stat, r.value)}</div><small class="pd-g">${fmt(r.games)} ${esc(t('games'))}</small></div></div>`;
  };
  const rest = rows.slice(3);
  const best = rows[0].value || 1;
  const width = v => Math.max(0.06, Math.min(1, lower ? best / (v || best) : v / best)).toFixed(3);
  const list = rest.map((r, i) => `<div class="lr" data-in data-k="lr-${esc(r.member)}"><span class="lr-k">${i + 4}</span>${av(r)}<span class="lr-n">${esc(r.name)}</span><span class="lr-bar"><i data-grow style="transform:scaleX(${width(r.value)})"></i></span><span class="lr-v">${value(stat, r.value)}</span></div>`).join('');
  return `<div class="s-lead${rest.length ? '' : ' solo'}">${head(`${t('Leaderboard')} · ${periodName(ctx.cfg.leaders_period, D.from.leaders)}`, t(m.head || m.label))}
    <div class="pdm">${pod(1)}${pod(0)}${pod(2)}</div>${rest.length ? `<div class="lrs">${list}</div>` : ''}</div>`;
}

// --- Player of the month -------------------------------------------------------------------------------
export function potm() {
  const p = ctx.data.potm;
  if (!p) return '';
  const label = p.stat === 'rating_gain' ? t('Rating gain') : t((STAT[p.stat] || {}).label || p.stat);
  const big = p.stat === 'rating_gain' ? `<b class="cnt" data-count="${p.value}" data-places="0" data-plus>+${fmt(p.value)}</b>` : value(p.stat, p.value);
  const chips = [['games', p.games, 0, 'Games'], ['wins', p.wins, 0, 'Wins'], ['average', p.average, 1, 'Average'], ['t180', p.t180, 0, '180s']]
    .filter(c => c[0] !== p.stat)
    .slice(0, 3)
    .map(([, v, places, l]) => `<div class="pm-c" data-in>${num(v || 0, places)}<small>${esc(t(l))}</small></div>`).join('');
  const n = nick(p);
  return `<div class="s-potm"><div class="pm-glow" aria-hidden="true"></div>${rays()}<div class="pm-pic" data-in>${av(p, 'xl')}</div>
    <div class="pm-t"><div class="sh-k" data-in><i></i>${esc(t('Player of the month'))} · ${esc(monthName(p.from))}</div>
      <h1 class="pm-n" data-in>${esc(p.name)}</h1>${n ? `<div class="pm-nick" data-in>“${esc(n)}”</div>` : ''}
      <div class="pm-big" data-in>${big}<small>${esc(label)}</small></div>
      <div class="pm-cs">${chips}</div>
      ${p.form && p.form.length > 1 ? `<div class="pm-form" data-in>${formChart(p.form)}</div>` : ''}</div></div>`;
}

// --- Spotlight: one player --------------------------------------------------------------------------------
export function spotlight(p) {
  const cfg = ctx.cfg;
  const tiles = (cfg.spotlight_tiles || []).map(stat => {
    const v = stat === 'rating' ? p.rating : (p.stats || {})[stat];
    if (v == null) return '';
    return `<div class="tl" data-in><small>${esc(t((STAT[stat] || {}).label || stat))}</small><div class="tl-v">${value(stat, v)}</div></div>`;
  }).join('');
  const heat = cfg.spotlight_heat !== false && p.heat && p.heat.n > 0;
  const form = cfg.spotlight_form !== false ? formChart(p.form) : '';
  const ch = p.rating_change;
  const n = nick(p);
  return `<div class="s-spot${heat ? '' : ' no-heat'}">
    <div class="sp-who"><div class="sp-pic" data-in>${av(p, 'xl')}</div><h1 class="sp-n" data-in>${esc(p.name)}</h1>${n ? `<div class="sp-nick" data-in>“${esc(n)}”</div>` : ''}
      ${p.rating != null ? `<div class="sp-r" data-in><small>${esc(t('Rating'))}</small>${num(p.rating)}${ch ? `<span class="sp-ch ${ch > 0 ? 'up' : 'down'}">${ch > 0 ? '▲' : '▼'} ${fmt(Math.abs(ch))}</span>` : ''}</div>` : ''}</div>
    <div class="sp-mid"><div class="sh-k" data-in><i></i>${esc(t('Spotlight'))} · ${esc(periodName(cfg.spotlight_period, ctx.data.from.spotlight))}</div>
      <div class="tls">${tiles}</div>
      ${form ? `<div class="sp-form" data-in><small>${esc(t('Form'))} · ${esc(t('Last {} games', p.form.length))}</small>${form}</div>` : ''}</div>
    ${heat ? `<div class="sp-board" data-in>${board({ heat: true })}<small>${esc(t('Where {} hits', p.name))} · ${esc(t('{} darts', fmt(p.heat.n)))}</small></div>` : ''}</div>`;
}

// --- Club records ------------------------------------------------------------------------------------------
const RECORD = {
  checkout: ['Highest checkout', 'trophy', 0, ''],
  best_leg: ['Fewest darts · 501', 'bolt', 0, 'darts'],
  t180: ['Most 180s in a match', 'target', 0, ''],
  average: ['Best match average', 'gauge', 1, ''],
  first9: ['Best first 9 in a match', 'gauge', 1, ''],
  streak: ['Longest win streak', 'flame', 0, 'wins in a row']
};
export function records() {
  const want = ctx.cfg.records_list || [];
  const list = want.map(k => (ctx.data.records || []).find(r => r.key === k)).filter(Boolean);
  if (!list.length) return '';
  const cards = list.map(r => {
    const [label, ic, places, u] = RECORD[r.key];
    return `<div class="rc${r.new ? ' is-new' : ''}" data-in data-k="rc-${r.key}">${r.new ? `<span class="rc-new">${esc(t('NEW'))}</span>` : ''}<div class="rc-ic">${icon(ic)}</div><div class="rc-l">${esc(t(label))}</div>
      <div class="rc-v">${num(r.value, places)}${u ? `<small class="u">${esc(t(u))}</small>` : ''}</div><div class="rc-who">${av(r)}<b>${esc(r.name)}</b></div><div class="rc-d">${esc(day(r.at))}</div></div>`;
  }).join('');
  return `<div class="s-rec">${head(periodName(ctx.cfg.records_period === 'season' ? 'season' : 'all', ctx.data.now), t('Club records'))}<div class="rcs n${list.length}">${cards}</div></div>`;
}

// --- Rivalry ------------------------------------------------------------------------------------------------
export function rivalry() {
  const R = ctx.data.rivalry;
  if (!R) return '';
  const { a, b } = R;
  const total = a.wins + b.wins || 1;
  const last = (R.last || []).map(i => {
    const p = i === 0 ? a : b;
    return `<span class="rv-l ${i === 0 ? 'a' : 'b'}" data-in>${esc(initials(p.name))}</span>`;
  }).join('');
  const side = (p, cls) => `<div class="rv-p ${cls}"><div class="rv-pic" data-in>${av(p, 'xl')}</div><div class="rv-n" data-in>${esc(p.name)}</div></div>`;
  return `<div class="s-riv">${head(`${t('Rivalry')} · ${periodName(ctx.cfg.rivalry_period, 0)}`, t('{} games played', fmt(R.games)))}
    ${side(a, 'a')}<div class="rv-mid"><small data-in>${esc(t('Wins'))}</small><div class="rv-s" data-in>${num(a.wins)}<i>:</i>${num(b.wins)}</div>
      <div class="rv-bar" data-in><i class="a" data-grow style="transform:scaleX(${(a.wins / total).toFixed(3)})"></i><i class="b" data-grow-r style="transform:scaleX(${(b.wins / total).toFixed(3)})"></i></div>
      <div class="rv-legs" data-in>${esc(t('Legs'))} <b>${fmt(a.legs)}</b> – <b>${fmt(b.legs)}</b></div>
      ${last ? `<small data-in>${esc(t('Last {}', (R.last || []).length))}</small><div class="rv-ls">${last}</div>` : ''}</div>${side(b, 'b')}</div>`;
}

// --- On fire ---------------------------------------------------------------------------------------------
export function fire() {
  const F = ctx.data.fire || {};
  const cards = (ctx.cfg.fire_items || []).map(k => {
    const p = F[k];
    if (!p) return '';
    if (k === 'rating') return `<div class="fc-c" data-in><div class="fc-k">${icon('up')}${esc(t('Rating climber'))}</div>${av(p, 'lg')}<div class="fc-n">${esc(p.name)}</div><div class="fc-v"><b class="cnt" data-count="${p.value}" data-places="0" data-plus>+${fmt(p.value)}</b></div><div class="fc-s">${fmt(p.before)} → ${fmt(p.after)}</div></div>`;
    if (k === 'streak') return `<div class="fc-c" data-in><div class="fc-k">${icon('flame')}${esc(t('Win streak'))}</div>${av(p, 'lg')}<div class="fc-n">${esc(p.name)}</div><div class="fc-v">${num(p.value)}</div><div class="fc-dots">${Array.from({ length: Math.min(p.value, 12) }, (_, i) => `<i style="animation-delay:${(0.6 + i * 0.12).toFixed(2)}s"></i>`).join('')}</div><div class="fc-s">${esc(t('wins in a row'))}</div></div>`;
    return `<div class="fc-c" data-in><div class="fc-k">${icon('gauge')}${esc(t('Average up'))}</div>${av(p, 'lg')}<div class="fc-n">${esc(p.name)}</div><div class="fc-v"><b class="cnt" data-count="${p.value}" data-places="1" data-plus>+${fmt(p.value, 1)}</b></div><div class="fc-s">${fmt(p.before, 1)} → ${fmt(p.after, 1)}</div></div>`;
  }).filter(Boolean);
  if (!cards.length) return '';
  return `<div class="s-fire">${head(periodName(ctx.cfg.fire_period, ctx.data.from.fire), t('On fire'))}<div class="fcs n${cards.length}">${cards.join('')}</div></div>`;
}

// --- The club in numbers -----------------------------------------------------------------------------------
const COUNTER = { darts: ['Darts thrown', 'dart'], games: ['Games played', 'layers'], t180: ['180s', 'target'], tons: ['Ton+ visits', 'hash'], checkouts: ['Checkouts', 'check'], legs: ['Legs played', 'star'] };
export function counters() {
  const C = ctx.data.counters;
  if (!C || !C.period.games) return '';
  const items = (ctx.cfg.counters_items || []).filter(k => COUNTER[k]);
  if (!items.length) return '';
  const showToday = ctx.cfg.counters_period !== 'today';
  const tiles = items.map(k => `<div class="ct" data-in>${icon(COUNTER[k][1], 'ct-ic')}${num(C.period[k])}<div class="ct-l">${esc(t(COUNTER[k][0]))}</div>${showToday && C.today[k] ? `<div class="ct-t">${esc(t('+{} today', fmt(C.today[k])))}</div>` : ''}</div>`).join('');
  return `<div class="s-cnt">${head(periodName(ctx.cfg.counters_period, ctx.data.from.counters), t('The club in numbers'))}<div class="cts n${items.length}">${tiles}</div></div>`;
}

// --- Where the club hits ---------------------------------------------------------------------------------
export function heatmap() {
  const H = ctx.data.heat;
  if (!H || !H.n) return '';
  const top = H.top || [];
  const most = top.length ? top[0].n : 1;
  const rows = top.map((f, i) => `<div class="hm-r" data-in><b>${esc(f.field)}</b><span class="hm-bar"><i data-grow style="transform:scaleX(${(f.n / most).toFixed(3)})"></i></span><span>${fmt(f.n)}×</span></div>`).join('');
  return `<div class="s-heat"><div class="hm-board" data-in>${board({ heat: true })}</div>
    <div class="hm-side">${head(`${t('Where the club hits')} · ${periodName(ctx.cfg.heat_period, ctx.data.from.heat)}`, t('{} darts', fmt(H.n)))}<small class="hm-k" data-in>${esc(t('Most hit'))}</small><div class="hm-rs">${rows}</div></div></div>`;
}

// --- Recent results ----------------------------------------------------------------------------------------
export function results() {
  const list = (ctx.data.results || []).slice(0, ctx.cfg.results_count || 6);
  if (!list.length) return '';
  const card = g => {
    const [a, b] = g.players;
    const side = (p, cls) => `<div class="rs-p ${cls}${p.won ? ' w' : ''}">${av(p)}<b>${esc(p.name)}</b></div>`;
    const more = g.players.length > 2 ? ` · +${g.players.length - 2}` : '';
    return `<div class="rs" data-in data-k="rs-${esc(g.id)}">${side(a, 'a')}<div class="rs-s"><b class="${a.won ? 'w' : ''}">${a.score}</b><i>–</i><b class="${b.won ? 'w' : ''}">${b.score}</b></div>${side(b, 'b')}
      <small>${esc(g.board)} · ${esc(time(g.at))} · ${esc(day(g.at))} · ${esc(g.base)}${more}</small></div>`;
  };
  return `<div class="s-res">${head(brand(), t('Recent results'))}<div class="rss n${list.length}">${list.map(card).join('')}</div></div>`;
}

// --- Milestones ------------------------------------------------------------------------------------------
const MILE = {
  games: v => t('{} games', fmt(v)),
  first180: () => t('First 180'),
  t180: v => t('{} × 180', fmt(v)),
  darts: v => t('{} darts', fmt(v)),
  tonplus: v => t('First ton-plus checkout ({})', v)
};
export function milestones() {
  const want = ctx.cfg.milestones_items || [];
  const list = (ctx.data.milestones || []).filter(m => want.includes(m.kind)).slice(0, 6);
  if (!list.length) return '';
  const rows = list.map(m => {
    const right = m.done
      ? `<div class="ms-done">${icon('check')}<span>${esc(t('Done'))}</span><small>${esc(day(m.at))}</small></div>`
      : `<div class="ms-prog"><span class="ms-bar"><i data-grow style="transform:scaleX(${Math.min(1, m.value / m.target).toFixed(3)})"></i></span><small>${fmt(m.value)} / ${fmt(m.target)}</small></div>`;
    return `<div class="ms${m.done ? ' is-done' : ''}" data-in data-k="ms-${esc(m.member)}-${m.kind}">${av(m)}<div class="ms-t"><b>${esc(m.name)}</b><span>${esc(MILE[m.kind](m.target))}</span></div>${right}</div>`;
  }).join('');
  return `<div class="s-ms">${head(brand(), t('Milestones'))}<div class="mss n${list.length}">${rows}</div></div>`;
}

// --- Fun stats: one per slide -----------------------------------------------------------------------------
export const FUN = {
  bnb: ['Bed & breakfast', 'A visit of exactly 26 – the classic 20, 1, 5', 'times'],
  shanghai: ['Shanghai', 'Single, double and treble of one number in one visit', 'times'],
  bed: ['Three in a bed', 'All three darts in the same double or treble', 'times'],
  offboard: ['Off the board', 'Darts that missed the board', 'darts'],
  busts: ['Bust king', 'Busted visits', 'times'],
  madhouse: ['Madhouse', 'Legs finished on double 1', 'times'],
  double_trouble: ['Double trouble', 'Most darts at a double in one leg', 'darts'],
  marathon: ['Marathon leg', 'Most darts needed to win a leg', 'darts'],
  neighbours: ['Wrong neighbour', 'Single 1s and 5s – right next to the 20', 'darts'],
  bullseye: ['Bullseye club', 'Bullseyes hit', 'times'],
  bagnuts: ['Bag of nuts', 'A visit of exactly 45', 'times'],
  nightowl: ['Night owl', 'The latest game of the night', '']
};
export function fun(key) {
  const F = (ctx.data.fun || {})[key];
  if (!F || !F.leaders || !F.leaders.length) return '';
  const [title, desc, u] = FUN[key];
  const lead = F.leaders[0];
  const show = r => (key === 'nightowl' ? esc(time(r.at)) : fmt(r.value));
  const big = key === 'nightowl' ? `<b class="fn-time">${esc(time(lead.at))}</b>` : num(lead.value);
  const others = F.leaders.slice(1).map((r, i) => `<div class="fn-o" data-in><span>${i + 2}</span>${av(r)}<b>${esc(r.name)}</b><em>${show(r)}</em></div>`).join('');
  const ex = F.example;
  const pic = ex && ex.darts && ex.darts.length
    ? `<div class="fn-board" data-in>${board({ darts: ex.darts })}<small>${esc(ex.name)} · ${esc(day(ex.at))}</small></div>`
    : `<div class="fn-art" data-in>${icon(key === 'nightowl' ? 'moon' : key === 'busts' || key === 'offboard' ? 'bolt' : key === 'bullseye' ? 'target' : 'dart')}</div>`;
  return `<div class="s-fun">${pic}<div class="fn-t">${head(`${t('Fun stats')} · ${periodName(ctx.cfg.fun_period, ctx.data.from.fun)}`, t(title), t(desc))}
    <div class="fn-lead" data-in>${av(lead, 'lg')}<div><b class="fn-n">${esc(lead.name)}</b><div class="fn-v">${big}${u ? `<small class="u">${esc(t(u))}</small>` : ''}</div></div></div>
    ${others ? `<div class="fn-os">${others}</div>` : ''}</div></div>`;
}

// --- Nothing to show yet ---------------------------------------------------------------------------------
export function empty() {
  return `<div class="s-empty"><div class="em-board" data-in>${board()}</div><h1 data-in>${esc(t('Nothing to show yet'))}</h1><p data-in>${esc(t('Play the first games – the numbers show up here'))}</p></div>`;
}

// --- The ticker's highlights: [tag, html] -------------------------------------------------------------------
export function tickerItems() {
  const D = ctx.data;
  const cfg = ctx.cfg;
  const on = Object.assign({ records: true, results: true, milestones: true, fun: true, leaders: true }, cfg.ticker_items || {});
  const own = String(cfg.ticker_text || '').split('\n').map(s => s.trim()).filter(Boolean).map(s => ['', esc(s)]);
  if (!D) return own;
  const out = [];
  if (on.records) {
    for (const r of (D.records || []).filter(x => x.new)) {
      const [label, , places] = RECORD[r.key];
      out.push([t('New record'), `${esc(t(label))} <b>${fmt(r.value, places)}</b> <small>${esc(r.name)}</small>`]);
    }
  }
  if (on.leaders) {
    const stat = (cfg.leaders_stats || [])[0];
    const rows = stat ? ((D.leaders || {})[stat] || []).slice(0, 3) : [];
    if (rows.length) out.push([t((STAT[stat] || {}).head || stat), rows.map((r, i) => `${i + 1}. ${esc(r.name)} <b>${fmt(r.value, (STAT[stat] || {}).places || 0)}</b>`).join('<i>·</i>')]);
  }
  if (on.results) {
    for (const g of (D.results || []).slice(0, 4)) {
      const [a, b] = g.players;
      out.push([t('Result'), `${esc(a.name)} <b>${a.score}–${b.score}</b> ${esc(b.name)} <small>${esc(g.board)}</small>`]);
    }
  }
  if (on.milestones) {
    for (const m of (D.milestones || []).filter(x => x.done).slice(0, 3)) out.push([t('Milestone'), `${esc(m.name)} <b>${esc(MILE[m.kind](m.target))}</b>`]);
  }
  if (on.fun) {
    for (const k of (cfg.fun_items || []).filter(k => ((D.fun || {})[k] || {}).leaders && D.fun[k].leaders.length).slice(0, 3)) {
      const r = D.fun[k].leaders[0];
      out.push([t(FUN[k][0]), `${esc(r.name)} <b>${k === 'nightowl' ? esc(time(r.at)) : fmt(r.value)}</b>`]);
    }
  }
  return out.concat(own);
}
