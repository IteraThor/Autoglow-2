// AutoGlow 2 - the Matrix screens of the guided setup (controller-setup.js): the size, then how the LEDs are
// wired. The drawing shows the wiring as set; the matrix shows the same test picture, upright once both match.

import { h } from '../core/dom.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
export const MATRIX_MAX = 4096;
// Panels as they are sold, and the chains people build from them: one panel, panels beside and below each other.
// 32x8 panels run in columns, the square ones in rows.
const SIZES = [
  { w: 8, h: 8, zigzag: false }, { w: 16, h: 16 }, { w: 32, h: 8, columns: true }, { w: 8, h: 32 }, { w: 32, h: 8, px: 2, columns: true },
  { w: 32, h: 8, py: 2, columns: true }, { w: 16, h: 16, px: 2 }, { w: 16, h: 16, px: 3 }, { w: 16, h: 16, px: 2, py: 2 }, { w: 32, h: 32 }
];
const CORNERS = [['tl', 'Top left'], ['tr', 'Top right'], ['bl', 'Bottom left'], ['br', 'Bottom right']];

export const newMatrix = (w = 16, hh = 16) => ({ w, h: hh, px: 1, py: 1, corner: 'tl', columns: false, zigzag: true, panel_zigzag: false, wled2d: false });
export const matrixCount = m => m.w * m.px * m.h * m.py;
export const matrixSize = m => `${m.w * m.px} × ${m.h * m.py}`;

function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) el.setAttribute(key, value);
  el.append(...children);
  return el;
}

// Where the chain runs, as [x, y] corner points from the first LED to the last (src/matrix/layout.rs has the LEDs)
export function chainPoints(m) {
  const W = m.w * m.px;
  const H = m.h * m.py;
  const points = [];
  for (let py = 0; py < m.py; py++) {
    for (let k = 0; k < m.px; k++) {
      const px = m.panel_zigzag && py % 2 ? m.px - 1 - k : k;
      const lines = m.columns ? m.w : m.h;
      const len = m.columns ? m.h : m.w;
      for (let line = 0; line < lines; line++) {
        const back = m.zigzag && line % 2;
        for (const along of back ? [len - 1, 0] : [0, len - 1]) {
          const x = px * m.w + (m.columns ? line : along);
          const y = py * m.h + (m.columns ? along : line);
          points.push([m.corner[1] === 'r' ? W - 1 - x : x, m.corner[0] === 'b' ? H - 1 - y : y]);
        }
      }
    }
  }
  return points;
}

// The matrix with the test picture on it, and its wiring
export function plan(m, wiring = !m.wled2d) {
  const W = m.w * m.px;
  const H = m.h * m.py;
  const root = svg('svg', { class: 'mxs-plan', viewBox: `-1 -1 ${W + 2} ${H + 2}`, role: 'img', 'aria-label': `${matrixSize(m)} LEDs` });
  const s = Math.max(1, Math.min(Math.floor(H / 8), Math.floor(W / 10)));
  const edge = W >= 10 * s ? s : 0;
  const lit = new Map();
  const put = (rows, x0, cls) => rows.forEach((row, y) => [...row].forEach((c, x) => {
    if (c !== '1') return;
    for (let i = 0; i < s * s; i++) lit.set(`${x0 + x * s + (i % s)},${s + y * s + Math.floor(i / s)}`, cls);
  }));
  put(['00100', '01110', '11111', '00100', '00100'], edge, 'is-arrow');
  if (W >= 8 * s) put(['110', '101', '110', '101', '101'], W - edge - 3 * s, 'is-r');
  // One path per colour keeps big matrices quick to draw
  const dots = { 'is-led': '', 'is-arrow': '', 'is-r': '' };
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) dots[lit.get(`${x},${y}`) || 'is-led'] += `M${x + 0.15} ${y + 0.15}h.7v.7h-.7z`;
  for (const [cls, d] of Object.entries(dots)) if (d) root.append(svg('path', { class: cls, d }));
  for (let y = 0; y < m.py; y++) for (let x = 0; x < m.px; x++) if (m.px * m.py > 1) root.append(svg('rect', { class: 'is-panel', x: x * m.w, y: y * m.h, width: m.w, height: m.h }));
  if (wiring) {
    const p = chainPoints(m);
    root.append(svg('polyline', { class: 'is-path', points: p.map(([x, y]) => `${x + 0.5},${y + 0.5}`).join(' ') }));
    root.append(svg('circle', { class: 'is-first', cx: p[0][0] + 0.5, cy: p[0][1] + 0.5, r: Math.max(0.5, H / 28) }));
  }
  return root;
}

function glyph(d, dot) {
  const root = svg('svg', { viewBox: '0 0 26 26', fill: 'none', stroke: 'currentColor', 'stroke-width': 2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  if (dot) root.append(svg('rect', { x: 3, y: 3, width: 20, height: 20, rx: 2, opacity: 0.5 }), svg('circle', { cx: dot[0], cy: dot[1], r: 3, fill: 'currentColor', stroke: 'none' }));
  if (d) root.append(svg('path', { d }));
  return root;
}

const choice = (label, on, pic, onclick) => h('button', { type: 'button', class: 'mxs-choice', 'aria-pressed': String(on), onclick }, pic, label);

// Screen 1: the size. change() after every pick
export function matrixSizeView(m, change) {
  const root = h('div', { class: 'mxs-ask' });
  const draw = () => {
    const same = s => s.w === m.w && s.h === m.h && (s.px || 1) === m.px && (s.py || 1) === m.py;
    const set = values => { Object.assign(m, values); draw(); change(); };
    const number = (key, label, max) => {
      const input = h('input', { type: 'number', class: 'ui-input', min: 1, max, value: m[key], 'aria-label': label });
      input.addEventListener('change', () => {
        const n = Math.max(1, Math.min(max, Math.round(Number(input.value)) || 1));
        // One chain has a limit; the field goes back to what fits
        if (matrixCount({ ...m, [key]: n }) <= MATRIX_MAX) set({ [key]: n });
        else input.value = m[key];
      });
      return h('label', {}, label, input);
    };
    root.replaceChildren(
      h('div', { class: 'mxs-sizes', role: 'group', 'aria-label': 'Size' }, ...SIZES.map(s => {
        const w = s.w * (s.px || 1);
        const hh = s.h * (s.py || 1);
        const panels = (s.px || 1) * (s.py || 1);
        const pic = h('i', {});
        const k = Math.min(64 / w, 30 / hh, 1.6);
        // The seams between the panels
        pic.append(...Array.from({ length: panels }, () => h('b', {})));
        pic.style.gridTemplateColumns = `repeat(${s.px || 1}, 1fr)`;
        Object.assign(pic.style, { width: `${Math.round(w * k)}px`, height: `${Math.round(hh * k)}px` });
        return h('button', {
          type: 'button', class: 'mxs-size', 'aria-pressed': String(same(s)), title: panels > 1 ? `${panels} panels of ${s.w} × ${s.h}` : 'One panel',
          onclick: () => set({ ...newMatrix(s.w, s.h), px: s.px || 1, py: s.py || 1, columns: Boolean(s.columns), zigzag: s.zigzag ?? true, corner: m.corner })
        }, pic, `${w} × ${hh}`, panels > 1 && h('small', {}, `${panels}× ${s.w} × ${s.h}`));
      })),
      h('div', { class: 'mxs-own' }, number('w', 'LEDs wide', 256), number('h', 'LEDs high', 256), number('px', 'Panels wide', 16), number('py', 'Panels high', 16)),
      h('span', { class: 'mxs-sub' }, `${matrixCount(m)} LEDs`));
  };
  if (m.wled2d) {
    root.append(plan(m), h('p', { class: 'mxs-sub' }, `WLED already knows this matrix: ${matrixSize(m)}. Its size and wiring are set there.`));
  } else draw();
  return root;
}

// Screen 2: the wiring. test(kind) puts "picture" or "path" on the matrix
export function matrixWiringView(m, test) {
  const pics = h('div', { class: 'mxs-pics' });
  const ask = h('div', { class: 'mxs-ask' });
  let kind = 'picture';
  const draw = () => {
    const set = values => { Object.assign(m, values); draw(); test(kind); };
    const show = k => { kind = k; draw(); test(k); };
    pics.replaceChildren(plan(m), h('div', { class: 'mxs-choices', role: 'group', 'aria-label': 'On the matrix' },
      choice('Picture', kind === 'picture', glyph('M13 21V6M7 11l6-6 6 6'), () => show('picture')),
      choice('LED by LED', kind === 'path', glyph('M4 7h17v6H5v6h17'), () => show('path'))));
    if (m.wled2d) {
      ask.replaceChildren(h('p', { class: 'mxs-sub' }, 'WLED does the wiring of this matrix. Is the picture wrong? Correct it in WLED under Config › 2D Configuration.'));
      return;
    }
    const col = m.columns;
    ask.replaceChildren(...[
      h('h3', {}, 'Where is the first LED?'),
      h('div', { class: 'mxs-choices' }, ...CORNERS.map(([id, name]) => choice(name, m.corner === id, glyph('', [id[1] === 'l' ? 7 : 19, id[0] === 't' ? 7 : 19]), () => set({ corner: id })))),
      h('h3', {}, 'Which way do the LEDs run?'),
      h('div', { class: 'mxs-choices' },
        choice('Across', !col, glyph('M4 13h17M16 8l5 5-5 5'), () => set({ columns: false })),
        choice('Up and down', col, glyph('M13 4v17M8 9l5-5 5 5M8 16l5 5 5-5'), () => set({ columns: true }))),
      h('h3', {}, 'And the next line?'),
      h('div', { class: 'mxs-choices' },
        choice('Runs back', m.zigzag, glyph(col ? 'M6 4v18h7V4h7v18' : 'M4 6h18v7H4v7h18'), () => set({ zigzag: true })),
        choice('Same direction', !m.zigzag, glyph(col ? 'M6 4v18M13 4v18M20 4v18' : 'M4 6h18M4 13h18M4 20h18'), () => set({ zigzag: false }))),
      m.py > 1 && m.px > 1 && h('h3', {}, 'The next row of panels?'),
      m.py > 1 && m.px > 1 && h('div', { class: 'mxs-choices' },
        choice('Same direction', !m.panel_zigzag, glyph('M4 8h18M4 18h18'), () => set({ panel_zigzag: false })),
        choice('Runs back', m.panel_zigzag, glyph('M4 8h18v10H4'), () => set({ panel_zigzag: true })))
    ].filter(Boolean));
  };
  draw();
  return h('div', { class: 'mxs' }, pics, ask);
}
