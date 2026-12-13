import {
  SIZE, FONTS, makeCanvas, ctx2d, contentInset, stickerToSrc, renderSticker, textBox,
} from './render.js';
import { removeBackground, loadRemover, floodRegion, eraseRegion, alphaBBox } from './cutout.js';
import {
  encodeWebp, encodeAnimatedWebp, toBlob, download, canShareFiles, shareFiles, pickVideoMime,
} from './export.js';
import {
  MAX_STICKER_SECONDS, isVideoFile, openVideo, closeVideo, seek, frameCanvas, drawFrame, fpsFor,
  extractFrames, audioFor, recordCanvas, framesToVideo,
} from './video.js';
import * as store from './store.js';
import * as library from './library.js';
import { isAndroid } from './whatsapp.js';
import { setNotifier } from './native.js';

const $ = (sel) => document.querySelector(sel);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const DEG = Math.PI / 180;

const OUTLINE_COLORS = [
  ['#ffffff', 'Blanco'], ['#1d1a29', 'Negro'], ['#ffd23f', 'Amarillo'],
  ['#ff3e86', 'Rosa'], ['#3ec7ff', 'Celeste'], ['#5be37d', 'Verde'],
];
const FILL_COLORS = [
  ['#ffffff', 'Blanco'], ['#1d1a29', 'Negro'], ['#ffd23f', 'Amarillo'],
  ['#ff3e86', 'Rosa'], ['#3ec7ff', 'Celeste'], ['#5be37d', 'Verde'],
];
const STROKE_COLORS = [
  ['none', 'Sin contorno'], ['#1d1a29', 'Negro'], ['#ffffff', 'Blanco'],
  ['#ff3e86', 'Rosa'], ['#ffd23f', 'Amarillo'],
];

// ---------- Estado ----------

const S = {
  src: null, // foto original (máx. 1024 px)
  mask: null, // qué se conserva (alpha)
  cut: null, // foto × máscara
  srcData: null,
  tf: { x: 256, y: 256, scale: 1, rot: 0, flip: false },
  fitScale: 1,
  shape: 'free',
  outline: { width: 0, color: '#ffffff', shadow: false }, // sin borde ni sombra: son opcionales (pestaña Borde)
  texts: [],
  sel: null,
  tab: 'move',
  tool: 'erase',
  brush: 30,
  tol: 30,
  view: { z: 1, cx: 256, cy: 256 },
  history: [],
  demo: true,
  busy: false,
  token: 0,
  cursor: null,
  format: 'static', // static | animated | sound
  vid: null, // video abierto (para animados y con sonido)
};

const textDefaults = { font: 'luckiest', fill: '#ffffff', stroke: '#1d1a29', size: 64 };

const canvas = $('#stage');
const ctx = canvas.getContext('2d');
let R = canvas.width;

// ---------- Dibujo ----------

let raf = 0;
let fastFrame = false;
function requestRender(fast = false) {
  fastFrame = raf ? fastFrame && fast : fast;
  if (!raf) {
    raf = requestAnimationFrame(() => {
      raf = 0;
      draw(fastFrame);
    });
  }
}

function displayView() {
  const k = R / SIZE;
  const v = S.tab === 'cut' ? S.view : { z: 1, cx: 256, cy: 256 };
  return { s: k * v.z, ox: (256 - v.cx * v.z) * k, oy: (256 - v.cy * v.z) * k };
}

function draw(fast) {
  const view = displayView();
  renderSticker(ctx, S, R, view, {
    mode: S.tab === 'cut' && !isLive() ? 'cut' : 'full',
    fast,
    background: S.format === 'sound' && S.vid ? S.vid.bg : null,
  });
  const dpr = R / canvas.getBoundingClientRect().width || 1;
  if (S.sel && (S.tab === 'text' || S.tab === 'move')) {
    const t = S.sel;
    const { w, h } = textBox(t);
    ctx.save();
    ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
    ctx.translate(t.x, t.y);
    ctx.rotate(t.rot);
    const lw = (1.5 * dpr) / view.s;
    ctx.lineWidth = lw * 2.5;
    ctx.strokeStyle = 'rgba(255,255,255,0.9)';
    ctx.strokeRect(-w / 2 - 6, -h / 2 - 4, w + 12, h + 8);
    ctx.setLineDash([lw * 4, lw * 3]);
    ctx.lineWidth = lw;
    ctx.strokeStyle = '#4d38f0'; // color de la marca
    ctx.strokeRect(-w / 2 - 6, -h / 2 - 4, w + 12, h + 8);
    ctx.restore();
  }
  if (S.tab === 'cut' && S.cursor && S.tool !== 'wand' && S.src && !isLive()) {
    const [x, y] = S.cursor;
    const r = S.brush / S.view.z / 2;
    ctx.save();
    ctx.setTransform(view.s, 0, 0, view.s, view.ox, view.oy);
    ctx.lineWidth = (1.5 * dpr) / view.s;
    ctx.strokeStyle = 'rgba(0,0,0,0.55)';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255,255,255,0.95)';
    ctx.beginPath();
    ctx.arc(x, y, Math.max(1, r - ctx.lineWidth), 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }
}

new ResizeObserver(() => {
  const css = canvas.getBoundingClientRect().width;
  if (!css) return;
  const r = clamp(Math.round(css * (window.devicePixelRatio || 1)), 256, 1024);
  if (r !== R) {
    R = r;
    canvas.width = canvas.height = R;
  }
  requestRender();
}).observe(canvas);

// ---------- Foto, máscara y recorte ----------

function setSource(img, { demo = false } = {}) {
  const max = 1024;
  const k = Math.min(1, max / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * k));
  const h = Math.max(1, Math.round(img.height * k));
  const src = makeCanvas(w, h);
  const sctx = ctx2d(src);
  sctx.imageSmoothingQuality = 'high';
  sctx.drawImage(img, 0, 0, w, h);
  offerCut(false);
  S.src = src;
  S.srcData = null;
  S.mask = makeCanvas(w, h);
  const m = ctx2d(S.mask);
  m.fillStyle = '#fff';
  m.fillRect(0, 0, w, h);
  S.cut = makeCanvas(w, h);
  S.history = [];
  S.demo = demo;
  S.token++;
  S.tf.flip = false;
  S.view = { z: 1, cx: 256, cy: 256 };
  rebuildCut();
  fitToContent();
  $('#demo-badge').hidden = !demo;
  syncCutPanel();
  syncZoomReset();
}

function rebuildCut() {
  if (!S.mask) return;
  const c = ctx2d(S.cut);
  c.globalCompositeOperation = 'copy';
  c.drawImage(S.src, 0, 0);
  c.globalCompositeOperation = 'destination-in';
  c.drawImage(S.mask, 0, 0);
  c.globalCompositeOperation = 'source-over';
}

function fitToContent() {
  if (!S.cut) return;
  let bb = alphaBBox(S.cut) || { x: 0, y: 0, w: S.cut.width, h: S.cut.height };
  // Video sin fondo: que entre lo que aparece en todos los cuadros, no solo en el primero.
  if (isLive() && S.vid.processed) {
    const boxes = S.vid.processed.cut.map(alphaBBox).filter(Boolean);
    if (boxes.length) {
      const x0 = Math.min(...boxes.map((b) => b.x));
      const y0 = Math.min(...boxes.map((b) => b.y));
      const x1 = Math.max(...boxes.map((b) => b.x + b.w));
      const y1 = Math.max(...boxes.map((b) => b.y + b.h));
      bb = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
  }
  const avail = SIZE - 2 * contentInset(S);
  const sc = S.shape === 'free'
    ? Math.min(avail / bb.w, avail / bb.h)
    : Math.max(avail / bb.w, avail / bb.h);
  const cx = bb.x + bb.w / 2 - S.src.width / 2;
  const cy = bb.y + bb.h / 2 - S.src.height / 2;
  S.fitScale = sc;
  S.tf.scale = sc;
  S.tf.rot = 0;
  S.tf.x = 256 - cx * sc * (S.tf.flip ? -1 : 1);
  S.tf.y = 256 - cy * sc;
  syncMovePanel();
  requestRender();
}

function pushHistory() {
  if (!S.mask) return;
  const c = makeCanvas(S.mask.width, S.mask.height);
  ctx2d(c).drawImage(S.mask, 0, 0);
  S.history.push({ mask: c, tf: { ...S.tf }, fitScale: S.fitScale });
  if (S.history.length > 12) S.history.shift();
  syncUndo();
}

function undo() {
  const h = S.history.pop();
  if (!h || !S.mask) return;
  const m = ctx2d(S.mask);
  m.globalCompositeOperation = 'copy';
  m.drawImage(h.mask, 0, 0);
  m.globalCompositeOperation = 'source-over';
  S.tf = h.tf;
  S.fitScale = h.fitScale;
  rebuildCut();
  syncMovePanel();
  syncUndo();
  requestRender();
}

function paintStroke(a, b) {
  if (!S.mask) return;
  const [ax, ay] = stickerToSrc(S, a[0], a[1]);
  const [bx, by] = stickerToSrc(S, b[0], b[1]);
  const lw = S.brush / S.view.z / S.tf.scale;
  const m = ctx2d(S.mask);
  m.save();
  m.globalCompositeOperation = S.tool === 'erase' ? 'destination-out' : 'source-over';
  m.strokeStyle = '#fff';
  m.fillStyle = '#fff';
  m.lineCap = 'round';
  m.lineJoin = 'round';
  m.lineWidth = lw;
  m.beginPath();
  m.moveTo(ax, ay);
  m.lineTo(bx, by);
  m.stroke();
  m.beginPath();
  m.arc(bx, by, lw / 2, 0, Math.PI * 2);
  m.fill();
  m.restore();
  rebuildCut();
  requestRender(true);
}

function wandAt(p) {
  if (!S.mask) return;
  const [fx, fy] = stickerToSrc(S, p[0], p[1]);
  const x = Math.floor(fx), y = Math.floor(fy);
  const w = S.src.width, h = S.src.height;
  if (x < 0 || y < 0 || x >= w || y >= h) return;
  if (!S.srcData) S.srcData = ctx2d(S.src).getImageData(0, 0, w, h).data;
  pushHistory();
  const seen = floodRegion(S.srcData, w, h, x, y, S.tol * 2.2);
  eraseRegion(S.mask, seen);
  rebuildCut();
  requestRender();
}

function downloadMessage(pct) {
  return `Bajando el recortador (solo la primera vez)… ${Math.round(pct * 100)} %`;
}

async function runAuto() {
  offerCut(false);
  if (!S.src || !S.mask || S.busy) return;
  const token = S.token;
  setBusy('Preparando el recortador…', 0);
  try {
    const bmp = await removeBackground(S.src, ({ phase, pct }) => {
      if (token !== S.token) return;
      if (phase === 'download') setBusy(downloadMessage(pct), pct);
      else setBusy('Quitando el fondo…', null);
    });
    if (token !== S.token) return;
    pushHistory();
    const m = ctx2d(S.mask);
    m.globalCompositeOperation = 'copy';
    m.drawImage(bmp, 0, 0, S.mask.width, S.mask.height);
    m.globalCompositeOperation = 'source-over';
    bmp.close?.();
    firmAlpha(S.mask);
    rebuildCut();
    if (!alphaBBox(S.cut)) {
      undo();
      toast('No encontré nada para recortar en esta foto. Probá con la goma o la varita.', 'error');
    } else {
      fitToContent();
      toast('Fondo quitado. Si algo quedó de más o de menos, retocalo con la goma.');
    }
  } catch (err) {
    console.error(err);
    if (token === S.token) {
      toast('No pude quitar el fondo automáticamente (¿estás sin internet?). Podés recortar a mano con la goma o la varita.', 'error');
    }
  } finally {
    if (token === S.token) setBusy(null);
  }
}

// La IA deja a veces una bruma casi invisible en el fondo y bordes muy lavados:
// se limpia lo casi transparente y se afirma lo casi opaco.
function firmAlpha(canvas) {
  const m = ctx2d(canvas);
  const img = m.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 3; i < d.length; i += 4) {
    const a = d[i];
    d[i] = a < 28 ? 0 : a > 228 ? 255 : Math.round(((a - 28) * 255) / 200);
  }
  m.putImageData(img, 0, 0);
}

let busyCancel = null;
function setBusy(text, pct, onCancel = null) {
  const el = $('#busy');
  if (text == null) {
    S.busy = false;
    busyCancel = null;
    el.hidden = true;
    return;
  }
  S.busy = true;
  el.hidden = false;
  $('#busy-text').textContent = text;
  const wrap = $('#busy-bar-wrap');
  wrap.hidden = pct == null;
  if (pct != null) $('#busy-bar').style.width = `${Math.round(pct * 100)}%`;
  busyCancel = onCancel;
  $('#busy-cancel').hidden = !onCancel;
}
$('#busy-cancel').addEventListener('click', () => {
  if (busyCancel) busyCancel();
  $('#busy-cancel').hidden = true;
  $('#busy-text').textContent = 'Cancelando…';
});

// ¿La imagen ya viene sin fondo? (un PNG recortado, un sticker): entonces no hace falta la IA.
function hasTransparency(canvas) {
  const c = makeCanvas(64);
  const x = ctx2d(c, true);
  x.drawImage(canvas, 0, 0, 64, 64);
  const d = x.getImageData(0, 0, 64, 64).data;
  let clear = 0;
  for (let i = 3; i < d.length; i += 4) if (d[i] < 200) clear++;
  return clear > 64 * 64 * 0.02;
}

async function loadFile(file, { auto = true } = {}) {
  if (!file) return;
  if (isVideoFile(file)) {
    loadVideo(file);
    return;
  }
  if (file.type && !file.type.startsWith('image/')) {
    toast('Ese archivo no es una foto ni un video.', 'error');
    return;
  }
  let img;
  try {
    img = await createImageBitmap(file);
  } catch {
    try {
      const url = URL.createObjectURL(file);
      img = new Image();
      img.src = url;
      await img.decode();
      URL.revokeObjectURL(url);
    } catch {
      toast('No pude abrir esa imagen. Probá con otra foto.', 'error');
      return;
    }
  }
  dropVideo();
  if (S.demo) {
    S.texts = [];
    S.sel = null;
    syncTextPanel();
  }
  S.shape = 'free';
  S.format = 'static';
  setSource(img);
  img.close?.();
  syncFormatUI();
  if (!auto) return;
  if (hasTransparency(S.src)) {
    toast('Esta imagen ya viene sin fondo, así que no hace falta recortarla.');
  } else {
    offerCut();
  }
}

// ---------- ¿Le quitamos el fondo? ----------
// La foto queda entera y vos elegís: quitar el fondo con la IA, dejarla así,
// o recortarla a mano (goma, varita) o con una forma (círculo, cuadrado, corazón).

function offerCut(show = true) {
  $('#cut-offer').hidden = !show;
}
$('#offer-auto').addEventListener('click', runAuto);
$('#offer-keep').addEventListener('click', () => offerCut(false));
$('#offer-more').addEventListener('click', () => {
  offerCut(false);
  setTab('cut');
  const panel = $('.panel');
  if (panel.getBoundingClientRect().top > innerHeight * 0.6) panel.scrollIntoView({ behavior: 'smooth', block: 'start' });
});

// ---------- Video: los tres formatos ----------
// Estático: un cuadro del video, con todas las herramientas de foto.
// Animado: WebP animado (hasta 10 s y 500 KB), sin sonido.
// Con sonido: video corto para terminar en el editor de stickers de WhatsApp, que es el único que agrega sonido.

const FORMAT_HINTS = {
  static: 'Imagen WebP de 512 × 512, como siempre.',
  animated: 'Sticker animado: WebP de hasta 10 s y 500 KB, sin sonido.',
  sound: 'Video corto con su sonido, para terminarlo en WhatsApp (Crear sticker → elegís el video → botón de sonido).',
};
const VIDEO_BACKGROUNDS = [['#ffffff', 'Blanco'], ['#1d1a29', 'Negro'], ['#ffd23f', 'Amarillo'], ['#ff3e86', 'Rosa'], ['#5be37d', 'Verde']];

function isLive() {
  return !!S.vid && S.format !== 'static';
}

function dropVideo() {
  stopVideoLoop();
  closeVideo(S.vid);
  S.vid = null;
  syncVideoBar();
}

async function loadVideo(file) {
  if (S.busy) return;
  let v;
  try {
    v = await openVideo(file);
  } catch (err) {
    console.error(err);
    toast('No pude abrir ese video. Probá con otro (MP4 anda en todos lados).', 'error');
    return;
  }
  if (!v.width || !v.duration) {
    closeVideo(v);
    toast('Ese video no tiene imagen o no se pudo leer.', 'error');
    return;
  }
  dropVideo();
  if (S.demo) {
    S.texts = [];
    S.sel = null;
    syncTextPanel();
  }
  S.demo = false;
  $('#demo-badge').hidden = true;
  S.shape = 'free';
  S.vid = {
    ...v,
    start: 0,
    length: Math.min(3, v.duration),
    frame: frameCanvas(v),
    playing: true,
    listen: false,
    bg: '#ffffff',
    processed: null,
    busy: false,
  };
  drawFrame(S.vid, S.vid.frame);
  S.format = 'animated';
  enterLive();
  syncFormatUI();
  toast(v.duration > MAX_STICKER_SECONDS
    ? `El video dura ${secs(v.duration)} s: elegí el tramo (hasta ${MAX_STICKER_SECONDS} s) con «Desde» y «Duración».`
    : 'Video listo. Elegí el formato y el tramo que querés.');
}

function enterLive({ fit = true } = {}) {
  const v = S.vid;
  S.src = v.processed ? v.processed.raw[0] : v.frame;
  S.cut = v.processed ? v.processed.cut[0] : v.frame;
  S.mask = null;
  S.srcData = null;
  S.history = [];
  S.token++;
  S.view = { z: 1, cx: 256, cy: 256 };
  offerCut(false);
  if (fit) fitToContent();
  else requestRender();
  syncCutPanel();
  syncVideoBar();
  syncZoomReset();
  playVideo();
}

async function takeStill() {
  const v = S.vid;
  pauseVideo();
  await seek(v.el, v.start);
  const c = frameCanvas(v, 1024);
  drawFrame(v, c);
  setSource(c);
  syncVideoBar();
  if (!hasTransparency(c)) offerCut();
}

function setFormat(fmt) {
  if (S.busy) return;
  if (!S.vid && fmt !== 'static') {
    toast('Para un sticker animado o con sonido, elegí un video con «Elegir foto o video».');
    syncFormatUI();
    return;
  }
  if (fmt === S.format) return;
  const wasLive = isLive();
  S.format = fmt;
  if (S.vid) {
    if (fmt === 'static') takeStill();
    else if (!wasLive) enterLive();
  }
  if (fmt !== 'sound' && S.vid && S.vid.listen) setListen(false);
  syncFormatUI();
  syncVideoBar();
  syncCutPanel();
  requestRender();
}

function syncFormatUI() {
  setRadio($('#format-seg'), 'format', S.format);
  $('#format-seg').querySelectorAll('[data-format]').forEach((b) => {
    b.classList.toggle('is-off', !S.vid && b.dataset.format !== 'static');
  });
  $('#format-hint').textContent = !S.vid && S.format === 'static'
    ? `${FORMAT_HINTS.static} Para animados o con sonido, elegí un video.`
    : FORMAT_HINTS[S.format];
  $('#btn-save').lastChild.textContent = S.format === 'animated' ? ' Guardar sticker animado'
    : S.format === 'sound' ? ' Guardar video con sonido' : ' Guardar sticker';
}

const secs = (s) => s.toFixed(1).replace('.', ',');

function syncVideoBar() {
  const v = S.vid;
  $('#vbar').hidden = !v;
  if (!v) return;
  const live = isLive();
  const maxStart = Math.max(0, v.duration - (live ? 0.3 : 0.05));
  v.start = clamp(v.start, 0, maxStart);
  v.length = clamp(v.length, 0.3, Math.min(MAX_STICKER_SECONDS, v.duration - v.start));
  const start = $('#v-start');
  start.max = String(Math.round(maxStart * 10));
  start.value = String(Math.round(v.start * 10));
  $('#v-start-label').textContent = live ? 'Desde' : 'Cuadro';
  $('#v-start-out').textContent = `${secs(v.start)} s`;
  const len = $('#v-len');
  len.max = String(Math.max(3, Math.round(Math.min(MAX_STICKER_SECONDS, v.duration - v.start) * 10)));
  len.value = String(Math.round(v.length * 10));
  $('#v-len-out').textContent = `${secs(v.length)} s`;
  $('#v-len-field').hidden = !live;
  $('#v-play').hidden = !live;
  $('#v-sound-opts').hidden = S.format !== 'sound';
  $('#v-listen').checked = v.listen;
  markSwatch($('#v-bg'), v.bg);
  syncPlayBtn();
}

function syncPlayBtn() {
  const playing = !!(S.vid && S.vid.playing);
  const b = $('#v-play');
  b.setAttribute('aria-label', playing ? 'Pausar' : 'Reproducir');
  b.dataset.state = playing ? 'playing' : 'paused';
}

let vRaf = 0;
function stopVideoLoop() {
  cancelAnimationFrame(vRaf);
  vRaf = 0;
}

function playVideo() {
  const v = S.vid;
  if (!v || !isLive()) return;
  v.playing = true;
  v.t0 = performance.now();
  if (!v.processed) {
    if (v.el.currentTime < v.start || v.el.currentTime >= v.start + v.length) v.el.currentTime = v.start;
    v.el.play().catch(() => {});
  }
  if (!vRaf) vRaf = requestAnimationFrame(videoTick);
  syncPlayBtn();
}

function pauseVideo() {
  const v = S.vid;
  if (!v) return;
  v.playing = false;
  v.el.pause();
  syncPlayBtn();
}

function videoTick(now) {
  vRaf = 0;
  const v = S.vid;
  if (!v || !isLive() || v.busy) return;
  if (v.playing) {
    if (v.processed) {
      const p = v.processed;
      const i = Math.floor(((now - v.t0) / 1000) * p.fps) % p.cut.length;
      S.src = p.raw[i];
      S.cut = p.cut[i];
    } else {
      const el = v.el;
      if (el.ended || el.currentTime >= v.start + v.length || el.currentTime < v.start - 0.3) {
        el.currentTime = v.start;
        if (el.paused) el.play().catch(() => {});
      }
      drawFrame(v, v.frame);
    }
    requestRender(true);
  }
  vRaf = requestAnimationFrame(videoTick);
}

function setListen(on) {
  const v = S.vid;
  if (!v) return;
  v.listen = on;
  if (on) {
    const audio = audioFor(v);
    if (audio) {
      audio.ac.resume();
      audio.speaker.gain.value = 1;
    }
    v.el.muted = false;
  } else {
    if (v.audio) v.audio.speaker.gain.value = 0;
    v.el.muted = true;
  }
  $('#v-listen').checked = on;
}

function invalidateProcessed() {
  const v = S.vid;
  if (!v || !v.processed) return;
  v.processed = null;
  S.src = v.frame;
  S.cut = v.frame;
  syncCutPanel();
  toast('Cambiaste el tramo: si querés el video sin fondo, volvé a tocar «Quitar el fondo de cada cuadro».');
}

$('#format-seg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-format]');
  if (b) setFormat(b.dataset.format);
});
$('#v-play').addEventListener('click', () => {
  if (!S.vid) return;
  if (S.vid.playing) pauseVideo();
  else playVideo();
});
$('#v-start').addEventListener('input', async (e) => {
  const v = S.vid;
  if (!v) return;
  v.start = +e.target.value / 10;
  syncVideoBar();
  if (!isLive()) return; // en Estático se toma el cuadro al soltar
  invalidateProcessed();
  if (!v.playing) {
    await seek(v.el, v.start);
    drawFrame(v, v.frame);
    requestRender();
  } else {
    v.el.currentTime = v.start;
  }
});
$('#v-start').addEventListener('change', () => {
  if (S.vid && !isLive()) takeStill();
});
$('#v-len').addEventListener('input', (e) => {
  const v = S.vid;
  if (!v) return;
  v.length = +e.target.value / 10;
  syncVideoBar();
  invalidateProcessed();
});
$('#v-listen').addEventListener('change', (e) => setListen(e.target.checked));

async function processVideo() {
  const v = S.vid;
  if (!v || S.busy || !isLive()) return;
  pauseVideo();
  v.busy = true;
  let cancelled = false;
  const cancel = () => { cancelled = true; };
  const fps = fpsFor(v.length);
  try {
    setBusy('Preparando los cuadros…', 0, cancel);
    await loadRemover();
    const raw = await extractFrames(v, {
      start: v.start, length: v.length, fps, max: 512,
      onProgress: (p) => setBusy('Preparando los cuadros…', p, cancel),
      cancelled: () => cancelled,
    });
    if (!raw) return;
    const cut = [];
    const t0 = performance.now();
    for (let i = 0; i < raw.length; i++) {
      if (cancelled) return;
      const left = i ? Math.round((((performance.now() - t0) / i) * (raw.length - i)) / 1000) : null;
      setBusy(`Quitando el fondo: cuadro ${i + 1} de ${raw.length}${left != null ? ` (faltan unos ${left} s)` : ''}`, i / raw.length, cancel);
      const bmp = await removeBackground(raw[i], ({ phase, pct }) => {
        if (phase === 'download') setBusy(downloadMessage(pct), pct, cancel);
      });
      const m = makeCanvas(raw[i].width, raw[i].height);
      ctx2d(m).drawImage(bmp, 0, 0, m.width, m.height);
      bmp.close?.();
      firmAlpha(m);
      const c = makeCanvas(raw[i].width, raw[i].height);
      const x = ctx2d(c);
      x.drawImage(raw[i], 0, 0);
      x.globalCompositeOperation = 'destination-in';
      x.drawImage(m, 0, 0);
      cut.push(c);
    }
    v.processed = { raw, cut, fps };
    toast('Listo: le saqué el fondo a todos los cuadros.');
  } catch (err) {
    console.error(err);
    toast('No pude quitar el fondo del video (¿estás sin internet?).', 'error');
  } finally {
    v.busy = false;
    setBusy(null);
    if (cancelled) toast('Cancelado: el video quedó como estaba.');
    if (S.vid === v && isLive()) enterLive({ fit: !!v.processed });
  }
}

$('#btn-auto-video').addEventListener('click', processVideo);
$('#btn-video-original').addEventListener('click', () => {
  const v = S.vid;
  if (!v || !v.processed) return;
  v.processed = null;
  enterLive();
});

// ---------- Textos ----------

function newText() {
  const n = S.texts.length;
  const y = n === 0 ? 440 : n === 1 ? 72 : 256;
  return { text: '', font: textDefaults.font, fill: textDefaults.fill, stroke: textDefaults.stroke, size: textDefaults.size, x: 256, y, rot: 0 };
}

function hitText(p) {
  for (let i = S.texts.length - 1; i >= 0; i--) {
    const t = S.texts[i];
    if (!t.text) continue;
    const { w, h } = textBox(t);
    const dx = p[0] - t.x, dy = p[1] - t.y;
    const c = Math.cos(-t.rot), s = Math.sin(-t.rot);
    const lx = dx * c - dy * s, ly = dx * s + dy * c;
    if (Math.abs(lx) <= w / 2 + 10 && Math.abs(ly) <= h / 2 + 10) return t;
  }
  return null;
}

function selectText(t) {
  S.sel = t;
  syncTextPanel();
  requestRender();
}

function removeEmptyTexts() {
  S.texts = S.texts.filter((t) => t.text.trim() || t === S.sel);
}

const fontPromises = new Map();
function ensureFont(key) {
  if (!fontPromises.has(key)) {
    const p = document.fonts ? document.fonts.load(`64px ${FONTS[key].css}`, '¡Hola!').catch(() => {}) : Promise.resolve();
    fontPromises.set(key, p);
  }
  return fontPromises.get(key);
}

// ---------- Pantalla: gestos ----------

const pts = new Map();
let g = null;

function toSticker(clientX, clientY, view = displayView()) {
  const r = canvas.getBoundingClientRect();
  const px = ((clientX - r.left) / r.width) * R;
  const py = ((clientY - r.top) / r.height) * R;
  return [(px - view.ox) / view.s, (py - view.oy) / view.s];
}

function pinchInfo() {
  const [a, b] = [...pts.values()];
  return {
    d: Math.max(1, Math.hypot(b.x - a.x, b.y - a.y)),
    ang: Math.atan2(b.y - a.y, b.x - a.x),
    mx: (a.x + b.x) / 2,
    my: (a.y + b.y) / 2,
  };
}

canvas.addEventListener('pointerdown', (e) => {
  if (S.busy || !S.src) return;
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  canvas.setPointerCapture(e.pointerId);
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pts.size === 1) beginSingle(e);
  else if (pts.size === 2) beginPinch();
});

canvas.addEventListener('pointermove', (e) => {
  if (S.tab === 'cut' && (e.pointerType === 'mouse' || pts.has(e.pointerId))) {
    S.cursor = toSticker(e.clientX, e.clientY);
    if (!g) requestRender(true);
  }
  if (!pts.has(e.pointerId)) return;
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!g) return;
  if (g.type === 'pinch') movePinch();
  else moveSingle(e);
});

function endPointer(e) {
  if (!pts.has(e.pointerId)) return;
  pts.delete(e.pointerId);
  if (g && g.type === 'pinch') {
    if (pts.size < 2) g = { type: 'none' };
  } else if (g) {
    finishSingle(e);
    g = { type: 'none' };
  }
  if (pts.size === 0) {
    g = null;
    if (e.pointerType !== 'mouse') S.cursor = null;
    syncMovePanel();
    syncTextPanel();
  }
  requestRender(false);
}
canvas.addEventListener('pointerup', endPointer);
canvas.addEventListener('pointercancel', endPointer);
canvas.addEventListener('pointerleave', (e) => {
  if (e.pointerType === 'mouse' && !pts.size) {
    S.cursor = null;
    requestRender();
  }
});

function beginSingle(e) {
  const p = toSticker(e.clientX, e.clientY);
  if (S.tab === 'cut') {
    if (isLive()) {
      // En video no hay goma: el fondo se quita cuadro por cuadro con el botón.
      g = { type: 'none' };
      return;
    }
    offerCut(false);
    if (S.tool === 'wand') {
      g = { type: 'tap', p, x: e.clientX, y: e.clientY };
      return;
    }
    pushHistory();
    g = { type: 'paint', last: p, stroke: true };
    S.cursor = p;
    paintStroke(p, p);
    return;
  }
  const hit = hitText(p);
  if (hit) {
    selectText(hit);
    g = { type: 'drag-text', t: hit, last: p };
    return;
  }
  if (S.tab === 'text') {
    if (S.sel) selectText(null);
    g = { type: 'none' };
    return;
  }
  if (S.sel) selectText(null);
  g = { type: 'drag-subject', last: p };
}

function moveSingle(e) {
  const p = toSticker(e.clientX, e.clientY);
  if (g.type === 'paint') {
    paintStroke(g.last, p);
    g.last = p;
  } else if (g.type === 'drag-text') {
    g.t.x += p[0] - g.last[0];
    g.t.y += p[1] - g.last[1];
    g.last = p;
    requestRender(true);
  } else if (g.type === 'drag-subject') {
    S.tf.x += p[0] - g.last[0];
    S.tf.y += p[1] - g.last[1];
    g.last = p;
    requestRender(true);
  }
}

function finishSingle(e) {
  if (g.type === 'tap' && Math.hypot(e.clientX - g.x, e.clientY - g.y) < 10) wandAt(g.p);
}

function beginPinch() {
  // Un trazo empezado con el primer dedo se deshace: eran dos dedos para hacer zoom.
  if (g && g.type === 'paint') undo();
  const info = pinchInfo();
  let target = 'subject';
  if (S.tab === 'cut') target = 'view';
  else if (g && g.type === 'drag-text') target = g.t;
  else if (S.tab === 'text') target = S.sel || 'none';
  const view0 = { ...S.view };
  g = {
    type: 'pinch',
    target,
    info,
    view0,
    tf0: { ...S.tf },
    t0: typeof target === 'object' ? { ...target } : null,
    anchor: toSticker(info.mx, info.my),
  };
}

function movePinch() {
  const i = pinchInfo();
  const ratio = i.d / g.info.d;
  const dAng = i.ang - g.info.ang;
  if (g.target === 'none') return;
  if (g.target === 'view') {
    const z = clamp(g.view0.z * ratio, 1, 8);
    const r = canvas.getBoundingClientRect();
    const mx = ((i.mx - r.left) / r.width) * SIZE;
    const my = ((i.my - r.top) / r.height) * SIZE;
    S.view.z = z;
    S.view.cx = g.anchor[0] - (mx - 256) / z;
    S.view.cy = g.anchor[1] - (my - 256) / z;
    clampView();
    syncZoomReset();
    requestRender(true);
    return;
  }
  const m1 = toSticker(i.mx, i.my);
  const m0 = g.anchor;
  const cos = Math.cos(dAng), sin = Math.sin(dAng);
  if (g.target === 'subject') {
    const scale = clamp(g.tf0.scale * ratio, S.fitScale * 0.08, S.fitScale * 6);
    const k = scale / g.tf0.scale;
    const cx = g.tf0.x - m0[0], cy = g.tf0.y - m0[1];
    S.tf.scale = scale;
    S.tf.rot = g.tf0.rot + dAng;
    S.tf.x = m1[0] + k * (cx * cos - cy * sin);
    S.tf.y = m1[1] + k * (cx * sin + cy * cos);
  } else {
    const t = g.target;
    const size = clamp(g.t0.size * ratio, 12, 260);
    const k = size / g.t0.size;
    const cx = g.t0.x - m0[0], cy = g.t0.y - m0[1];
    t.size = size;
    t.rot = g.t0.rot + dAng;
    t.x = m1[0] + k * (cx * cos - cy * sin);
    t.y = m1[1] + k * (cx * sin + cy * cos);
  }
  requestRender(true);
}

function clampView() {
  const half = 256 / S.view.z;
  S.view.cx = clamp(S.view.cx, half, SIZE - half);
  S.view.cy = clamp(S.view.cy, half, SIZE - half);
}

let wheelTimer = 0;
canvas.addEventListener('wheel', (e) => {
  if (!S.src || S.busy) return;
  e.preventDefault();
  const f = Math.exp(-e.deltaY * 0.0015);
  const p = toSticker(e.clientX, e.clientY);
  if (S.tab === 'cut') {
    const z = clamp(S.view.z * f, 1, 8);
    const r = canvas.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * SIZE;
    const my = ((e.clientY - r.top) / r.height) * SIZE;
    S.view.z = z;
    S.view.cx = p[0] - (mx - 256) / z;
    S.view.cy = p[1] - (my - 256) / z;
    clampView();
    S.cursor = toSticker(e.clientX, e.clientY);
    syncZoomReset();
  } else if (S.tab === 'text' && S.sel) {
    S.sel.size = clamp(S.sel.size * f, 12, 260);
  } else {
    const scale = clamp(S.tf.scale * f, S.fitScale * 0.08, S.fitScale * 6);
    const k = scale / S.tf.scale;
    S.tf.x = p[0] + (S.tf.x - p[0]) * k;
    S.tf.y = p[1] + (S.tf.y - p[1]) * k;
    S.tf.scale = scale;
  }
  requestRender(true);
  clearTimeout(wheelTimer);
  wheelTimer = setTimeout(() => {
    syncMovePanel();
    syncTextPanel();
    requestRender();
  }, 160);
}, { passive: false });

// ---------- Paneles ----------

function setTab(tab) {
  S.tab = tab;
  document.querySelectorAll('[role="tab"]').forEach((b) => {
    const on = b.dataset.tab === tab;
    b.setAttribute('aria-selected', String(on));
    b.tabIndex = on ? 0 : -1;
  });
  document.querySelectorAll('.tabpanel').forEach((p) => {
    p.hidden = p.id !== `panel-${tab}`;
  });
  $('#stage-box').dataset.tab = tab;
  $('#stage-box').dataset.tool = S.tool;
  if (tab !== 'cut') S.cursor = null;
  syncZoomReset();
  requestRender();
}

document.querySelectorAll('[role="tab"]').forEach((b, i, all) => {
  b.addEventListener('click', () => setTab(b.dataset.tab));
  b.addEventListener('keydown', (e) => {
    const d = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!d) return;
    const next = all[(i + d + all.length) % all.length];
    next.focus();
    setTab(next.dataset.tab);
  });
});

function syncZoomReset() {
  $('#zoom-reset').hidden = !(S.tab === 'cut' && S.view.z > 1.01);
}
$('#zoom-reset').addEventListener('click', () => {
  S.view = { z: 1, cx: 256, cy: 256 };
  syncZoomReset();
  requestRender();
});

// Recortar
function setRadio(group, attr, value) {
  group.querySelectorAll('[role="radio"]').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset[attr] === value));
  });
}
function syncUndo() {
  $('#btn-undo').disabled = S.history.length === 0;
}
function syncCutPanel() {
  setRadio($('#tool-seg'), 'tool', S.tool);
  setRadio($('#shape-seg'), 'shape', S.shape);
  $('#field-brush').hidden = S.tool === 'wand';
  $('#field-tol').hidden = S.tool !== 'wand';
  $('#brush').value = S.brush;
  $('#brush-out').textContent = `${S.brush}`;
  $('#tol').value = S.tol;
  $('#tol-out').textContent = `${S.tol}`;
  $('#cut-hint').textContent = S.tool === 'wand'
    ? 'Tocá una parte del fondo y se borra todo lo que tenga un color parecido. Ideal para fondos lisos.'
    : S.tool === 'restore'
      ? 'Pasá el dedo por lo que se borró de más para recuperarlo.'
      : 'Pasá el dedo por lo que sobra. Lo borrado queda transparentado para que lo veas. Con dos dedos (o la ruedita) hacés zoom.';
  const live = isLive();
  document.querySelectorAll('#panel-cut .photo-only').forEach((el) => { el.hidden = live; });
  $('#cut-video-row').hidden = !live;
  if (live) {
    const done = !!S.vid.processed;
    $('#btn-auto-video').textContent = done ? 'Fondo quitado en todos los cuadros' : 'Quitar el fondo de cada cuadro';
    $('#btn-auto-video').disabled = done;
    $('#btn-video-original').hidden = !done;
    $('#cut-hint').textContent = done
      ? 'Listo: el sticker se mueve sin fondo. Si cambiás el tramo, hay que volver a quitarlo.'
      : `La IA recorta cada cuadro: tarda un par de segundos por cuadro (unos ${Math.round(S.vid.length * fpsFor(S.vid.length))} cuadros en este tramo). También podés usar una forma, que es instantáneo.`;
  }
  $('#stage-box').dataset.tool = live ? 'video' : S.tool;
  syncUndo();
}

$('#tool-seg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tool]');
  if (!b) return;
  S.tool = b.dataset.tool;
  syncCutPanel();
  requestRender();
});
$('#shape-seg').addEventListener('click', (e) => {
  const b = e.target.closest('[data-shape]');
  if (!b) return;
  S.shape = b.dataset.shape;
  if (S.shape !== 'free') offerCut(false);
  syncCutPanel();
  fitToContent();
});
$('#brush').addEventListener('input', (e) => {
  S.brush = +e.target.value;
  $('#brush-out').textContent = `${S.brush}`;
  if (!S.cursor) S.cursor = [S.view.cx, S.view.cy];
  requestRender(true);
});
$('#tol').addEventListener('input', (e) => {
  S.tol = +e.target.value;
  $('#tol-out').textContent = `${S.tol}`;
});
$('#btn-auto').addEventListener('click', runAuto);
$('#btn-reset-mask').addEventListener('click', () => {
  if (!S.mask) return;
  pushHistory();
  const m = ctx2d(S.mask);
  m.globalCompositeOperation = 'source-over';
  m.fillStyle = '#fff';
  m.fillRect(0, 0, S.mask.width, S.mask.height);
  rebuildCut();
  fitToContent();
});
$('#btn-undo').addEventListener('click', undo);

// Ajustar
function syncMovePanel() {
  const pct = Math.round((S.tf.scale / S.fitScale) * 100);
  let deg = Math.round(S.tf.rot / DEG) % 360;
  if (deg > 180) deg -= 360;
  if (deg < -180) deg += 360;
  $('#scale').value = pct;
  $('#scale-out').textContent = `${pct} %`;
  $('#rot').value = deg;
  $('#rot-out').textContent = `${deg}°`;
}
$('#scale').addEventListener('input', (e) => {
  S.tf.scale = (S.fitScale * +e.target.value) / 100;
  $('#scale-out').textContent = `${e.target.value} %`;
  requestRender(true);
});
$('#rot').addEventListener('input', (e) => {
  S.tf.rot = +e.target.value * DEG;
  $('#rot-out').textContent = `${e.target.value}°`;
  requestRender(true);
});
['#scale', '#rot', '#ow', '#tsize', '#ttilt'].forEach((id) => $(id).addEventListener('change', () => requestRender()));
$('#btn-fit').addEventListener('click', fitToContent);
$('#btn-flip').addEventListener('click', () => {
  S.tf.flip = !S.tf.flip;
  requestRender();
});

// Borde
function makeSwatches(container, colors, onPick, { custom = false } = {}) {
  container.innerHTML = '';
  for (const [value, name] of colors) {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('role', 'radio');
    b.className = value === 'none' ? 'swatch swatch-none' : 'swatch';
    b.dataset.value = value;
    b.title = name;
    b.setAttribute('aria-label', name);
    if (value !== 'none') b.style.setProperty('--c', value);
    b.addEventListener('click', () => onPick(value));
    container.append(b);
  }
  if (custom) {
    const label = document.createElement('label');
    label.className = 'swatch swatch-custom';
    label.title = 'Otro color';
    const input = document.createElement('input');
    input.type = 'color';
    input.value = '#7b5cff';
    input.setAttribute('aria-label', 'Elegir otro color');
    input.addEventListener('input', () => onPick(input.value));
    label.append(input);
    container.append(label);
  }
}
function markSwatch(container, value) {
  let found = false;
  container.querySelectorAll('.swatch[data-value]').forEach((b) => {
    const on = b.dataset.value.toLowerCase() === String(value).toLowerCase();
    found ||= on;
    b.setAttribute('aria-checked', String(on));
  });
  const custom = container.querySelector('.swatch-custom');
  if (custom) {
    custom.classList.toggle('is-on', !found);
    if (!found) custom.style.setProperty('--c', value);
  }
}

function syncBorderPanel() {
  $('#ow').value = S.outline.width;
  $('#ow-out').textContent = S.outline.width ? `${S.outline.width} px` : 'sin borde';
  markSwatch($('#ow-colors'), S.outline.color);
  $('#shadow').checked = S.outline.shadow;
}
makeSwatches($('#ow-colors'), OUTLINE_COLORS, (v) => {
  S.outline.color = v;
  syncBorderPanel();
  requestRender();
}, { custom: true });
$('#ow').addEventListener('input', (e) => {
  S.outline.width = +e.target.value;
  syncBorderPanel();
  requestRender(true);
});
$('#shadow').addEventListener('change', (e) => {
  S.outline.shadow = e.target.checked;
  requestRender();
});

// Texto
const fontList = $('#font-list');
for (const [key, f] of Object.entries(FONTS)) {
  const b = document.createElement('button');
  b.type = 'button';
  b.setAttribute('role', 'radio');
  b.className = 'font-chip';
  b.dataset.font = key;
  b.style.fontFamily = f.css;
  b.textContent = 'Hola';
  b.title = f.label;
  b.setAttribute('aria-label', f.label);
  b.addEventListener('click', () => {
    textDefaults.font = key;
    if (S.sel) S.sel.font = key;
    syncTextPanel();
    ensureFont(key).then(() => requestRender());
    requestRender();
  });
  fontList.append(b);
}
makeSwatches($('#fill-colors'), FILL_COLORS, (v) => {
  textDefaults.fill = v;
  if (S.sel) S.sel.fill = v;
  syncTextPanel();
  requestRender();
}, { custom: true });
makeSwatches($('#stroke-colors'), STROKE_COLORS, (v) => {
  textDefaults.stroke = v;
  if (S.sel) S.sel.stroke = v;
  syncTextPanel();
  requestRender();
});

function syncTextPanel() {
  const t = S.sel;
  const style = t || textDefaults;
  const txt = $('#txt');
  if (document.activeElement !== txt) txt.value = t ? t.text : '';
  $('#btn-deltext').disabled = !t;
  setRadio(fontList, 'font', style.font);
  markSwatch($('#fill-colors'), style.fill);
  markSwatch($('#stroke-colors'), style.stroke);
  $('#tsize').value = Math.round(style.size);
  $('#tsize-out').textContent = `${Math.round(style.size)}`;
  const tilt = t ? Math.round(t.rot / DEG) : 0;
  $('#ttilt').value = tilt;
  $('#ttilt-out').textContent = `${tilt}°`;
  $('#ttilt').disabled = !t;
}

$('#txt').addEventListener('input', (e) => {
  const value = e.target.value;
  if (!S.sel) {
    if (!value.trim()) return;
    const t = newText();
    S.texts.push(t);
    S.sel = t;
    ensureFont(t.font).then(() => requestRender());
  }
  S.sel.text = value;
  $('#btn-deltext').disabled = false;
  $('#ttilt').disabled = false;
  requestRender();
});
$('#txt').addEventListener('blur', () => {
  removeEmptyTexts();
  if (S.sel && !S.sel.text.trim()) {
    S.texts = S.texts.filter((t) => t !== S.sel);
    S.sel = null;
    syncTextPanel();
    requestRender();
  }
});
$('#btn-addtext').addEventListener('click', () => {
  removeEmptyTexts();
  const t = newText();
  t.text = 'TEXTO';
  S.texts.push(t);
  ensureFont(t.font).then(() => requestRender());
  selectText(t);
  const txt = $('#txt');
  txt.value = t.text;
  txt.focus();
  txt.select();
});
$('#btn-deltext').addEventListener('click', () => {
  if (!S.sel) return;
  S.texts = S.texts.filter((t) => t !== S.sel);
  selectText(null);
});
$('#tsize').addEventListener('input', (e) => {
  textDefaults.size = +e.target.value;
  if (S.sel) S.sel.size = +e.target.value;
  $('#tsize-out').textContent = e.target.value;
  requestRender(true);
});
$('#ttilt').addEventListener('input', (e) => {
  if (S.sel) S.sel.rot = +e.target.value * DEG;
  $('#ttilt-out').textContent = `${e.target.value}°`;
  requestRender(true);
});

// ---------- Elegir foto: botón, pegar, arrastrar ----------
// Con "Mis stickers" abierto, lo que pegues o arrastres se importa a la biblioteca.

$('#btn-photo').addEventListener('click', () => $('#file').click());
$('#file').addEventListener('change', (e) => {
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  loadFile(f);
});
window.addEventListener('paste', (e) => {
  const items = e.clipboardData ? [...e.clipboardData.items] : [];
  const files = items.filter((it) => it.kind === 'file').map((it) => it.getAsFile()).filter(Boolean);
  if (library.isOpen()) {
    if (!files.length) return;
    e.preventDefault();
    library.importFiles(files);
    return;
  }
  const media = files.find((f) => f.type.startsWith('image/') || isVideoFile(f));
  if (!media) return;
  e.preventDefault();
  loadFile(media);
});
let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  dragDepth++;
  if (!library.isOpen()) $('#drop-hint').hidden = false;
});
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) $('#drop-hint').hidden = true;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  $('#drop-hint').hidden = true;
  const files = [...(e.dataTransfer?.files || [])];
  if (library.isOpen()) {
    library.importFiles(files);
    return;
  }
  const f = files.find((x) => x.type.startsWith('image/') || isVideoFile(x));
  if (f) loadFile(f);
});

window.addEventListener('keydown', (e) => {
  if (document.querySelector('dialog[open]')) return;
  const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement?.tagName) && document.activeElement.type !== 'range';
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !typing) {
    e.preventDefault();
    undo();
  } else if ((e.key === 'Delete' || e.key === 'Backspace') && !typing && S.sel) {
    e.preventDefault();
    S.texts = S.texts.filter((t) => t !== S.sel);
    selectText(null);
  }
});

// Abrir un sticker de "Mis stickers" para agregarle texto o retocarlo.
async function openInEditor(rec) {
  S.outline.width = 0;
  S.outline.shadow = false;
  syncBorderPanel();
  S.texts = [];
  S.sel = null;
  syncTextPanel();
  await loadFile(rec.webp, { auto: false });
  setTab('text');
  toast(rec.animated
    ? 'Era un sticker animado: se edita el primer cuadro y el nuevo sale quieto. Le saqué el borde porque ya tiene uno.'
    : 'Le saqué el borde porque el sticker ya tiene uno. Si lo querés, volvé a ponerlo en Borde.');
}

// ---------- Guardar ----------

function renderExport() {
  const c = makeCanvas(SIZE);
  renderSticker(ctx2d(c, true), S, SIZE, { s: 1, ox: 0, oy: 0 }, { mode: 'full' });
  return c;
}

let savedRec = null;
let savedUrl = null;
let savedPicker = null;
let savedFrames = null; // cuadros del último animado, para "Descargar como video"

const IDENTITY = { s: 1, ox: 0, oy: 0 };

async function saveStatic() {
  const c = renderExport();
  if (!alphaBBox(c)) {
    toast('El sticker está vacío: recuperá algo de la foto o escribí un texto.', 'error');
    return null;
  }
  const [webp, png] = await Promise.all([encodeWebp(c), toBlob(c, 'image/png')]);
  return { kind: 'static', webp, png, animated: false };
}

// Cuadros del tramo elegido: los ya recortados con IA, o sacados ahora del video.
async function videoFrames(v, label) {
  if (v.processed) return v.processed;
  const fps = fpsFor(v.length);
  const raw = await extractFrames(v, {
    start: v.start, length: v.length, fps, max: 640,
    onProgress: (p) => setBusy(label, p * 0.3),
  });
  return { raw, cut: raw, fps };
}

async function saveAnimated() {
  const v = S.vid;
  const frames = await videoFrames(v, 'Preparando los cuadros…');
  const c = makeCanvas(SIZE);
  const x = ctx2d(c, true);
  const draw = (i) => {
    S.src = frames.raw[i];
    S.cut = frames.cut[i];
    renderSticker(x, S, SIZE, IDENTITY, { mode: 'full' });
  };
  const base = v.processed ? 0 : 0.3;
  const out = await encodeAnimatedWebp(frames.raw.length, draw, c, {
    fps: frames.fps,
    onProgress: (p, attempt) => setBusy(attempt ? 'Achicando para que entre en 500 KB…' : 'Armando el sticker animado…', base + p * (1 - base)),
  });
  savedFrames = { blobs: out.frames, frameMs: out.frameMs };
  return { kind: 'animated', webp: out.blob, animated: true, duration: v.length };
}

async function saveSound() {
  const v = S.vid;
  if (!pickVideoMime()) {
    toast('Este navegador no puede grabar video. Probá con Chrome o con el navegador del celu.', 'error');
    return null;
  }
  // Miniatura para "Mis stickers": el primer cuadro, sin fondo de color.
  await seek(v.el, v.start);
  if (v.processed) {
    S.src = v.processed.raw[0];
    S.cut = v.processed.cut[0];
  } else {
    drawFrame(v, v.frame);
  }
  const thumb = await encodeWebp(renderExport());
  const c = makeCanvas(SIZE);
  const x = ctx2d(c);
  const video = await recordCanvas(c, {
    seconds: v.length,
    video: v,
    start: v.start,
    sound: true,
    draw: (t) => {
      if (v.processed) {
        const p = v.processed;
        const i = Math.min(p.raw.length - 1, Math.floor(t * p.fps));
        S.src = p.raw[i];
        S.cut = p.cut[i];
      } else {
        drawFrame(v, v.frame);
      }
      renderSticker(x, S, SIZE, IDENTITY, { mode: 'full', fast: true, background: v.bg });
    },
    onProgress: (p) => setBusy(`Grabando el video con su sonido… ${secs(p * v.length)} de ${secs(v.length)} s`, p),
  });
  if (v.listen) setListen(true);
  return { kind: 'sound', video, webp: thumb, animated: false, duration: v.length };
}

$('#btn-save').addEventListener('click', async () => {
  if (!S.src || S.busy) return;
  offerCut(false);
  removeEmptyTexts();
  const btn = $('#btn-save');
  btn.disabled = true;
  const live = isLive();
  if (live) {
    pauseVideo();
    S.vid.busy = true;
    setBusy('Preparando…', 0);
  }
  try {
    await Promise.all(S.texts.map((t) => ensureFont(t.font)));
    const made = !live ? await saveStatic() : S.format === 'animated' ? await saveAnimated() : await saveSound();
    if (!made) return;
    const rec = {
      id: store.newId(), created: Date.now(), folder: library.defaultFolder(), source: 'made', ...made,
    };
    rec.hash = await library.hashBlob(rec.video || rec.webp);
    await store.putSticker(rec);
    await library.refresh();
    if (live) setBusy(null);
    openSaved(rec);
  } catch (err) {
    console.error(err);
    toast(err && err.message && /500 KB|grabar/.test(err.message) ? err.message : 'No se pudo guardar. Probá de nuevo.', 'error');
  } finally {
    btn.disabled = false;
    if (live && S.vid) {
      S.vid.busy = false;
      setBusy(null);
      enterLive({ fit: false }); // vuelve a reproducir sin perder cómo lo acomodaste
    }
  }
});

const SAVED_COPY = {
  static: {
    title: '¡Sticker listo!',
    download: 'Descargar sticker (.webp)',
    howto: '',
  },
  animated: {
    title: '¡Sticker animado listo!',
    download: 'Descargar sticker animado (.webp)',
    howto: 'Es el formato de los stickers animados de WhatsApp. Si tu WhatsApp no lo toma como archivo, bajalo «como video» y en WhatsApp andá a los stickers → Crear → elegí ese video.',
  },
  sound: {
    title: '¡Video con sonido listo!',
    download: 'Descargar video',
    howto: 'WhatsApp agrega el sonido en su propio editor: guardá el video en la galería, abrí los stickers → Crear → elegí este video → tocá el botón de sonido → sonido original. Si no ves ese botón, actualizá WhatsApp: los stickers con sonido recién están llegando.',
  },
};

function openSaved(rec) {
  savedRec = rec;
  const kind = rec.kind || 'static';
  const copy = SAVED_COPY[kind];
  if (savedUrl) URL.revokeObjectURL(savedUrl);
  const isVideo = kind === 'sound';
  savedUrl = URL.createObjectURL(isVideo ? rec.video : rec.webp);
  const img = $('#saved-img');
  const vid = $('#saved-video');
  img.hidden = isVideo;
  vid.hidden = !isVideo;
  if (isVideo) {
    vid.src = savedUrl;
    vid.play().catch(() => {});
  } else {
    vid.removeAttribute('src');
    img.src = savedUrl;
  }
  const kb = (b) => `${Math.max(1, Math.round(b.size / 1024))} KB`;
  $('#saved-title').textContent = copy.title;
  $('#saved-meta').textContent = kind === 'static' ? `512 × 512 px · ${kb(rec.webp)} · WebP`
    : kind === 'animated' ? `512 × 512 px · ${kb(rec.webp)} · WebP animado · ${secs(rec.duration)} s`
      : `Video 512 × 512 · ${secs(rec.duration)} s · ${kb(rec.video)} · con sonido`;
  $('#saved-howto').textContent = copy.howto;
  $('#saved-howto').hidden = !copy.howto;
  const file = library.stickerFile(rec);
  $('#saved-webp').textContent = isVideo ? `Descargar video (.${file.name.split('.').pop()})` : copy.download;
  $('#saved-png').hidden = kind !== 'static';
  $('#saved-asvideo').hidden = kind !== 'animated' || !savedFrames || !pickVideoMime();
  $('#saved-share').hidden = !canShareFiles([file]);
  // En Android, lo principal es mandar la carpeta a WhatsApp como paquete (los de sonido no pueden).
  const wa = isAndroid() && kind !== 'sound';
  $('#saved-wa').hidden = !wa;
  $('#saved-share').classList.toggle('btn-primary', !wa);
  $('#saved-share').classList.toggle('btn-secondary', wa);
  savedPicker.fill();
  $('#dlg-saved').showModal();
}
$('#dlg-saved').addEventListener('close', () => {
  $('#saved-video').pause();
});

$('#saved-wa').addEventListener('click', () => {
  if (savedRec) library.addFolderToWhatsApp(savedRec.folder).catch((err) => console.error(err));
});
$('#saved-share').addEventListener('click', async () => {
  const res = await shareFiles([library.stickerFile(savedRec)]);
  if (res === 'error') toast('No se pudo compartir. Probá con Descargar.', 'error');
});
$('#saved-webp').addEventListener('click', () => {
  const f = library.stickerFile(savedRec);
  download(f, f.name);
});
$('#saved-png').addEventListener('click', async () => {
  const f = await library.pngFile(savedRec);
  download(f, f.name);
});
$('#saved-asvideo').addEventListener('click', async (e) => {
  if (!savedFrames) return;
  const b = e.currentTarget;
  const label = b.textContent;
  b.disabled = true;
  b.textContent = 'Armando el video…';
  try {
    const bg = S.vid ? S.vid.bg : '#ffffff';
    const blob = await framesToVideo(savedFrames.blobs, savedFrames.frameMs, bg);
    const name = library.stickerFile(savedRec).name.replace(/\.webp$/, `-video.${blob.type.includes('mp4') ? 'mp4' : 'webm'}`);
    download(new File([blob], name, { type: blob.type }), name);
  } catch (err) {
    console.error(err);
    toast('No se pudo armar el video. Probá con otro navegador.', 'error');
  } finally {
    b.disabled = false;
    b.textContent = label;
  }
});
$('#saved-help').addEventListener('click', () => {
  $('#dlg-saved').close();
  $('#dlg-help').showModal();
});

// ---------- Diálogos y avisos ----------

$('#btn-help').addEventListener('click', () => $('#dlg-help').showModal());
document.querySelectorAll('dialog').forEach((d) => {
  d.addEventListener('click', (e) => {
    if (e.target === d) d.close();
  });
  d.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => d.close()));
});

// En la app de Android, el botón Atrás primero cierra la ventanita que esté abierta (MainActivity.goBack).
window.steekyBack = () => {
  const open = [...document.querySelectorAll('dialog[open]')];
  if (!open.length) return false;
  open[open.length - 1].close();
  return true;
};

let toastTimer = 0;
function toast(msg, kind = 'info') {
  const el = $('#toast');
  el.textContent = msg;
  el.dataset.kind = kind;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), kind === 'error' ? 6000 : 4000);
}

// ---------- Arranque: un ejemplo armado para que se vea qué hace ----------

function makeDemo() {
  const c = makeCanvas(640);
  const x = ctx2d(c);
  x.font = '500px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
  x.textAlign = 'center';
  x.textBaseline = 'middle';
  x.fillText('🦍', 320, 340);
  if (!alphaBBox(c)) {
    x.fillStyle = '#ffd23f';
    x.beginPath();
    x.arc(320, 320, 260, 0, Math.PI * 2);
    x.fill();
  }
  return c;
}

async function boot() {
  syncCutPanel();
  syncBorderPanel();
  setTab('move');
  setSource(makeDemo(), { demo: true });
  const demoText = { text: '¡BUENAS!', font: 'luckiest', fill: '#ffffff', stroke: '#1d1a29', size: 80, x: 256, y: 432, rot: -4 * DEG };
  S.texts = [demoText];
  syncTextPanel();
  requestRender();
  ensureFont('luckiest').then(() => requestRender());
  if (document.fonts) document.fonts.addEventListener('loadingdone', () => requestRender());
  savedPicker = library.folderPicker($('#saved-folder'), {
    getValue: () => savedRec && savedRec.folder,
    onPick: async (id) => {
      await library.setStickerFolder(savedRec, id);
      toast(id ? 'Listo, quedó en esa carpeta. Los próximos también van ahí.' : 'Listo, quedó sin carpeta.');
    },
  });
  setNotifier(toast);
  library.initLibrary({ toast, openInEditor }).catch(() => {});
  makeSwatches($('#v-bg'), VIDEO_BACKGROUNDS, (c) => {
    if (!S.vid) return;
    S.vid.bg = c;
    markSwatch($('#v-bg'), c);
    requestRender();
  });
  syncFormatUI();
  syncVideoBar();
  // Precarga el recortador en segundo plano para que la primera foto vaya más rápido.
  const idle = window.requestIdleCallback || ((fn) => setTimeout(fn, 1500));
  idle(() => loadRemover().catch(() => {}));
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost')) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
}

boot();
