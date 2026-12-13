// "Mis stickers": carpetas, importar, mover, compartir, descargar y borrar.
import * as store from './store.js';
import { SIZE, makeCanvas, ctx2d } from './render.js';
import {
  encodeWebp, toBlob, makeZip, readZip, download, canShareFiles, shareFiles, stamp, videoExt,
} from './export.js';
import { openVideo, closeVideo, seek, isVideoFile } from './video.js';
import { isAndroid, openPacks, initPacks } from './whatsapp.js';
import { showPacks } from './native.js';

// Formato de cada sticker: estático, animado o video con sonido (los viejos no lo tenían guardado).
export const kindOf = (rec) => rec.kind || (rec.animated ? 'animated' : 'static');
const KIND_TAGS = { animated: 'Animado', sound: 'Con sonido' };
const MAX_IMPORT_VIDEO_SECONDS = 15;

const $ = (sel) => document.querySelector(sel);
const LAST_FOLDER_KEY = 'steeky:carpeta';

const L = {
  items: [],
  folders: [],
  active: 'all', // 'all' | 'none' | id de carpeta
  kind: 'all', // 'all' | 'static' | 'animated' | 'sound'
  sel: new Set(),
  urls: [],
  form: null, // { mode: 'new' | 'rename', moveAfter }
  busy: false,
};

let api = { toast: () => {}, openInEditor: () => {} };
const dlg = $('#dlg-gallery');

// ---------- Utilidades ----------

const folderById = (id) => L.folders.find((f) => f.id === id) || null;
const folderName = (id) => (folderById(id) ? folderById(id).name : 'Sin carpeta');
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function ascii(bytes, a, b) {
  return String.fromCharCode(...bytes.subarray(a, b));
}

export function hashBytes(bytes) {
  let h = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(36)}-${bytes.length.toString(36)}`;
}

export async function hashBlob(blob) {
  return hashBytes(new Uint8Array(await blob.arrayBuffer()));
}

function safeName(name) {
  return name.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'carpeta';
}

export function stickerFile(rec) {
  const base = `steeky-${stamp(new Date(rec.created))}-${String(rec.id).slice(-4)}`;
  if (kindOf(rec) === 'sound' && rec.video) {
    const type = rec.video.type || 'video/mp4';
    return new File([rec.video], `${base}.${videoExt(type)}`, { type });
  }
  return new File([rec.webp], `${base}.webp`, { type: 'image/webp' });
}

export async function pngFile(rec) {
  let blob = rec.png;
  if (!blob) {
    const bmp = await createImageBitmap(rec.webp);
    const c = makeCanvas(bmp.width, bmp.height);
    ctx2d(c).drawImage(bmp, 0, 0);
    bmp.close();
    blob = await toBlob(c, 'image/png');
  }
  return new File([blob], stickerFile(rec).name.replace(/\.webp$/, '.png'), { type: 'image/png' });
}

export function defaultFolder() {
  try {
    const id = localStorage.getItem(LAST_FOLDER_KEY);
    return id && folderById(id) ? id : null;
  } catch {
    return null;
  }
}

function rememberFolder(id) {
  try {
    if (id) localStorage.setItem(LAST_FOLDER_KEY, id);
    else localStorage.removeItem(LAST_FOLDER_KEY);
  } catch {
    /* sin almacenamiento: no pasa nada */
  }
}

async function createFolder(name) {
  const clean = name.trim().slice(0, 40);
  const existing = L.folders.find((f) => f.name.toLowerCase() === clean.toLowerCase());
  if (existing) return existing;
  const folder = { id: store.newId(), name: clean, created: Date.now() };
  await store.putFolder(folder);
  L.folders.push(folder);
  L.folders.sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
  return folder;
}

export async function refresh() {
  [L.items, L.folders] = await Promise.all([store.listStickers(), store.listFolders()]);
  if (L.active !== 'all' && L.active !== 'none' && !folderById(L.active)) L.active = 'all';
  $('#gallery-count').textContent = String(L.items.length);
}

function inFolder(it) {
  if (L.active === 'all') return true;
  if (L.active === 'none') return !folderById(it.folder);
  return it.folder === L.active;
}

function visible() {
  return L.items.filter((it) => inFolder(it) && (L.kind === 'all' || kindOf(it) === L.kind));
}

function selected() {
  return L.items.filter((it) => L.sel.has(it.id));
}

// ---------- Selector de carpeta reutilizable (guardar y "Mover a…") ----------
// Un <select> con las carpetas, "Sin carpeta" y "Nueva carpeta…", que abre un campo para escribir el nombre.

export function folderPicker(root, { placeholder = null, getValue = () => null, onPick }) {
  root.classList.add('picker');
  root.innerHTML = '';
  const select = document.createElement('select');
  select.className = 'fsel';
  select.setAttribute('aria-label', placeholder || 'Carpeta');
  const form = document.createElement('form');
  form.className = 'g-form';
  form.hidden = true;
  const input = document.createElement('input');
  input.maxLength = 40;
  input.placeholder = 'Nombre de la carpeta';
  input.autocomplete = 'off';
  input.setAttribute('aria-label', 'Nombre de la carpeta nueva');
  const ok = document.createElement('button');
  ok.type = 'submit';
  ok.className = 'btn btn-primary btn-sm';
  ok.textContent = 'Crear';
  const cancel = document.createElement('button');
  cancel.type = 'button';
  cancel.className = 'btn btn-plain btn-sm';
  cancel.textContent = 'Cancelar';
  form.append(input, ok, cancel);
  root.append(select, form);

  const fill = () => {
    select.innerHTML = '';
    const opt = (value, label) => {
      const o = document.createElement('option');
      o.value = value;
      o.textContent = label;
      select.append(o);
    };
    if (placeholder) opt('', placeholder);
    L.folders.forEach((f) => opt(f.id, f.name));
    opt('__none', 'Sin carpeta');
    opt('__new', 'Nueva carpeta…');
    const v = getValue();
    select.value = placeholder ? '' : v || '__none';
  };
  select.addEventListener('change', () => {
    const v = select.value;
    if (v === '__new') {
      form.hidden = false;
      input.value = '';
      input.focus();
      return;
    }
    if (placeholder) select.value = '';
    if (v) onPick(v === '__none' ? null : v);
  });
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (!input.value.trim()) {
      input.focus();
      return;
    }
    const folder = await createFolder(input.value);
    form.hidden = true;
    await onPick(folder.id);
    fill();
  });
  cancel.addEventListener('click', () => {
    form.hidden = true;
    fill();
  });
  fill();
  return { fill, setDisabled: (d) => { select.disabled = d; } };
}

// ---------- Dibujo del diálogo ----------

let movePicker = null;

function render() {
  document.querySelectorAll('#g-formats [data-kind]').forEach((b) => {
    b.setAttribute('aria-checked', String(b.dataset.kind === L.kind));
  });
  renderFolders();
  renderGrid();
  syncBar();
}

function renderFolders() {
  const row = $('#g-folders');
  row.innerHTML = '';
  const chip = (key, label, count) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'fchip';
    b.setAttribute('aria-pressed', String(L.active === key));
    const name = document.createElement('span');
    name.textContent = label;
    const c = document.createElement('span');
    c.className = 'fcount';
    c.textContent = String(count);
    b.append(name, c);
    b.addEventListener('click', () => {
      L.active = key;
      L.sel.clear();
      hideForm();
      render();
    });
    row.append(b);
  };
  chip('all', 'Todos', L.items.length);
  for (const f of L.folders) chip(f.id, f.name, L.items.filter((it) => it.folder === f.id).length);
  const unfiled = L.items.filter((it) => !folderById(it.folder)).length;
  if (L.folders.length && unfiled) chip('none', 'Sin carpeta', unfiled);
  const add = document.createElement('button');
  add.type = 'button';
  add.className = 'fchip fchip-add';
  add.textContent = '+ Carpeta';
  add.addEventListener('click', () => showForm('new'));
  row.append(add);

  const f = folderById(L.active);
  $('#g-ftools').hidden = !f;
  if (f) $('#g-ftitle').textContent = f.name;
  resetArmed($('#g-fdelete'), 'Borrar carpeta');
}

function renderGrid() {
  L.urls.forEach((u) => URL.revokeObjectURL(u));
  L.urls = [];
  const grid = $('#g-grid');
  grid.innerHTML = '';
  const list = visible();
  for (const it of list) {
    const url = URL.createObjectURL(it.webp);
    L.urls.push(url);
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'g-item';
    b.setAttribute('aria-pressed', String(L.sel.has(it.id)));
    const img = document.createElement('img');
    img.src = url;
    img.alt = `Sticker${it.folder && folderById(it.folder) ? ` de «${folderName(it.folder)}»` : ''}`;
    img.loading = 'lazy';
    b.append(img);
    const kind = kindOf(it);
    if (KIND_TAGS[kind]) {
      const tag = document.createElement('span');
      tag.className = `g-tag g-tag-${kind}`;
      tag.textContent = KIND_TAGS[kind];
      b.append(tag);
    }
    b.addEventListener('click', () => {
      if (L.sel.has(it.id)) L.sel.delete(it.id);
      else L.sel.add(it.id);
      b.setAttribute('aria-pressed', String(L.sel.has(it.id)));
      syncBar();
    });
    grid.append(b);
  }
  const empty = $('#g-empty');
  empty.hidden = list.length > 0;
  grid.hidden = list.length === 0;
  const kindName = { static: 'estáticos', animated: 'animados', sound: 'con sonido' }[L.kind];
  if (!L.items.length) {
    empty.innerHTML = 'Todavía no tenés stickers. Hacé uno con <strong>Guardar sticker</strong> o tocá <strong>Importar</strong> para traer los que ya tenés.';
  } else if (kindName && L.items.some(inFolder)) {
    empty.textContent = `No hay stickers ${kindName} acá.`;
  } else if (L.active === 'all') {
    empty.textContent = '';
  } else {
    empty.innerHTML = 'Esta carpeta está vacía. Tocá <strong>Importar</strong> para traer stickers acá, o andá a <strong>Todos</strong>, elegí algunos y usá <strong>Mover a…</strong>.';
  }
}

// "Agregar a WhatsApp": en Android, arma paquetes con lo que se ve (la carpeta abierta y el filtro).
function syncWhatsApp() {
  const list = visible().filter((it) => kindOf(it) !== 'sound');
  const show = isAndroid() && list.length > 0;
  $('#g-wa').hidden = !show;
  if (!show) return;
  const f = folderById(L.active);
  $('#g-wa-hint').textContent = f
    ? 'Esta carpeta, como paquete de stickers.'
    : L.active === 'none' ? 'Los stickers sin carpeta, como paquete.' : 'Todos estos stickers, en paquetes.';
}

function packTarget() {
  const f = folderById(L.active);
  if (f) return { baseId: f.id, name: f.name };
  if (L.active === 'none') return { baseId: 'sin-carpeta', name: 'Sin carpeta' };
  return { baseId: 'todos', name: 'Steeky' };
}

function syncBar() {
  syncWhatsApp();
  const list = visible();
  const n = L.sel.size;
  $('#g-sel').textContent = n ? `${plural(n, 'elegido', 'elegidos')}` : list.length ? 'Tocá los stickers para elegirlos' : '';
  const all = list.length > 0 && list.every((it) => L.sel.has(it.id));
  $('#g-all').textContent = all ? 'Ninguno' : 'Elegir todos';
  $('#g-all').hidden = list.length === 0;
  const chosen = selected();
  $('#g-share').disabled = !n || !canShareFiles(chosen.map(stickerFile));
  $('#g-download').disabled = !n;
  $('#g-download').textContent = n > 1 ? `Descargar (${n})` : 'Descargar';
  $('#g-edit').disabled = n !== 1 || kindOf(chosen[0]) === 'sound';
  $('#g-delete').disabled = !n;
  movePicker.setDisabled(!n);
  resetArmed($('#g-delete'), 'Borrar');
}

function status(text) {
  $('#g-status').textContent = text;
  $('#g-status').hidden = !text;
}

// ---------- Formulario de carpeta (nueva / renombrar) ----------

function showForm(mode) {
  L.form = { mode };
  const form = $('#g-form');
  form.hidden = false;
  const input = $('#g-fname');
  input.value = mode === 'rename' ? folderName(L.active) : '';
  $('#g-fsubmit').textContent = mode === 'rename' ? 'Guardar' : 'Crear';
  input.focus();
  input.select();
}

function hideForm() {
  L.form = null;
  $('#g-form').hidden = true;
}

async function submitForm(e) {
  e.preventDefault();
  const name = $('#g-fname').value.trim();
  if (!name) {
    $('#g-fname').focus();
    return;
  }
  if (L.form && L.form.mode === 'rename') {
    const f = folderById(L.active);
    if (f) {
      f.name = name.slice(0, 40);
      await store.putFolder(f);
      api.toast(`La carpeta ahora se llama «${f.name}».`);
    }
  } else {
    const f = await createFolder(name);
    L.active = f.id;
    L.sel.clear();
    api.toast(`Creaste la carpeta «${f.name}». Importá stickers o mové algunos acá.`);
  }
  hideForm();
  await refresh();
  movePicker.fill();
  render();
}

// Botón que pide un segundo toque para confirmar.
function armed(button, label, action) {
  if (!button.dataset.armed) {
    button.dataset.armed = '1';
    button.classList.add('is-armed');
    button.textContent = label;
    button._t = setTimeout(() => resetArmed(button, button.dataset.idle), 3500);
    return;
  }
  resetArmed(button, button.dataset.idle);
  action();
}
function resetArmed(button, idle) {
  clearTimeout(button._t);
  delete button.dataset.armed;
  button.dataset.idle = idle;
  button.classList.remove('is-armed');
  button.textContent = idle;
}

// ---------- Acciones ----------

async function moveSelected(folderId) {
  const recs = selected();
  if (!recs.length) return;
  recs.forEach((r) => { r.folder = folderId; });
  await store.putStickers(recs);
  api.toast(`Moviste ${plural(recs.length, 'sticker', 'stickers')} a «${folderName(folderId)}».`);
  L.sel.clear();
  await refresh();
  render();
}

async function downloadSelected() {
  const chosen = selected();
  if (chosen.length === 1) {
    const f = stickerFile(chosen[0]);
    download(f, f.name);
    return;
  }
  // En el zip, cada carpeta de Steeky es una carpeta: al importarlo en otro lado se recuperan.
  const zip = await makeZip(chosen.map((it) => {
    const f = stickerFile(it);
    const dir = folderById(it.folder) ? `${safeName(folderName(it.folder))}/` : '';
    return { name: dir + f.name, blob: f };
  }));
  download(zip, `steeky-${stamp()}.zip`);
}

async function deleteSelected() {
  const ids = [...L.sel];
  await store.deleteStickers(ids);
  L.sel.clear();
  await refresh();
  render();
  api.toast(ids.length > 1 ? `Borraste ${ids.length} stickers.` : 'Sticker borrado.');
}

async function deleteActiveFolder() {
  const f = folderById(L.active);
  if (!f) return;
  const inside = L.items.filter((it) => it.folder === f.id);
  inside.forEach((it) => { it.folder = null; });
  if (inside.length) await store.putStickers(inside);
  await store.deleteFolder(f.id);
  L.active = 'all';
  L.sel.clear();
  await refresh();
  movePicker.fill();
  render();
  api.toast(inside.length
    ? `Borraste la carpeta «${f.name}». Sus ${plural(inside.length, 'sticker quedó', 'stickers quedaron')} en Sin carpeta.`
    : `Borraste la carpeta «${f.name}».`);
}

// ---------- Importar ----------

async function looksLikeZip(file) {
  if (/\.(zip|wastickers)$/i.test(file.name || '')) return true;
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return head[0] === 0x50 && head[1] === 0x4b && head[2] === 3 && head[3] === 4;
}

// Deja el archivo tal cual si ya es un sticker de WhatsApp (así no se pierde la animación);
// si no, lo encaja en 512 × 512 con fondo transparente y lo pasa a WebP.
async function prepareSticker(blob, { skipTiny = false } = {}) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const isWebp = bytes.length > 16 && ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 12) === 'WEBP';
  const animated = isWebp && ascii(bytes, 12, 16) === 'VP8X' && (bytes[20] & 0x02) !== 0;
  let bmp;
  try {
    bmp = await createImageBitmap(new Blob([bytes], { type: isWebp ? 'image/webp' : blob.type || '' }));
  } catch {
    return null;
  }
  if (skipTiny && bmp.width <= 96 && bmp.height <= 96) {
    bmp.close();
    return 'skip'; // ícono de paquete (tray), no es un sticker
  }
  const hash = hashBytes(bytes);
  const ready = isWebp && bmp.width === SIZE && bmp.height === SIZE && bytes.length <= (animated ? 500 : 100) * 1024;
  let webp;
  if (ready || animated) {
    webp = new Blob([bytes], { type: 'image/webp' });
  } else {
    const c = makeCanvas(SIZE);
    const x = ctx2d(c, true);
    const k = Math.min(SIZE / bmp.width, SIZE / bmp.height);
    const w = bmp.width * k;
    const h = bmp.height * k;
    x.imageSmoothingQuality = 'high';
    x.drawImage(bmp, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
    webp = await encodeWebp(c);
  }
  bmp.close();
  return { webp, animated, hash };
}

const VIDEO_TYPES = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', '3gp': 'video/3gpp' };
const typeFromName = (name) => VIDEO_TYPES[(name.split('.').pop() || '').toLowerCase()] || '';

// Un video "con sonido" (por ejemplo, de un zip de Steeky): se guarda tal cual, con una miniatura.
async function prepareVideoSticker(blob, type) {
  const bytes = new Uint8Array(await blob.arrayBuffer());
  const video = new Blob([bytes], { type: type || blob.type || 'video/mp4' });
  let v;
  try {
    v = await openVideo(video);
  } catch {
    return null;
  }
  try {
    if (!v.width) return null;
    if (v.duration > MAX_IMPORT_VIDEO_SECONDS) return 'long';
    await seek(v.el, Math.min(0.1, v.duration / 2));
    const c = makeCanvas(SIZE);
    const x = ctx2d(c, true);
    const k = Math.min(SIZE / v.width, SIZE / v.height);
    const w = v.width * k;
    const h = v.height * k;
    x.drawImage(v.el, (SIZE - w) / 2, (SIZE - h) / 2, w, h);
    return { kind: 'sound', video, webp: await encodeWebp(c), duration: v.duration, hash: hashBytes(bytes) };
  } finally {
    closeVideo(v);
  }
}

export async function importFiles(files) {
  files = [...files].filter(Boolean);
  if (!files.length || L.busy) return;
  L.busy = true;
  $('#g-import').disabled = true;
  const target = folderById(L.active) ? L.active : null;
  try {
    await refresh();
    status('Leyendo archivos…');
    const entries = [];
    let bad = 0;
    for (const f of files) {
      if (isVideoFile(f)) {
        entries.push({ blob: f, type: f.type || typeFromName(f.name || ''), video: true, folderName: null });
      } else if (await looksLikeZip(f)) {
        try {
          for (const it of await readZip(f)) {
            const parts = it.name.split('/').filter(Boolean);
            const base = parts.pop() || '';
            const isVideo = /\.(mp4|m4v|mov|webm|3gp)$/i.test(base);
            if (base.startsWith('.') || !(isVideo || /\.(webp|png|jpe?g|gif)$/i.test(base))) continue;
            entries.push({
              blob: new Blob([it.bytes]), type: isVideo ? typeFromName(base) : '', video: isVideo,
              folderName: parts.length ? parts[parts.length - 1] : null, fromZip: true,
            });
          }
        } catch {
          bad++;
        }
      } else {
        entries.push({ blob: f, folderName: null, fromZip: false });
      }
    }
    const known = new Set(L.items.map((it) => it.hash).filter(Boolean));
    const recs = [];
    const now = Date.now();
    let dup = 0;
    let long = 0;
    for (let i = 0; i < entries.length; i++) {
      if (i % 4 === 0 || entries[i].video) status(`Importando ${i + 1} de ${entries.length}…`);
      const e = entries[i];
      const prep = e.video ? await prepareVideoSticker(e.blob, e.type) : await prepareSticker(e.blob, { skipTiny: e.fromZip });
      if (prep === 'skip') continue;
      if (prep === 'long') {
        long++;
        continue;
      }
      if (!prep) {
        bad++;
        continue;
      }
      if (known.has(prep.hash)) {
        dup++;
        continue;
      }
      known.add(prep.hash);
      const folder = e.folderName ? (await createFolder(e.folderName)).id : target;
      recs.push(prep.kind === 'sound'
        ? { id: store.newId(), created: now - recs.length, folder, source: 'import', ...prep, animated: false }
        : {
          id: store.newId(), created: now - recs.length, webp: prep.webp, folder, hash: prep.hash,
          animated: prep.animated, kind: prep.animated ? 'animated' : 'static', source: 'import',
        });
    }
    if (recs.length) await store.putStickers(recs);
    await refresh();
    L.sel.clear();
    movePicker.fill();
    render();
    const parts = [];
    if (recs.length) parts.push(`Importaste ${plural(recs.length, 'sticker', 'stickers')}${target ? ` en «${folderName(target)}»` : ''}.`);
    else parts.push('No se importó ningún sticker nuevo.');
    if (dup) parts.push(`${plural(dup, 'ya estaba', 'ya estaban')}.`);
    if (long) parts.push(`${plural(long, 'video era muy largo', 'videos eran muy largos')} (más de ${MAX_IMPORT_VIDEO_SECONDS} s): para esos usá «Elegir foto o video» y elegí un tramo.`);
    if (bad) parts.push(`${plural(bad, 'archivo no se pudo leer', 'archivos no se pudieron leer')}.`);
    api.toast(parts.join(' '), recs.length ? 'info' : 'error');
  } catch (err) {
    console.error(err);
    api.toast('No se pudo importar. Probá con menos archivos por vez.', 'error');
  } finally {
    status('');
    L.busy = false;
    $('#g-import').disabled = false;
  }
}

// ---------- Arranque ----------

export const isOpen = () => dlg.open;

export async function openLibrary() {
  await refresh();
  L.sel.clear();
  hideForm();
  movePicker.fill();
  render();
  if (!dlg.open) dlg.showModal();
}

/** Los stickers de una carpeta (null: los que no tienen carpeta) que pueden ir en un paquete de WhatsApp. */
export async function packStickers(folderId) {
  await refresh();
  const f = folderById(folderId);
  const recs = L.items.filter((it) => (f ? it.folder === f.id : !folderById(it.folder)) && kindOf(it) !== 'sound');
  return { recs, target: f ? { baseId: f.id, name: f.name } : { baseId: 'sin-carpeta', name: 'Sin carpeta' } };
}

/** "Agregar a WhatsApp" desde el sticker recién guardado: manda la carpeta donde quedó. */
export async function addFolderToWhatsApp(folderId) {
  const { recs, target } = await packStickers(folderId);
  openPacks(recs, target, api);
}

export async function setStickerFolder(rec, folderId) {
  rec.folder = folderId;
  rememberFolder(folderId);
  await store.putSticker(rec);
  await refresh();
}

export function initLibrary(opts) {
  api = { ...api, ...opts };
  movePicker = folderPicker($('#g-move'), { placeholder: 'Mover a…', onPick: moveSelected });

  $('#btn-gallery').addEventListener('click', openLibrary);
  dlg.addEventListener('close', () => {
    L.urls.forEach((u) => URL.revokeObjectURL(u));
    L.urls = [];
    hideForm();
  });
  $('#g-import').addEventListener('click', () => $('#import-file').click());
  $('#import-file').addEventListener('change', (e) => {
    const files = [...(e.target.files || [])];
    e.target.value = '';
    importFiles(files);
  });
  $('#g-form').addEventListener('submit', submitForm);
  $('#g-fcancel').addEventListener('click', hideForm);
  $('#g-frename').addEventListener('click', () => showForm('rename'));
  $('#g-fdelete').addEventListener('click', (e) => {
    const f = folderById(L.active);
    if (!f) return;
    armed(e.currentTarget, `¿Borrar «${f.name}»? Tocá de nuevo`, deleteActiveFolder);
  });
  $('#g-all').addEventListener('click', () => {
    const list = visible();
    const all = list.every((it) => L.sel.has(it.id));
    list.forEach((it) => (all ? L.sel.delete(it.id) : L.sel.add(it.id)));
    renderGrid();
    syncBar();
  });
  $('#g-share').addEventListener('click', async () => {
    const res = await shareFiles(selected().map(stickerFile));
    if (res === 'error') api.toast('No se pudo compartir. Probá con Descargar.', 'error');
  });
  $('#g-download').addEventListener('click', downloadSelected);
  initPacks(api);
  $('#g-wa-add').addEventListener('click', () => openPacks(visible(), packTarget(), api));
  $('#g-wa-list').addEventListener('click', () => showPacks().catch(() => {}));
  $('#g-formats').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]');
    if (!b) return;
    L.kind = b.dataset.kind;
    L.sel.clear();
    render();
  });
  $('#g-edit').addEventListener('click', () => {
    const [rec] = selected();
    if (!rec) return;
    dlg.close();
    api.openInEditor(rec);
  });
  $('#g-delete').addEventListener('click', (e) => {
    armed(e.currentTarget, `¿Borrar ${L.sel.size}? Tocá de nuevo`, deleteSelected);
  });
  resetArmed($('#g-delete'), 'Borrar');
  resetArmed($('#g-fdelete'), 'Borrar carpeta');
  return refresh();
}
