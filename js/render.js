// Dibujo del sticker: capa (imagen + textos), borde blanco por distancia y sombra.
// Todo se trabaja en "unidades sticker" (512 x 512, el tamaño que pide WhatsApp).

export const SIZE = 512;
export const MARGIN = 16; // margen transparente que recomienda WhatsApp

export const FONTS = {
  luckiest: { label: 'Luckiest Guy', css: '"Luckiest Guy", "Arial Black", sans-serif' },
  bangers: { label: 'Bangers', css: 'Bangers, Impact, sans-serif' },
  anton: { label: 'Anton', css: 'Anton, Impact, "Arial Narrow", sans-serif' },
  marker: { label: 'Permanent Marker', css: '"Permanent Marker", "Comic Sans MS", cursive' },
  pacifico: { label: 'Pacifico', css: 'Pacifico, "Brush Script MT", cursive' },
};

const pool = new Map();
export function scratch(name, w, h = w) {
  let c = pool.get(name);
  if (!c) {
    c = document.createElement('canvas');
    pool.set(name, c);
  }
  if (c.width !== w || c.height !== h) {
    c.width = w;
    c.height = h;
  }
  return c;
}

export function ctx2d(canvas, read = false) {
  return canvas.getContext('2d', read ? { willReadFrequently: true } : undefined);
}

export function makeCanvas(w, h = w) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  return c;
}

export function contentInset(st) {
  return MARGIN + st.outline.width + (st.outline.shadow ? 4 : 0);
}

// ---------- Transformación de la imagen ----------

export function applySubject(ctx, st) {
  const { x, y, scale, rot, flip } = st.tf;
  ctx.translate(x, y);
  ctx.rotate(rot);
  ctx.scale(flip ? -scale : scale, scale);
  ctx.translate(-st.src.width / 2, -st.src.height / 2);
}

export function stickerToSrc(st, sx, sy) {
  const { x, y, scale, rot, flip } = st.tf;
  const dx = sx - x;
  const dy = sy - y;
  const c = Math.cos(rot);
  const s = Math.sin(rot);
  const ux = (dx * c + dy * s) / (flip ? -scale : scale);
  const uy = (-dx * s + dy * c) / scale;
  return [ux + st.src.width / 2, uy + st.src.height / 2];
}

// ---------- Formas de recorte ----------

let heartCache = null;
function heartPoints() {
  if (heartCache) return heartCache;
  const pts = [];
  const n = 140;
  for (let i = 0; i < n; i++) {
    const t = (i / n) * Math.PI * 2;
    const s = Math.sin(t);
    pts.push([
      16 * s * s * s,
      -(13 * Math.cos(t) - 5 * Math.cos(2 * t) - 2 * Math.cos(3 * t) - Math.cos(4 * t)),
    ]);
  }
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) {
    x0 = Math.min(x0, x); x1 = Math.max(x1, x);
    y0 = Math.min(y0, y); y1 = Math.max(y1, y);
  }
  const k = 1 / Math.max(x1 - x0, y1 - y0);
  const ox = (1 - (x1 - x0) * k) / 2;
  const oy = (1 - (y1 - y0) * k) / 2;
  heartCache = pts.map(([x, y]) => [(x - x0) * k + ox, (y - y0) * k + oy]);
  return heartCache;
}

export function shapePath(ctx, shape, inset) {
  const a = inset;
  const w = SIZE - inset * 2;
  const c = SIZE / 2;
  ctx.beginPath();
  if (shape === 'circle') {
    ctx.arc(c, c, w / 2, 0, Math.PI * 2);
  } else if (shape === 'square') {
    const r = w * 0.16;
    ctx.moveTo(a + r, a);
    ctx.arcTo(a + w, a, a + w, a + w, r);
    ctx.arcTo(a + w, a + w, a, a + w, r);
    ctx.arcTo(a, a + w, a, a, r);
    ctx.arcTo(a, a, a + w, a, r);
    ctx.closePath();
  } else if (shape === 'heart') {
    const p = heartPoints();
    ctx.moveTo(a + p[0][0] * w, a + p[0][1] * w);
    for (let i = 1; i < p.length; i++) ctx.lineTo(a + p[i][0] * w, a + p[i][1] * w);
    ctx.closePath();
  }
}

// ---------- Texto ----------

const LINE = 1.08;
const measureCtx = document.createElement('canvas').getContext('2d');

export function textFont(t) {
  return `${t.size}px ${FONTS[t.font].css}`;
}

export function drawText(ctx, t) {
  if (!t.text) return;
  const lines = t.text.split('\n');
  ctx.save();
  ctx.translate(t.x, t.y);
  ctx.rotate(t.rot);
  ctx.font = textFont(t);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  const lh = t.size * LINE;
  const top = (-(lines.length - 1) * lh) / 2;
  if (t.stroke !== 'none') {
    ctx.lineWidth = Math.max(2, t.size * 0.2);
    ctx.strokeStyle = t.stroke;
    lines.forEach((l, i) => ctx.strokeText(l, 0, top + i * lh));
  }
  ctx.fillStyle = t.fill;
  lines.forEach((l, i) => ctx.fillText(l, 0, top + i * lh));
  ctx.restore();
}

export function textBox(t) {
  measureCtx.font = textFont(t);
  const lines = (t.text || ' ').split('\n');
  const w = Math.max(t.size * 0.6, ...lines.map((l) => measureCtx.measureText(l).width));
  const pad = t.stroke !== 'none' ? t.size * 0.1 : 0;
  return { w: w + pad * 2, h: lines.length * t.size * LINE + pad * 2 };
}

// ---------- Capa: imagen recortada + textos ----------
// view: { s, ox, oy } convierte unidades sticker en píxeles del lienzo.

export function composeLayer(st, R, view, { ghost = false } = {}) {
  const c = scratch('layer', R);
  const ctx = ctx2d(c);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, R, R);
  ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
  ctx.imageSmoothingQuality = 'high';
  if (st.cut) {
    ctx.save();
    if (st.shape !== 'free') {
      shapePath(ctx, st.shape, contentInset(st));
      ctx.clip();
    }
    applySubject(ctx, st);
    if (ghost) {
      ctx.globalAlpha = 0.28;
      ctx.drawImage(st.src, 0, 0);
      ctx.globalAlpha = 1;
    }
    ctx.drawImage(st.cut, 0, 0);
    ctx.restore();
  }
  for (const t of st.texts) drawText(ctx, t);
  return c;
}

// ---------- Borde: transformada de distancia euclídea ----------

const INF = 1e20;
let bufs = null;
function edtBuffers(n) {
  if (!bufs || bufs.n < n) {
    bufs = { n, f: new Float64Array(n), d: new Float64Array(n), v: new Int32Array(n), z: new Float64Array(n + 1) };
  }
  return bufs;
}

function edt1d(grid, offset, stride, len, b) {
  const { f, d, v, z } = b;
  for (let i = 0; i < len; i++) f[i] = grid[offset + i * stride];
  let k = 0;
  v[0] = 0;
  z[0] = -INF;
  z[1] = INF;
  for (let q = 1; q < len; q++) {
    let r = v[k];
    let s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
    while (s <= z[k]) {
      k--;
      r = v[k];
      s = (f[q] + q * q - (f[r] + r * r)) / (2 * q - 2 * r);
    }
    k++;
    v[k] = q;
    z[k] = s;
    z[k + 1] = INF;
  }
  k = 0;
  for (let q = 0; q < len; q++) {
    while (z[k + 1] < q) k++;
    const r = v[k];
    d[q] = (q - r) * (q - r) + f[r];
  }
  for (let i = 0; i < len; i++) grid[offset + i * stride] = d[i];
}

function hexToRgb(hex) {
  const h = hex.replace('#', '');
  const n = parseInt(h.length === 3 ? h.split('').map((x) => x + x).join('') : h, 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

// Devuelve un lienzo (work x work) con la silueta engordada `radius` px (en px de `layer`).
export function makeOutline(layer, radius, color, work) {
  const W = work;
  const r = (radius * W) / layer.width;
  const c = scratch('outline', W);
  const ctx = ctx2d(c, true);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, W, W);
  ctx.drawImage(layer, 0, 0, W, W);
  const px = ctx.getImageData(0, 0, W, W).data;
  ctx.clearRect(0, 0, W, W);

  let x0 = W, y0 = W, x1 = -1, y1 = -1;
  for (let y = 0; y < W; y++) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      if (px[(row + x) * 4 + 3] > 110) {
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return c;

  const pad = Math.ceil(r) + 2;
  x0 = Math.max(0, x0 - pad);
  y0 = Math.max(0, y0 - pad);
  x1 = Math.min(W - 1, x1 + pad);
  y1 = Math.min(W - 1, y1 + pad);
  const rw = x1 - x0 + 1;
  const rh = y1 - y0 + 1;
  const grid = new Float64Array(rw * rh);
  for (let y = 0; y < rh; y++) {
    const srow = (y + y0) * W + x0;
    for (let x = 0; x < rw; x++) grid[y * rw + x] = px[(srow + x) * 4 + 3] > 110 ? 0 : INF;
  }
  const b = edtBuffers(Math.max(rw, rh));
  for (let x = 0; x < rw; x++) edt1d(grid, x, rw, rh, b);
  for (let y = 0; y < rh; y++) edt1d(grid, y * rw, 1, rw, b);

  const out = ctx.createImageData(rw, rh);
  const o = out.data;
  const [cr, cg, cb] = hexToRgb(color);
  for (let i = 0; i < rw * rh; i++) {
    const a = r + 0.5 - Math.sqrt(grid[i]);
    if (a > 0) {
      const j = i * 4;
      o[j] = cr;
      o[j + 1] = cg;
      o[j + 2] = cb;
      o[j + 3] = a >= 1 ? 255 : Math.round(a * 255);
    }
  }
  ctx.putImageData(out, x0, y0);
  return c;
}

// ---------- Sticker completo ----------
// mode 'cut': muestra lo borrado transparentado y sin borde (para retocar).

// background: color de fondo (para videos, que no pueden ser transparentes).
export function renderSticker(ctx, st, R, view, { mode = 'full', fast = false, background = null } = {}) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, R, R);
  if (background) {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, R, R);
  }
  if (mode === 'cut') {
    ctx.drawImage(composeLayer(st, R, view, { ghost: true }), 0, 0);
    return;
  }
  const layer = composeLayer(st, R, view);
  let base = layer;
  const ow = st.outline.width * view.s;
  if (ow > 0.5) {
    const work = fast ? Math.min(R, 320) : Math.min(R, 640);
    base = makeOutline(layer, ow, st.outline.color, work);
  }
  ctx.save();
  ctx.imageSmoothingQuality = 'high';
  if (st.outline.shadow) {
    ctx.shadowColor = 'rgba(20, 12, 34, 0.30)';
    ctx.shadowBlur = 7 * view.s;
    ctx.shadowOffsetY = 3 * view.s;
  }
  ctx.drawImage(base, 0, 0, R, R);
  ctx.restore();
  if (base !== layer) ctx.drawImage(layer, 0, 0);
}
