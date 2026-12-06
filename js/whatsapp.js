// "Agregar a WhatsApp" (Android): arma paquetes con los stickers de una carpeta y los pasa a la app
// Steeky Paquetes, que es la que habla con WhatsApp (una página web no puede agregar paquetes).
//
// Chrome deja compartir hasta 10 archivos por vez, así que todo viaja en un solo PNG: la imagen es una
// vista previa del paquete y adentro lleva un bloque privado "stKy" con los paquetes. El formato está
// explicado en android/app/src/main/java/io/github/klausstin/steeky/BundleReader.java.
import { SIZE, makeCanvas, ctx2d } from './render.js';
import { encodeWebp, toBlob, webpChunks, crc32, canShareFiles, shareFiles } from './export.js';

export const APK_URL = 'https://github.com/Klausstin/steeky/releases/latest/download/steeky-paquetes.apk';
const APP_NAME = 'Steeky Paquetes';
const MIN_PER_PACK = 3;
const MAX_PER_PACK = 30;
const MAX_STATIC = 100 * 1024;
const MAX_ANIMATED = 500 * 1024;
const MAX_TRAY = 50 * 1024;
const TRAY_SIZE = 96;
const MAX_BUNDLE = 45 * 1024 * 1024; // Chrome no comparte archivos de más de 50 MB

const $ = (sel) => document.querySelector(sel);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const kindOf = (rec) => rec.kind || (rec.animated ? 'animated' : 'static');

export const isAndroid = () => /Android/i.test(navigator.userAgent || '');

// ---------- Revisar cada sticker ----------

function webpInfo(u8) {
  const ascii = (a, b) => String.fromCharCode(...u8.subarray(a, b));
  if (u8.length < 30 || ascii(0, 4) !== 'RIFF' || ascii(8, 12) !== 'WEBP') return null;
  const info = { animated: false, width: 0, height: 0, frames: 0, duration: 0, minFrame: Infinity };
  const u24 = (d, at) => d[at] | (d[at + 1] << 8) | (d[at + 2] << 16);
  for (const c of webpChunks(u8)) {
    if (c.id === 'VP8X') {
      info.animated = (c.data[0] & 0x02) !== 0;
      info.width = u24(c.data, 4) + 1;
      info.height = u24(c.data, 7) + 1;
    } else if (c.id === 'ANMF') {
      const ms = u24(c.data, 12);
      info.frames++;
      info.duration += ms;
      info.minFrame = Math.min(info.minFrame, ms);
    }
  }
  return info;
}

async function drawContain(blob, size) {
  const bmp = await createImageBitmap(blob);
  const c = makeCanvas(size);
  const x = ctx2d(c, true);
  const k = Math.min(size / bmp.width, size / bmp.height);
  const w = bmp.width * k;
  const h = bmp.height * k;
  x.imageSmoothingQuality = 'high';
  x.drawImage(bmp, (size - w) / 2, (size - h) / 2, w, h);
  bmp.close();
  return c;
}

// Devuelve { bytes, animated } listo para WhatsApp, o null si no se puede usar.
async function prepare(rec) {
  const bytes = new Uint8Array(await rec.webp.arrayBuffer());
  const info = webpInfo(bytes);
  if (info && info.animated && info.frames >= 2) {
    const ok = info.width === SIZE && info.height === SIZE && bytes.length <= MAX_ANIMATED
      && info.minFrame >= 8 && info.duration <= 10000;
    return ok ? { bytes, animated: true } : null;
  }
  if (info && !info.animated && bytes.length <= MAX_STATIC) {
    const bmp = await createImageBitmap(rec.webp);
    const square = bmp.width === SIZE && bmp.height === SIZE;
    bmp.close();
    if (square) return { bytes, animated: false };
  }
  // Cualquier otro caso (o un animado de un solo cuadro): se vuelve a hacer como sticker quieto.
  try {
    const blob = await encodeWebp(await drawContain(rec.webp, SIZE));
    if (!blob || blob.size > MAX_STATIC) return null;
    return { bytes: new Uint8Array(await blob.arrayBuffer()), animated: false };
  } catch {
    return null;
  }
}

// Reparte n stickers en paquetes parejos de hasta 30 (31 → 16 + 15).
function split(list) {
  const k = Math.ceil(list.length / MAX_PER_PACK);
  const out = [];
  let at = 0;
  for (let j = 0; j < k; j++) {
    const n = Math.floor(list.length / k) + (j < list.length % k ? 1 : 0);
    out.push(list.slice(at, at + n));
    at += n;
  }
  return out;
}

async function trayPng(bytes) {
  const c = await drawContain(new Blob([bytes], { type: 'image/webp' }), TRAY_SIZE);
  const blob = await toBlob(c, 'image/png');
  if (!blob || blob.size > MAX_TRAY) throw new Error('Ícono muy pesado');
  return new Uint8Array(await blob.arrayBuffer());
}

/**
 * Arma los paquetes. recs: los stickers en el orden en que se ven; baseId: identifica la carpeta, así
 * al volver a mandarla se actualizan los mismos paquetes en vez de crear otros.
 */
export async function buildPacks(recs, { baseId, name }, onProgress = () => {}) {
  const notes = [];
  const sound = recs.filter((r) => kindOf(r) === 'sound').length;
  const groups = { static: [], animated: [] };
  let bad = 0;
  const usable = recs.filter((r) => kindOf(r) !== 'sound' && r.webp);
  for (let i = 0; i < usable.length; i++) {
    onProgress(i / usable.length);
    const p = await prepare(usable[i]);
    if (!p) bad++;
    else groups[p.animated ? 'animated' : 'static'].push(p);
  }
  if (sound) notes.push(`${plural(sound, 'sticker con sonido no va', 'stickers con sonido no van')}: WhatsApp no los acepta en paquetes. Esos se terminan en su editor de stickers.`);
  if (bad) notes.push(`${plural(bad, 'sticker no se pudo preparar', 'stickers no se pudieron preparar')} para WhatsApp y ${bad === 1 ? 'quedó' : 'quedaron'} afuera.`);

  const packs = [];
  const both = groups.static.length >= MIN_PER_PACK && groups.animated.length >= MIN_PER_PACK;
  for (const kind of ['static', 'animated']) {
    const list = groups[kind];
    if (!list.length) continue;
    if (list.length < MIN_PER_PACK) {
      const what = kind === 'animated' ? 'animado' : 'quieto';
      notes.push(`${list.length === 1 ? `Hay 1 sticker ${what}` : `Hay ${list.length} stickers ${what}s`} y WhatsApp pide al menos ${MIN_PER_PACK} por paquete (no mezcla quietos con animados), así que ${list.length === 1 ? 'queda' : 'quedan'} afuera.`);
      continue;
    }
    const parts = split(list);
    const base = both && kind === 'animated' ? `${name} animados` : name;
    for (let j = 0; j < parts.length; j++) {
      packs.push({
        id: `${baseId}-${kind === 'animated' ? 'a' : 'e'}${j + 1}`,
        name: parts.length > 1 ? `${base} (${j + 1} de ${parts.length})` : base,
        animated: kind === 'animated',
        stickers: parts[j].map((p) => p.bytes),
        tray: await trayPng(parts[j][0].bytes),
      });
    }
  }
  onProgress(1);
  return { packs, notes };
}

// ---------- El archivo que se comparte ----------

async function previewPng(packs) {
  const firsts = packs.flatMap((p) => p.stickers).slice(0, 6);
  const cell = 160;
  const cols = Math.min(3, firsts.length) || 1;
  const rows = Math.ceil(firsts.length / 3) || 1;
  const c = makeCanvas(cols * cell, rows * cell);
  const x = ctx2d(c, true);
  for (let i = 0; i < firsts.length; i++) {
    try {
      const bmp = await createImageBitmap(new Blob([firsts[i]], { type: 'image/webp' }));
      x.drawImage(bmp, (i % 3) * cell + 8, Math.floor(i / 3) * cell + 8, cell - 16, cell - 16);
      bmp.close();
    } catch {
      /* sin vista previa para ese: no importa */
    }
  }
  return new Uint8Array(await (await toBlob(c, 'image/png')).arrayBuffer());
}

export async function bundleFile(packs) {
  const header = new TextEncoder().encode(JSON.stringify({
    app: 'steeky',
    v: 1,
    packs: packs.map((p) => ({
      id: p.id, name: p.name, animated: p.animated, tray: p.tray.length, stickers: p.stickers.map((s) => s.length),
    })),
  }));
  const blobs = packs.flatMap((p) => [p.tray, ...p.stickers]);
  const dataLen = 4 + header.length + blobs.reduce((s, b) => s + b.length, 0);
  // "stKy" + datos, todo junto, para calcular el CRC del bloque de una vez.
  const body = new Uint8Array(4 + dataLen);
  const dv = new DataView(body.buffer);
  body.set([115, 116, 75, 121], 0); // "stKy": bloque privado, opcional, que se puede copiar
  dv.setUint32(4, header.length);
  body.set(header, 8);
  let at = 8 + header.length;
  for (const b of blobs) {
    body.set(b, at);
    at += b.length;
  }
  const len = new Uint8Array(4);
  new DataView(len.buffer).setUint32(0, dataLen);
  const crc = new Uint8Array(4);
  new DataView(crc.buffer).setUint32(0, crc32(body));
  const png = await previewPng(packs);
  const iend = png.length - 12; // el último bloque de un PNG siempre es IEND (12 bytes)
  return new File([png.subarray(0, iend), len, body, crc, png.subarray(iend)], 'steeky-paquete.png', { type: 'image/png' });
}

// ---------- La ventanita ----------

let current = null; // { file }

function setShare(label, enabled) {
  const b = $('#wa-share');
  b.textContent = label;
  b.disabled = !enabled;
}

function showNotes(notes) {
  const ul = $('#wa-notes');
  ul.innerHTML = '';
  notes.forEach((n) => {
    const li = document.createElement('li');
    li.textContent = n;
    ul.append(li);
  });
  ul.hidden = !notes.length;
}

// recs: los stickers que se ven en Mis stickers; name: el nombre de la carpeta.
export async function openPacks(recs, { baseId, name }, api) {
  const dlg = $('#dlg-wa');
  const token = {};
  current = token;
  $('#wa-summary').textContent = `«${name}»: ${plural(recs.length, 'sticker', 'stickers')}.`;
  showNotes([]);
  setShare('Preparando…', false);
  if (!dlg.open) dlg.showModal();
  try {
    const { packs, notes } = await buildPacks(recs, { baseId, name }, (f) => {
      if (current === token) setShare(`Preparando… ${Math.round(f * 100)} %`, false);
    });
    if (current !== token) return;
    const total = packs.reduce((s, p) => s + p.stickers.length, 0);
    if (!packs.length) {
      $('#wa-summary').textContent = `«${name}»: no hay stickers para armar un paquete.`;
      showNotes(notes.length ? notes : ['WhatsApp pide al menos 3 stickers por paquete.']);
      setShare('Compartir con Steeky Paquetes', false);
      return;
    }
    $('#wa-summary').textContent = packs.length === 1
      ? `«${name}»: ${plural(total, 'sticker', 'stickers')}, en un paquete.`
      : `«${name}»: ${plural(total, 'sticker', 'stickers')}, en ${packs.length} paquetes.`;
    if (packs.length > 1) {
      notes.unshift('WhatsApp acepta hasta 30 stickers por paquete y no mezcla quietos con animados. En la app tocás Agregar en cada paquete.');
    }
    const file = await bundleFile(packs);
    if (current !== token) return;
    if (file.size > MAX_BUNDLE) {
      showNotes([...notes, 'Son demasiados stickers para mandarlos juntos. Probá carpeta por carpeta.']);
      setShare('Compartir con Steeky Paquetes', false);
      return;
    }
    if (!canShareFiles([file])) {
      showNotes([...notes, 'Este navegador no deja compartir archivos. Probá desde Chrome en el celu.']);
      setShare('Compartir con Steeky Paquetes', false);
      return;
    }
    showNotes(notes);
    token.file = file;
    setShare(`Compartir con ${APP_NAME}`, true);
  } catch (err) {
    console.error(err);
    if (current !== token) return;
    showNotes(['No se pudieron preparar los stickers. Probá de nuevo.']);
    setShare('Compartir con Steeky Paquetes', false);
    api.toast('No se pudieron preparar los stickers.', 'error');
  }
}

export function initPacks(api) {
  const dlg = $('#dlg-wa');
  $('#wa-get').href = APK_URL;
  dlg.addEventListener('close', () => {
    current = null;
  });
  $('#wa-share').addEventListener('click', async () => {
    if (!current || !current.file) return;
    const res = await shareFiles([current.file]);
    if (res === 'ok') {
      dlg.close();
      api.toast(`Seguí en ${APP_NAME}: WhatsApp te va a preguntar si querés agregar el paquete.`);
    } else if (res === 'error') {
      api.toast(`No se pudo compartir. ¿Tenés instalada la app ${APP_NAME}?`, 'error');
    }
  });
}
