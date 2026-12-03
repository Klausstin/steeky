// Recorte: fondo automático (IA en el navegador), varita mágica y utilidades de máscara.
import { scratch, ctx2d } from './render.js';

// La IA corre en tu navegador: la foto no se sube a ningún lado.
// La primera vez descarga el modelo (~40 MB); después queda en la caché del navegador.
const REMOVER_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm';
const MODEL = 'isnet_quint8';

let remover = null;
export function loadRemover() {
  if (!remover) {
    remover = import(REMOVER_URL).catch((err) => {
      remover = null;
      throw err;
    });
  }
  return remover;
}

// La librería guarda la configuración del primer uso (incluida la función de progreso),
// así que le pasamos siempre la misma función y esta avisa al pedido que está en curso.
let currentProgress = null;
const downloads = new Map();
const CONFIG = {
  model: MODEL,
  output: { format: 'image/png' },
  progress: (key, current, total) => {
    if (!currentProgress) return;
    if (key.startsWith('fetch:')) {
      downloads.set(key, [current, total]);
      let cur = 0, tot = 0;
      for (const [c, t] of downloads.values()) { cur += c; tot += t; }
      currentProgress({ phase: 'download', pct: tot ? cur / tot : 0 });
    } else {
      currentProgress({ phase: 'compute' });
    }
  },
};

export async function removeBackground(canvas, onProgress = null) {
  const lib = await loadRemover();
  const blob = await new Promise((res) => canvas.toBlob(res, 'image/png'));
  currentProgress = onProgress;
  try {
    const out = await lib.removeBackground(blob, CONFIG);
    return await createImageBitmap(out);
  } finally {
    if (currentProgress === onProgress) currentProgress = null;
  }
}

// Relleno por color desde (sx, sy). Devuelve 1 en cada píxel alcanzado.
export function floodRegion(data, w, h, sx, sy, tol) {
  const start = (sy * w + sx) * 4;
  const r0 = data[start], g0 = data[start + 1], b0 = data[start + 2], a0 = data[start + 3];
  const T = tol * tol;
  const seen = new Uint8Array(w * h);
  const match = (i) => {
    const j = i * 4;
    const dr = data[j] - r0, dg = data[j + 1] - g0, db = data[j + 2] - b0, da = data[j + 3] - a0;
    return dr * dr + dg * dg + db * db + da * da <= T;
  };
  const stack = [sx, sy];
  while (stack.length) {
    const y = stack.pop();
    let x = stack.pop();
    let i = y * w + x;
    while (x >= 0 && !seen[i] && match(i)) { x--; i--; }
    x++; i++;
    let up = false, down = false;
    while (x < w && !seen[i] && match(i)) {
      seen[i] = 1;
      if (y > 0) {
        const iu = i - w;
        if (!seen[iu] && match(iu)) {
          if (!up) { stack.push(x, y - 1); up = true; }
        } else up = false;
      }
      if (y < h - 1) {
        const id = i + w;
        if (!seen[id] && match(id)) {
          if (!down) { stack.push(x, y + 1); down = true; }
        } else down = false;
      }
      x++; i++;
    }
  }
  return seen;
}

// Borra de la máscara la región marcada (engordada 1 px para no dejar halo).
export function eraseRegion(mask, seen) {
  const w = mask.width, h = mask.height;
  const tmp = scratch('wand', w, h);
  const t = ctx2d(tmp);
  const img = t.createImageData(w, h);
  for (let i = 0; i < seen.length; i++) if (seen[i]) img.data[i * 4 + 3] = 255;
  t.putImageData(img, 0, 0);
  const m = ctx2d(mask);
  m.save();
  m.globalCompositeOperation = 'destination-out';
  for (const [dx, dy] of [[0, 0], [1, 0], [-1, 0], [0, 1], [0, -1]]) m.drawImage(tmp, dx, dy);
  m.restore();
}

// Caja que contiene lo visible (alpha) de un lienzo, en sus propias coordenadas.
export function alphaBBox(canvas) {
  const k = Math.min(1, 256 / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * k));
  const h = Math.max(1, Math.round(canvas.height * k));
  const c = scratch('bbox', w, h);
  const x = ctx2d(c, true);
  x.clearRect(0, 0, w, h);
  x.drawImage(canvas, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let xx = 0; xx < w; xx++) {
      if (d[(y * w + xx) * 4 + 3] > 48) {
        if (xx < x0) x0 = xx;
        if (xx > x1) x1 = xx;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k };
}
