// El puente con la app de Android. Cuando Steeky corre adentro de la app, la app le pone a esta página (y a
// ninguna otra) el objeto window.SteekyApp. Por ahí se le mandan archivos para guardar en el celu, compartir
// o agregar a WhatsApp, cosas que una página sola no puede hacer bien. Del otro lado está
// android/app/src/main/java/io/github/klausstin/steeky/Bridge.java, que explica los mensajes.
const port = typeof window !== 'undefined' ? window.SteekyApp : undefined;

/** true si Steeky corre adentro de la app de Android. */
export const inApp = !!(port && typeof port.postMessage === 'function');

if (inApp) document.documentElement.classList.add('in-app');

const CHUNK = 384 * 1024; // en base64 son 512 KB por mensaje
let seq = 0;
const waiting = new Map();

if (inApp) {
  port.addEventListener('message', (e) => {
    let m;
    try {
      m = JSON.parse(e.data);
    } catch {
      return;
    }
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.ok) w.resolve(m);
    else w.reject(new Error(m.error || 'La app no pudo hacerlo'));
  });
}

function call(op, args = {}) {
  if (!inApp) return Promise.reject(new Error('Sin la app'));
  return new Promise((resolve, reject) => {
    seq += 1;
    waiting.set(seq, { resolve, reject });
    port.postMessage(JSON.stringify({ ...args, op, id: seq }));
  });
}

function base64(blob) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).slice(String(r.result).indexOf(',') + 1));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(blob);
  });
}

async function upload(file) {
  const { file: token } = await call('begin', {
    name: file.name || 'steeky',
    mime: file.type || 'application/octet-stream',
  });
  for (let at = 0; at < file.size; at += CHUNK) {
    // eslint-disable-next-line no-await-in-loop
    await call('chunk', { file: token, data: await base64(file.slice(at, at + CHUNK)) });
  }
  return token;
}

/**
 * Le pasa archivos a la app. action: 'save' (guardar en el celu), 'share' (menú Compartir) o 'packs' (un
 * archivo de paquetes de whatsapp.js, para agregar a WhatsApp). Devuelve la respuesta de la app.
 */
export async function sendToApp(action, files) {
  const tokens = [];
  // eslint-disable-next-line no-await-in-loop
  for (const f of files) tokens.push(await upload(f));
  return call('run', { action, files: tokens });
}

/** Abre la lista de paquetes que ya se mandaron a WhatsApp. */
export function showPacks() {
  return call('packs-list');
}

// ---------- Avisos ----------

let notifier = () => {};
export function setNotifier(fn) {
  notifier = fn;
}

const SAVED = {
  images: 'Listo: quedó en la galería, en la carpeta Steeky.',
  videos: 'Listo: quedó en la galería, en la carpeta Steeky.',
  downloads: 'Listo: quedó en Descargas, en la carpeta Steeky.',
};

/** Guarda un archivo en el celu (fotos y videos van a la galería) y avisa dónde quedó. */
export async function saveInApp(blob, name) {
  const file = blob instanceof File && blob.name === name
    ? blob
    : new File([blob], name, { type: blob.type || 'application/octet-stream' });
  try {
    const r = await sendToApp('save', [file]);
    if (SAVED[r.where]) notifier(SAVED[r.where]);
  } catch (err) {
    console.error(err);
    notifier('No se pudo guardar. Probá de nuevo.', 'error');
  }
}
