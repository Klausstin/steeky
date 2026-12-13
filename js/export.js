// Exportar: WebP de menos de 100 KB (requisito de WhatsApp), PNG, ZIP, descargar y compartir.
import { inApp, sendToApp, saveInApp } from './native.js';

// Safari todavía no sabe codificar WebP desde un canvas: en ese caso usamos un codificador WASM.
const WEBP_FALLBACK = 'https://cdn.jsdelivr.net/npm/@jsquash/webp@1.5.0/encode.js';
export const MAX_STICKER_BYTES = 100 * 1024;
const QUALITIES = [0.92, 0.85, 0.78, 0.7, 0.6, 0.5, 0.4, 0.3];

export const toBlob = (canvas, type, q) => new Promise((res) => canvas.toBlob(res, type, q));

let nativeWebp = null;
async function hasNativeWebp() {
  if (nativeWebp === null) {
    const c = document.createElement('canvas');
    c.width = c.height = 2;
    const b = await toBlob(c, 'image/webp', 0.8);
    nativeWebp = !!b && b.type === 'image/webp';
  }
  return nativeWebp;
}

export async function encodeWebp(canvas, maxBytes = MAX_STICKER_BYTES, { forceWasm = false } = {}) {
  if (!forceWasm && (await hasNativeWebp())) {
    let blob = null;
    for (const q of QUALITIES) {
      blob = await toBlob(canvas, 'image/webp', q);
      if (blob.size <= maxBytes) break;
    }
    return blob;
  }
  const { default: encode } = await import(WEBP_FALLBACK);
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  let buf = null;
  for (const q of QUALITIES) {
    buf = await encode(data, { quality: Math.round(q * 100) });
    if (buf.byteLength <= maxBytes) break;
  }
  return new Blob([buf], { type: 'image/webp' });
}

// ---------- WebP animado ----------
// Los navegadores no saben crear WebP animados, así que se codifica cada cuadro como WebP
// y se los junta a mano en un contenedor animado (RIFF: VP8X + ANIM + un ANMF por cuadro).

export const MAX_ANIMATED_BYTES = 500 * 1024;

async function encodeFrame(canvas, q) {
  if (await hasNativeWebp()) return toBlob(canvas, 'image/webp', q);
  const { default: encode } = await import(WEBP_FALLBACK);
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  return new Blob([await encode(data, { quality: Math.round(q * 100) })], { type: 'image/webp' });
}

const ascii = (u8, a, b) => String.fromCharCode(...u8.subarray(a, b));

export function webpChunks(u8) {
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const out = [];
  let p = 12;
  while (p + 8 <= u8.length) {
    const id = ascii(u8, p, p + 4);
    const size = dv.getUint32(p + 4, true);
    out.push({ id, data: u8.subarray(p + 8, p + 8 + size) });
    p += 8 + size + (size & 1);
  }
  return out;
}

function chunk(id, data) {
  const out = new Uint8Array(8 + data.length + (data.length & 1));
  for (let i = 0; i < 4; i++) out[i] = id.charCodeAt(i);
  new DataView(out.buffer).setUint32(4, data.length, true);
  out.set(data, 8);
  return out;
}

function put24(u8, at, v) {
  u8[at] = v & 255;
  u8[at + 1] = (v >> 8) & 255;
  u8[at + 2] = (v >> 16) & 255;
}

function concat(parts) {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

export async function muxAnimatedWebp(frameBlobs, { width, height, frameMs }) {
  const frames = [];
  let alpha = false;
  for (const b of frameBlobs) {
    const u8 = new Uint8Array(await b.arrayBuffer());
    const data = webpChunks(u8).filter((c) => c.id === 'ALPH' || c.id === 'VP8 ' || c.id === 'VP8L');
    if (data.some((c) => c.id !== 'VP8 ')) alpha = true;
    const head = new Uint8Array(16);
    put24(head, 6, width - 1);
    put24(head, 9, height - 1);
    put24(head, 12, Math.max(8, Math.round(frameMs))); // WhatsApp pide 8 ms o más por cuadro
    head[15] = 0x02; // no mezclar con el cuadro anterior: cada cuadro es la imagen completa
    frames.push(chunk('ANMF', concat([head, ...data.map((c) => chunk(c.id, c.data))])));
  }
  const vp8x = new Uint8Array(10);
  vp8x[0] = 0x02 | (alpha ? 0x10 : 0); // animación (+ transparencia)
  put24(vp8x, 4, width - 1);
  put24(vp8x, 7, height - 1);
  const anim = new Uint8Array(6); // fondo transparente, repetir para siempre
  const body = concat([
    new Uint8Array([87, 69, 66, 80]), // "WEBP"
    chunk('VP8X', vp8x),
    chunk('ANIM', anim),
    ...frames,
  ]);
  const riff = new Uint8Array(8);
  riff.set([82, 73, 70, 70]); // "RIFF"
  new DataView(riff.buffer).setUint32(4, body.length, true);
  return new Blob([riff, body], { type: 'image/webp' });
}

// renderFrame(i, canvas) dibuja el cuadro i en el lienzo de 512 × 512.
// Busca la mejor calidad que entre en 500 KB; si no entra ni con la más baja, usa la mitad de cuadros.
export async function encodeAnimatedWebp(count, renderFrame, canvas, { fps, maxBytes = MAX_ANIMATED_BYTES, onProgress = () => {} }) {
  const attempts = [
    [1, 0.75], [1, 0.6], [1, 0.45], [1, 0.33],
    [2, 0.5], [2, 0.35], [2, 0.25], [3, 0.3], [3, 0.2],
  ];
  let best = null;
  for (let a = 0; a < attempts.length; a++) {
    const [step, q] = attempts[a];
    const blobs = [];
    let total = 0;
    for (let i = 0; i < count; i += step) {
      renderFrame(i, canvas);
      const b = await encodeFrame(canvas, q);
      blobs.push(b);
      total += b.size + 40;
      onProgress((a + i / count) / attempts.length, a);
      if (total > maxBytes) break; // ya no entra: probar la siguiente
    }
    if (total <= maxBytes) {
      best = await muxAnimatedWebp(blobs, { width: canvas.width, height: canvas.height, frameMs: (1000 / fps) * step });
      if (best.size <= maxBytes) return { blob: best, frames: blobs, frameMs: (1000 / fps) * step };
    }
  }
  throw new Error('No entra en 500 KB: probá con un video más corto.');
}

// Formatos de video que el navegador sabe grabar, en orden de preferencia (MP4 primero: es el que mejor
// toma la galería del celu y WhatsApp).
export function pickVideoMime() {
  if (typeof MediaRecorder === 'undefined') return null;
  const options = [
    'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
    'video/mp4;codecs=avc1,mp4a',
    'video/mp4;codecs=avc1,opus',
    'video/mp4',
    'video/webm;codecs=vp9,opus',
    'video/webm;codecs=vp8,opus',
    'video/webm',
  ];
  return options.find((t) => MediaRecorder.isTypeSupported(t)) || null;
}

export const videoExt = (type) => (type && type.includes('mp4') ? 'mp4' : 'webm');

// ---------- ZIP sin compresión (los WebP ya vienen comprimidos) ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(u8) {
  let c = 0xffffffff;
  for (let i = 0; i < u8.length; i++) c = CRC_TABLE[(c ^ u8[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export async function makeZip(files) {
  const enc = new TextEncoder();
  const now = new Date();
  const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const data = new Uint8Array(await f.blob.arrayBuffer());
    const name = enc.encode(f.name);
    const crc = crc32(data);

    const lh = new DataView(new ArrayBuffer(30));
    lh.setUint32(0, 0x04034b50, true);
    lh.setUint16(4, 20, true);
    lh.setUint16(6, 0x0800, true);
    lh.setUint16(8, 0, true);
    lh.setUint16(10, time, true);
    lh.setUint16(12, date, true);
    lh.setUint32(14, crc, true);
    lh.setUint32(18, data.length, true);
    lh.setUint32(22, data.length, true);
    lh.setUint16(26, name.length, true);
    lh.setUint16(28, 0, true);
    parts.push(lh, name, data);

    const ch = new DataView(new ArrayBuffer(46));
    ch.setUint32(0, 0x02014b50, true);
    ch.setUint16(4, 20, true);
    ch.setUint16(6, 20, true);
    ch.setUint16(8, 0x0800, true);
    ch.setUint16(10, 0, true);
    ch.setUint16(12, time, true);
    ch.setUint16(14, date, true);
    ch.setUint32(16, crc, true);
    ch.setUint32(20, data.length, true);
    ch.setUint32(24, data.length, true);
    ch.setUint16(28, name.length, true);
    ch.setUint32(42, offset, true);
    central.push(ch, name);

    offset += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((s, p) => s + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cdSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type: 'application/zip' });
}

// Lee un .zip (o un .wastickers, que es un zip). Soporta archivos guardados sin compresión
// y comprimidos con deflate (lo normal en cualquier zip).
export async function readZip(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error('No es un zip válido');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) break;
    const flags = dv.getUint16(p + 8, true);
    const method = dv.getUint16(p + 10, true);
    const csize = dv.getUint32(p + 20, true);
    const nlen = dv.getUint16(p + 28, true);
    const xlen = dv.getUint16(p + 30, true);
    const clen = dv.getUint16(p + 32, true);
    const off = dv.getUint32(p + 42, true);
    const name = dec.decode(buf.subarray(p + 46, p + 46 + nlen));
    p += 46 + nlen + xlen + clen;
    if (flags & 1 || name.endsWith('/')) continue; // cifrado o carpeta
    const start = off + 30 + dv.getUint16(off + 26, true) + dv.getUint16(off + 28, true);
    const data = buf.subarray(start, start + csize);
    let bytes = null;
    if (method === 0) {
      bytes = data;
    } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const stream = new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      bytes = new Uint8Array(await new Response(stream).arrayBuffer());
    }
    if (bytes) out.push({ name, bytes });
  }
  return out;
}

// ---------- Descargar y compartir ----------

export function download(blob, name) {
  // En la app de Android no hay descargas como en el navegador: la app lo guarda en la galería.
  if (inApp) {
    saveInApp(blob, name);
    return;
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

export function canShareFiles(files) {
  if (inApp) return files.length > 0;
  try {
    return !!navigator.canShare && navigator.canShare({ files });
  } catch {
    return false;
  }
}

export async function shareFiles(files) {
  if (inApp) {
    try {
      await sendToApp('share', files);
      return 'ok';
    } catch (err) {
      console.error(err);
      return 'error';
    }
  }
  try {
    await navigator.share({ files });
    return 'ok';
  } catch (err) {
    return err && err.name === 'AbortError' ? 'cancel' : 'error';
  }
}

export function stamp(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}
