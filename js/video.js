// Videos: abrirlos, sacar cuadros de un tramo y grabar un video corto (con o sin sonido).
import { makeCanvas, ctx2d } from './render.js';
import { pickVideoMime } from './export.js';

export const MAX_STICKER_SECONDS = 10; // WhatsApp: animación de 10 s como máximo

export function isVideoFile(file) {
  return !!file && ((file.type || '').startsWith('video/') || /\.(mp4|m4v|mov|webm|3gp|mkv)$/i.test(file.name || ''));
}

export async function openVideo(blob) {
  const url = URL.createObjectURL(blob);
  const el = document.createElement('video');
  el.muted = true;
  el.playsInline = true;
  el.setAttribute('playsinline', '');
  el.preload = 'auto';
  el.src = url;
  // Algunos celus (iPhone) solo entregan cuadros si el video está en la página.
  el.className = 'video-host';
  document.body.append(el);
  try {
    await new Promise((resolve, reject) => {
      el.addEventListener('loadeddata', resolve, { once: true });
      el.addEventListener('error', () => reject(el.error || new Error('video')), { once: true });
    });
    if (!Number.isFinite(el.duration)) {
      // Los videos grabados en el navegador a veces no dicen cuánto duran hasta llegar al final.
      await seek(el, 1e7);
      await seek(el, 0);
    }
  } catch (err) {
    el.remove();
    URL.revokeObjectURL(url);
    throw err;
  }
  return { el, url, duration: el.duration || 0, width: el.videoWidth, height: el.videoHeight };
}

export function closeVideo(v) {
  if (!v) return;
  v.el.pause();
  v.el.removeAttribute('src');
  v.el.load();
  v.el.remove();
  URL.revokeObjectURL(v.url);
  if (v.audio) v.audio.ac.close().catch(() => {});
}

export function seek(el, t) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      el.removeEventListener('seeked', done);
      resolve();
    };
    const timer = setTimeout(done, 2000);
    el.addEventListener('seeked', done);
    el.currentTime = Math.max(0, Math.min(t, (el.duration || t) - 0.001));
  });
}

// Lienzo con el cuadro actual del video (lado mayor de hasta `max` px).
export function frameCanvas(v, max = 640) {
  const k = Math.min(1, max / Math.max(v.width, v.height));
  return makeCanvas(Math.max(2, Math.round(v.width * k)), Math.max(2, Math.round(v.height * k)));
}

export function drawFrame(v, canvas) {
  const x = ctx2d(canvas);
  x.drawImage(v.el, 0, 0, canvas.width, canvas.height);
}

// Cuántos cuadros por segundo usar según lo largo del tramo (más largo = menos cuadros, para entrar en 500 KB).
export function fpsFor(seconds) {
  if (seconds <= 3) return 12;
  if (seconds <= 6) return 10;
  return 8;
}

export async function extractFrames(v, { start, length, fps, max = 640, onProgress = () => {}, cancelled = () => false }) {
  v.el.pause();
  const n = Math.max(2, Math.round(length * fps));
  const frames = [];
  for (let i = 0; i < n; i++) {
    if (cancelled()) return null;
    await seek(v.el, start + (i + 0.5) / fps);
    const c = frameCanvas(v, max);
    drawFrame(v, c);
    frames.push(c);
    onProgress((i + 1) / n);
  }
  return frames;
}

// Sonido del video hacia la grabación (y, si se pide, hacia los parlantes).
export function audioFor(v) {
  if (v.audio) return v.audio;
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return null;
  const ac = new AC();
  const src = ac.createMediaElementSource(v.el);
  const speaker = ac.createGain();
  speaker.gain.value = 0;
  const dest = ac.createMediaStreamDestination();
  src.connect(speaker).connect(ac.destination);
  src.connect(dest);
  v.audio = { ac, speaker, dest };
  return v.audio;
}

// Convierte los cuadros de un sticker animado en un video corto (sin sonido), sobre un color de fondo.
export async function framesToVideo(frameBlobs, frameMs, background = '#ffffff') {
  const bitmaps = await Promise.all(frameBlobs.map((b) => createImageBitmap(b)));
  const c = makeCanvas(bitmaps[0].width, bitmaps[0].height);
  const x = ctx2d(c);
  const seconds = (bitmaps.length * frameMs) / 1000;
  try {
    return await recordCanvas(c, {
      seconds,
      draw: (t) => {
        const i = Math.min(bitmaps.length - 1, Math.floor((t * 1000) / frameMs));
        x.fillStyle = background;
        x.fillRect(0, 0, c.width, c.height);
        x.drawImage(bitmaps[i], 0, 0);
      },
    });
  } finally {
    bitmaps.forEach((b) => b.close());
  }
}

// Graba `canvas` mientras `draw()` lo va pintando en tiempo real.
// Con `video` y `sound`, el video suena durante la grabación (sin salir por los parlantes) y el audio queda en el archivo.
export async function recordCanvas(canvas, { seconds, draw, video = null, start = 0, sound = false, onProgress = () => {} }) {
  const mime = pickVideoMime();
  if (!mime) throw new Error('Este navegador no puede grabar video.');
  const stream = canvas.captureStream(30);
  if (video && sound) {
    const audio = audioFor(video);
    if (audio) {
      await audio.ac.resume();
      audio.dest.stream.getAudioTracks().forEach((t) => stream.addTrack(t));
    }
  }
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 3_000_000, audioBitsPerSecond: 128_000 });
  const parts = [];
  rec.ondataavailable = (e) => e.data && e.data.size && parts.push(e.data);
  const stopped = new Promise((resolve) => { rec.onstop = resolve; });

  if (video) {
    video.el.pause();
    await seek(video.el, start);
    video.el.muted = !sound;
  }
  draw(0);
  rec.start(250);
  if (video) await video.el.play().catch(() => {});
  const t0 = performance.now();
  await new Promise((resolve) => {
    const tick = () => {
      const t = video ? video.el.currentTime - start : (performance.now() - t0) / 1000;
      if (t >= seconds || (video && video.el.ended)) {
        resolve();
        return;
      }
      draw(Math.max(0, t));
      onProgress(Math.min(1, t / seconds));
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  if (video) {
    video.el.pause();
    video.el.muted = true;
  }
  rec.stop();
  await stopped;
  // Solo se corta la imagen: la pista de sonido del video se reusa en la próxima grabación.
  stream.getVideoTracks().forEach((t) => t.stop());
  return new Blob(parts, { type: mime.split(';')[0] });
}
