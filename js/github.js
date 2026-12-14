// Speichert den Katalog automatisch in einem (privaten) GitHub-Repository und lädt ihn von dort.
// Aufteilung in 32 Dateien, damit eine Änderung nur eine kleine Datei neu schreibt.
// Jede Sicherung ist ein Commit: GitHub hebt also automatisch alle früheren Stände auf.
import { settings } from "./settings.js";
import { db } from "./db.js";
import * as cat from "./catalog.js";

const API = "https://api.github.com/";
const BUCKETS = 32;
const DIR = "katalog";
const shas = new Map();
const listeners = new Set();
export const status = { state: "idle", message: "", at: 0 };

export const isConfigured = () => !!(settings.ghToken && settings.ghRepo);
export const onStatus = (fn) => listeners.add(fn);
function setStatus(state, message) {
  Object.assign(status, { state, message, at: Date.now() });
  listeners.forEach((fn) => fn(status));
}

async function gh(path, { method = "GET", body, raw = false } = {}) {
  let res;
  try {
    res = await fetch(API + path, {
      method,
      headers: {
        Authorization: "Bearer " + settings.ghToken,
        Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      cache: "no-store",
    });
  } catch {
    throw Object.assign(new Error("GitHub ist nicht erreichbar (keine Internetverbindung?)."), { offline: true });
  }
  if (res.ok) return raw ? res : res.json();
  if (res.status === 401) throw new Error("GitHub-Token ist ungültig oder abgelaufen.");
  if (res.status === 404) throw Object.assign(new Error("Nicht gefunden"), { notFound: true });
  if (res.status === 403) throw new Error("GitHub verweigert den Zugriff: Hat der Token Schreibrechte (Contents) für dieses Repository?");
  throw Object.assign(new Error("GitHub-Fehler " + res.status), { status: res.status });
}

const contents = (p) => `repos/${settings.ghRepo}/contents/${p}`;

function utf8ToB64(text) {
  const bytes = new TextEncoder().encode(text);
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function sha1(text) {
  const d = await crypto.subtle.digest("SHA-1", new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

async function shaOf(path) {
  if (shas.has(path)) return shas.get(path);
  try { const f = await gh(contents(path)); shas.set(path, f.sha); return f.sha; }
  catch (e) { if (e.notFound) { shas.set(path, null); return null; } throw e; }
}

async function putFile(path, b64, message) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const sha = await shaOf(path);
    try {
      const r = await gh(contents(path), { method: "PUT", body: { message, content: b64, ...(sha ? { sha } : {}) } });
      shas.set(path, r.content.sha);
      return;
    } catch (e) {
      if ((e.status === 409 || e.status === 422) && attempt === 0) { shas.delete(path); continue; }
      throw e;
    }
  }
}

/** Prüft Token und Repository; liefert, ob dort schon ein Katalog liegt. */
export async function check() {
  const repo = await gh(`repos/${settings.ghRepo}`).catch((e) => {
    throw e.notFound ? new Error(`Repository „${settings.ghRepo}“ nicht gefunden oder der Token hat keinen Zugriff.`) : e;
  });
  if (!repo.permissions?.push) throw new Error("Der Token darf in dieses Repository nicht schreiben (Contents: Read and write).");
  let remoteFiles = [];
  try { remoteFiles = await gh(contents(DIR)); } catch (e) { if (!e.notFound) throw e; }
  return { private: repo.private, hasCatalog: Array.isArray(remoteFiles) && remoteFiles.length > 0 };
}

function serialize() {
  const files = {};
  for (let i = 0; i < BUCKETS; i++) files[`${DIR}/platten-${String(i).padStart(2, "0")}.json`] = [];
  [...cat.state.records].sort((a, b) => a.id - b.id).forEach((r) => {
    const { _search, ...plain } = r;
    files[`${DIR}/platten-${String(r.id % BUCKETS).padStart(2, "0")}.json`].push(plain);
  });
  files[`${DIR}/playlisten.json`] = [...cat.state.playlists].sort((a, b) => a.id - b.id);
  return Object.fromEntries(Object.entries(files).map(([k, v]) => [k, JSON.stringify(v, null, 1)]));
}

let running = false, again = false, timer = null;

/** Sichert nach Änderungen mit kurzer Verzögerung (mehrere Änderungen werden zusammengefasst). */
export function schedule(delayMs = 15000) {
  if (!isConfigured()) return;
  clearTimeout(timer);
  setStatus("pending", "Änderungen werden gleich gesichert …");
  timer = setTimeout(() => syncNow(), delayMs);
}

export async function syncNow() {
  if (!isConfigured()) return;
  clearTimeout(timer);
  if (running) { again = true; return; }
  running = true;
  setStatus("syncing", "Sichere auf GitHub …");
  try {
    const hashes = settings.ghHashes;
    const files = serialize();
    let changed = 0;
    for (const [path, text] of Object.entries(files)) {
      const h = await sha1(text);
      if (hashes[path] === h) continue;
      if (text === "[]" && !hashes[path]) { hashes[path] = h; continue; } // leere Datei muss nicht angelegt werden
      await putFile(path, utf8ToB64(text), `Katalog: ${path.split("/")[1]} aktualisiert`);
      hashes[path] = h;
      settings.ghHashes = hashes;
      changed++;
    }
    // Eigene Coverfotos (je einmal hochladen)
    const uploaded = new Set(settings.ghPhotos);
    let photos = 0;
    for (const r of cat.state.records) {
      if (!r.hasPhoto || uploaded.has(r.id)) continue;
      const blob = await db.get("photos", r.id);
      if (blob) await putFile(`fotos/${r.id}.jpg`, await cat.blobToBase64(blob), `Foto zu ${r.artist} – ${r.title}`);
      uploaded.add(r.id);
      settings.ghPhotos = [...uploaded];
      if (++photos >= 25) { again = true; break; } // in Portionen, damit die App flüssig bleibt
    }
    settings.ghLastSync = Date.now();
    setStatus("ok", changed || photos ? "Auf GitHub gesichert." : "Alles gesichert.");
  } catch (e) {
    setStatus("error", e.message);
  } finally {
    running = false;
    if (again) { again = false; schedule(3000); }
  }
}

/** Ersetzt den Katalog auf dem Gerät durch den Stand auf GitHub. */
export async function restore(progress = () => {}) {
  progress("Lade Katalog von GitHub …");
  const list = await gh(contents(DIR)).catch((e) => { throw e.notFound ? new Error("Auf GitHub liegt noch kein Katalog.") : e; });
  const records = [], hashes = {};
  let playlists = [];
  for (const f of list.filter((f) => f.name.endsWith(".json"))) {
    const text = await (await gh(contents(f.path), { raw: true })).text();
    shas.set(f.path, f.sha);
    hashes[f.path] = await sha1(text);
    const data = JSON.parse(text);
    if (f.name === "playlisten.json") playlists = data; else records.push(...data);
  }
  await db.clear("records"); await db.clear("playlists"); await db.clear("photos");
  await db.bulkPut("records", records);
  await db.bulkPut("playlists", playlists);
  await cat.load();
  cat.forgetPhotos();
  settings.ghHashes = hashes;
  settings.ghPhotos = records.filter((r) => r.hasPhoto).map((r) => r.id);
  settings.ghLastSync = Date.now();
  setStatus("ok", `${records.length} Platten von GitHub geladen.`);
  downloadPhotos(records.filter((r) => r.hasPhoto).map((r) => r.id)); // im Hintergrund
  return records.length;
}

async function downloadPhotos(ids) {
  for (const id of ids) {
    try {
      const blob = await (await gh(contents(`fotos/${id}.jpg`), { raw: true })).blob();
      await db.put("photos", new Blob([blob], { type: "image/jpeg" }), id);
    } catch (e) { if (e.offline) return; }
  }
  cat.forgetPhotos();
}
