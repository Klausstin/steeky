// "Mis stickers" y sus carpetas: se guardan en este navegador (IndexedDB).
// Si el navegador no deja usar IndexedDB, quedan en memoria mientras la página esté abierta.
const DB_NAME = 'steeky';
const STICKERS = 'stickers';
const FOLDERS = 'folders';
const memory = { [STICKERS]: new Map(), [FOLDERS]: new Map() };
let dbPromise = null;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      // Versión 2: agrega las carpetas (la 1 solo tenía stickers).
      const req = indexedDB.open(DB_NAME, 2);
      req.onupgradeneeded = () => {
        const db = req.result;
        for (const name of [STICKERS, FOLDERS]) {
          if (!db.objectStoreNames.contains(name)) db.createObjectStore(name, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    }).catch((err) => {
      dbPromise = null;
      throw err;
    });
  }
  return dbPromise;
}

async function run(storeName, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(storeName, mode);
    const req = fn(tx.objectStore(storeName));
    tx.oncomplete = () => resolve(req ? req.result : undefined);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

async function getAll(storeName) {
  try {
    const all = await run(storeName, 'readonly', (s) => s.getAll());
    return [...all, ...memory[storeName].values()];
  } catch {
    return [...memory[storeName].values()];
  }
}

async function putMany(storeName, recs) {
  try {
    await run(storeName, 'readwrite', (s) => {
      recs.forEach((r) => s.put(r));
      return null;
    });
  } catch {
    recs.forEach((r) => memory[storeName].set(r.id, r));
  }
}

async function deleteMany(storeName, ids) {
  ids.forEach((id) => memory[storeName].delete(id));
  try {
    await run(storeName, 'readwrite', (s) => {
      ids.forEach((id) => s.delete(id));
      return null;
    });
  } catch {
    /* ya se sacaron de memoria */
  }
}

export const newId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

export async function listStickers() {
  return (await getAll(STICKERS)).sort((a, b) => b.created - a.created);
}
export const putStickers = (recs) => putMany(STICKERS, recs);
export const putSticker = (rec) => putMany(STICKERS, [rec]);
export const deleteStickers = (ids) => deleteMany(STICKERS, ids);

export async function listFolders() {
  return (await getAll(FOLDERS)).sort((a, b) => a.name.localeCompare(b.name, 'es', { sensitivity: 'base' }));
}
export const putFolder = (folder) => putMany(FOLDERS, [folder]);
export const deleteFolder = (id) => deleteMany(FOLDERS, [id]);
