// Speicherung im Browser (IndexedDB). Alles bleibt auf dem Gerät.
const DB_NAME = "vinylkatalog";
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore("records", { keyPath: "id", autoIncrement: true });
      db.createObjectStore("playlists", { keyPath: "id", autoIncrement: true });
      db.createObjectStore("photos"); // Schlüssel: Platten-id, Wert: Blob
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function store(name, mode = "readonly") {
  return (await open()).transaction(name, mode).objectStore(name);
}

export const db = {
  async all(name) { return wrap((await store(name)).getAll()); },
  async get(name, key) { return wrap((await store(name)).get(key)); },
  async put(name, value, key) { return wrap((await store(name, "readwrite")).put(value, key)); },
  async del(name, key) { return wrap((await store(name, "readwrite")).delete(key)); },
  async clear(name) { return wrap((await store(name, "readwrite")).clear()); },
  async bulkPut(name, values) {
    const d = await open();
    return new Promise((resolve, reject) => {
      const tx = d.transaction(name, "readwrite");
      const s = tx.objectStore(name);
      values.forEach((v) => s.put(v));
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  },
};
