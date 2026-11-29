// AutoGlow Club Stats: the dartboard as SVG text (so patch() can keep it), the darts of one visit on
// it, and a heat map painted on a canvas laid over it. Autodarts coordinates: 1.0 is the outer edge of
// the double ring, +y points to the 20, so a dart at (x, y) is drawn at (x, -y).

const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
const R = { bull: 6.35 / 170, outerBull: 15.9 / 170, trebleIn: 99 / 170, trebleOut: 107 / 170, doubleIn: 162 / 170, doubleOut: 1 };
// The SVG shows -VB..VB in both directions: the board, its numbers and a little rim
export const VB = 1.32;

const f = n => n.toFixed(4);

// A ring piece between radii r0 and r1, from angle a0 to a1 (degrees, clockwise from the top)
function piece(r0, r1, a0, a1) {
  const p = (r, a) => `${f(r * Math.sin(a * Math.PI / 180))} ${f(-r * Math.cos(a * Math.PI / 180))}`;
  return `M${p(r1, a0)}A${r1} ${r1} 0 0 1 ${p(r1, a1)}L${p(r0, a1)}A${r0} ${r0} 0 0 0 ${p(r0, a0)}Z`;
}

let cached = '';
function face() {
  if (cached) return cached;
  let s = `<circle class="db-rim" r="${VB - 0.01}"/><circle class="db-back" r="1.04"/>`;
  ORDER.forEach((n, i) => {
    const a0 = i * 18 - 9;
    const a1 = i * 18 + 9;
    const even = i % 2 === 0;
    s += `<path class="${even ? 'db-a' : 'db-b'}" d="${piece(R.outerBull, R.trebleIn, a0, a1)}"/>`;
    s += `<path class="${even ? 'db-c' : 'db-d'}" d="${piece(R.trebleIn, R.trebleOut, a0, a1)}"/>`;
    s += `<path class="${even ? 'db-a' : 'db-b'}" d="${piece(R.trebleOut, R.doubleIn, a0, a1)}"/>`;
    s += `<path class="${even ? 'db-c' : 'db-d'}" d="${piece(R.doubleIn, R.doubleOut, a0, a1)}"/>`;
    const a = i * 18 * Math.PI / 180;
    s += `<text class="db-n" x="${f(1.17 * Math.sin(a))}" y="${f(-1.17 * Math.cos(a) + 0.045)}">${n}</text>`;
  });
  s += `<circle class="db-d" r="${f(R.outerBull)}"/><circle class="db-c" r="${f(R.bull)}"/>`;
  s += `<g class="db-w">${[R.trebleIn, R.trebleOut, R.doubleIn, R.doubleOut, R.outerBull].map(r => `<circle r="${f(r)}"/>`).join('')}</g>`;
  cached = s;
  return s;
}

// Where a dart without coordinates (typed in) probably landed: the middle of its field
export function dartPos(d) {
  if (typeof d.x === 'number' && typeof d.y === 'number') return { x: d.x, y: d.y };
  if (d.n === 25) return d.m === 2 ? { x: 0, y: 0 } : { x: 0, y: -(R.bull + R.outerBull) / 2 };
  const i = ORDER.indexOf(d.n);
  if (i < 0 || !d.m) return { x: 0.75, y: -0.75 };
  const r = d.m === 3 ? (R.trebleIn + R.trebleOut) / 2 : d.m === 2 ? (R.doubleIn + R.doubleOut) / 2 : 0.4;
  const a = i * 18 * Math.PI / 180;
  return { x: r * Math.sin(a), y: r * Math.cos(a) };
}

// The board; darts: the visit's darts drawn as numbered pins. heat: a canvas laid over it (paintHeat)
export function board({ darts = [], heat = false, cls = '' } = {}) {
  const pins = darts.map((d, i) => {
    const p = dartPos(d);
    // The pin pops in around its own middle (an SVG element scales around 0 0 of its own space)
    return `<g class="db-pin" transform="translate(${f(p.x)} ${f(-p.y)})"><g class="db-pop" style="animation-delay:${(0.5 + i * 0.4).toFixed(1)}s"><circle r=".075"/><text y=".032">${i + 1}</text></g></g>`;
  }).join('');
  return `<div class="dbw ${cls}"><svg class="db" viewBox="${-VB} ${-VB} ${VB * 2} ${VB * 2}" aria-hidden="true">${face()}${pins}</svg>${heat ? '<canvas class="db-heat"></canvas>' : ''}</div>`;
}

// The colours of the heat map, from few darts to many: the accent, a hot orange, gold, white
function palette(accentRgb) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 1;
  const g = c.getContext('2d');
  const grad = g.createLinearGradient(0, 0, 256, 0);
  grad.addColorStop(0, `rgba(${accentRgb}, 1)`);
  grad.addColorStop(0.45, '#ff5a1f');
  grad.addColorStop(0.78, '#ffc531');
  grad.addColorStop(1, '#ffffff');
  g.fillStyle = grad;
  g.fillRect(0, 0, 256, 1);
  return g.getImageData(0, 0, 256, 1).data;
}

// heat: {size, r, n, bins: [[column, row, darts]]} from /api/club/showcase (row 0 at the bottom)
export function paintHeat(canvas, heat, accentRgb) {
  if (!canvas || !heat || !heat.bins || !heat.bins.length) return;
  const W = 420;
  canvas.width = W;
  canvas.height = W;
  const ctx = canvas.getContext('2d');
  const cell = (2 * heat.r) / heat.size;
  const px = u => ((u + VB) / (2 * VB)) * W;
  const max = Math.max(...heat.bins.map(b => b[2]));
  const rad = (cell / (2 * VB)) * W * 2.4;
  for (const [i, j, n] of heat.bins) {
    const cx = px(-heat.r + (i + 0.5) * cell);
    const cy = px(heat.r - (j + 0.5) * cell);
    const a = Math.pow(n / max, 0.6) * 0.6;
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad);
    g.addColorStop(0, `rgba(0, 0, 0, ${a.toFixed(3)})`);
    g.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(cx - rad, cy - rad, rad * 2, rad * 2);
  }
  // How much landed where (the alpha) becomes a colour
  const lut = palette(accentRgb || '47, 123, 255');
  const img = ctx.getImageData(0, 0, W, W);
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
  ctx.putImageData(img, 0, 0);
}
