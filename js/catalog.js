// Katalog-Logik: Import von Discogs, Suche, Struktur, Playlisten, Backup.
import { db } from "./db.js";
import * as discogs from "./discogs.js";
import * as mistral from "./mistral.js";

export const state = { records: [], playlists: [], loaded: false };
const changeListeners = new Set();
export const onChange = (fn) => changeListeners.add(fn);
const changed = () => changeListeners.forEach((fn) => fn());
const byId = new Map();

export async function load() {
  state.records = await db.all("records");
  state.playlists = (await db.all("playlists")).sort((a, b) => b.createdAt - a.createdAt);
  byId.clear();
  state.records.forEach(index);
  state.loaded = true;
}

function index(r) {
  r._search = [
    r.artist, r.title, r.year, r.originalYear, r.labels.join(" "), r.catnos.join(" "), r.country,
    r.genres.join(" "), r.styles.join(" "), r.formats, r.notes,
    r.tracks.map((t) => t.title + " " + t.artists).join(" "),
    r.credits.map((c) => c.name + " " + c.role).join(" "),
  ].filter(Boolean).join(" ").toLowerCase();
  byId.set(r.id, r);
}

export const getRecord = (id) => byId.get(Number(id));
export const displayYear = (r) => r.originalYear || r.year || null;
export const decadeOf = (r) => (displayYear(r) ? Math.floor(displayYear(r) / 10) * 10 + "er" : "Ohne Jahr");
export const sideOf = (pos) => (pos.match(/^[A-Za-z]+/)?.[0] || "").toUpperCase();

export const FACETS = {
  genre: { label: "Genre", values: (r) => r.genres },
  style: { label: "Stil", values: (r) => r.styles },
  decade: { label: "Jahrzehnt", values: (r) => [decadeOf(r)] },
  artist: { label: "Interpret", values: (r) => [r.artist] },
  musician: { label: "Musiker", values: (r) => r.musicians },
  label: { label: "Label", values: (r) => r.labels },
  country: { label: "Land", values: (r) => [r.country || "Unbekannt"] },
};

export function filterRecords({ query = "", facet, value, sort = "artist" }) {
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  let list = state.records.filter((r) =>
    (!facet || FACETS[facet].values(r).includes(value)) && terms.every((t) => r._search.includes(t)));
  const s = (x) => (x || "").toLowerCase().replace(/^the /, "");
  const cmp = {
    artist: (a, b) => s(a.artist).localeCompare(s(b.artist), "de") || (displayYear(a) || 9999) - (displayYear(b) || 9999),
    title: (a, b) => s(a.title).localeCompare(s(b.title), "de"),
    year: (a, b) => (displayYear(a) || 9999) - (displayYear(b) || 9999) || s(a.artist).localeCompare(s(b.artist), "de"),
    added: (a, b) => b.addedAt - a.addedAt,
  }[sort];
  return list.sort(cmp);
}

export function facetCounts(facet) {
  const m = new Map();
  state.records.forEach((r) => new Set(FACETS[facet].values(r)).forEach((v) => m.set(v, (m.get(v) || 0) + 1)));
  return [...m.entries()];
}

// ---------------- Foto ----------------

/** Verkleinert ein Foto (berücksichtigt die Ausrichtung) und liefert ein JPEG-Blob. */
export async function shrinkPhoto(file, maxSide) {
  const img = await decodeImage(file);
  const w = img.width || img.naturalWidth, h = img.height || img.naturalHeight;
  const scale = Math.min(1, maxSide / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * scale);
  c.height = Math.round(h * scale);
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  img.close?.();
  if (img.src) URL.revokeObjectURL(img.src);
  return new Promise((res) => c.toBlob(res, "image/jpeg", 0.85));
}

/** Liest ein Foto richtig gedreht ein – mit Ausweichwegen für ältere Chrome-Versionen. */
async function decodeImage(file) {
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {}
  // Älteres Chrome: ein <img> beachtet die Ausrichtung des Fotos (EXIF) von selbst.
  const img = new Image();
  img.src = URL.createObjectURL(file);
  try {
    await img.decode();
    return img;
  } catch {
    URL.revokeObjectURL(img.src);
    return createImageBitmap(file);
  }
}

export async function blobToBase64(blob) {
  const buf = new Uint8Array(await blob.arrayBuffer());
  let s = "";
  for (let i = 0; i < buf.length; i += 0x8000) s += String.fromCharCode(...buf.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function recognize(file) {
  const big = await shrinkPhoto(file, 1024);
  return mistral.recognizeCover(await blobToBase64(big));
}

// ---------------- Discogs-Import ----------------

const clean = (n = "") => n.replace(/\s*\(\d+\)$/, "").replace(/\*$/, "").trim();

function artistString(arr = []) {
  return arr.map((a, i) => {
    const name = clean(a.anv || a.name);
    const join = (a.join || "").trim();
    if (i === arr.length - 1) return name;
    return name + (!join || join === "," ? ", " : ` ${join} `);
  }).join("").trim();
}

function parseDuration(s = "") {
  const p = s.split(":").map(Number).filter((n) => !isNaN(n));
  if (!p.length || !s) return null;
  return p.reduce((a, b) => a * 60 + b, 0) || null;
}

export async function findByDiscogsId(id) {
  return state.records.find((r) => r.discogsId === id) || null;
}

/** Holt alle Daten eines Treffers von Discogs und speichert die Platte. */
export async function importHit(hit, photoBlob, existingId) {
  let releaseId = hit.id, originalYear = null;
  if (hit.type === "master") {
    const m = await discogs.master(hit.id);
    releaseId = m.main_release;
    originalYear = m.year || null;
  }
  return importRelease(releaseId, photoBlob, existingId, originalYear);
}

export async function importRelease(releaseId, photoBlob, existingId, knownOriginalYear) {
  const r = await discogs.release(releaseId);
  let originalYear = knownOriginalYear || null;
  if (!originalYear && r.master_id) {
    try { originalYear = (await discogs.master(r.master_id)).year || null; } catch {}
  }
  const credits = (r.extraartists || []).map((a) => ({ name: clean(a.name), role: a.role || "", tracks: a.tracks || "" }));
  const tracks = [];
  const addTrack = (t, prefix) => {
    const tc = t.extraartists || [];
    tc.forEach((a) => credits.push({ name: clean(a.name), role: a.role || "", tracks: t.position || "" }));
    tracks.push({
      pos: t.position || "",
      title: [prefix, t.title].filter(Boolean).join(" – "),
      dur: parseDuration(t.duration),
      artists: artistString(t.artists),
      credits: tc.map((a) => `${a.role}: ${clean(a.name)}`).join(", "),
    });
  };
  (r.tracklist || []).forEach((t) => {
    if (t.type_ === "heading") return;
    if (t.type_ === "index" && t.sub_tracks?.length) t.sub_tracks.forEach((s) => addTrack(s, t.title));
    else addTrack(t, null);
  });
  const artist = artistString(r.artists) || "Unbekannt";
  const images = r.images || [];
  const cover = (images.find((i) => i.type === "primary") || images[0])?.uri || r.thumb || "";
  const old = existingId ? getRecord(existingId) : null;
  const rec = {
    discogsId: r.id,
    masterId: r.master_id || null,
    artist,
    title: r.title || "",
    year: r.year || null,
    originalYear,
    labels: [...new Set((r.labels || []).map((l) => clean(l.name)))],
    catnos: [...new Set((r.labels || []).map((l) => l.catno).filter((c) => c && c !== "none"))],
    country: r.country || "",
    genres: r.genres || [],
    styles: r.styles || [],
    formats: (r.formats || []).map((f) =>
      [(f.qty && f.qty !== "1" ? f.qty + "× " : "") + f.name, ...(f.descriptions || [])].join(", ")).join(" / "),
    musicians: [...new Set([...credits.map((c) => c.name), ...tracks.flatMap((t) => t.artists.split(", "))])]
      .filter((n) => n && n !== artist),
    coverUrl: cover,
    discogsUrl: r.uri || "",
    notes: old?.notes || "",
    rating: old?.rating || 0,
    addedAt: old?.addedAt || Date.now(),
    hasPhoto: !!(photoBlob || old?.hasPhoto),
    tracks,
    credits,
  };
  if (old) rec.id = old.id;
  const id = await db.put("records", rec);
  rec.id = id;
  if (photoBlob) await db.put("photos", await shrinkPhoto(photoBlob, 500), id);
  if (old) state.records = state.records.map((x) => (x.id === id ? rec : x));
  else state.records.push(rec);
  index(rec);
  changed();
  return rec;
}

export async function saveRecord(rec) {
  const { _search, ...plain } = rec;
  await db.put("records", plain);
  index(rec);
  changed();
}

export async function deleteRecord(id) {
  await db.del("records", id);
  await db.del("photos", id);
  state.records = state.records.filter((r) => r.id !== id);
  byId.delete(id);
  for (const p of state.playlists) {
    const before = p.items.length;
    p.items = p.items.filter((i) => i.r !== id);
    if (p.items.length !== before) await db.put("playlists", p);
  }
  changed();
}

const photoUrls = new Map();
export function forgetPhotos() { photoUrls.forEach((u) => u && URL.revokeObjectURL(u)); photoUrls.clear(); }
export async function photoUrl(id) {
  if (photoUrls.has(id)) return photoUrls.get(id);
  const b = await db.get("photos", id);
  const u = b ? URL.createObjectURL(b) : null;
  photoUrls.set(id, u);
  return u;
}

// ---------------- Playlisten ----------------

export const getPlaylist = (id) => state.playlists.find((p) => p.id === Number(id));

export async function createPlaylist(name, description = "", kind = "manuell", items = []) {
  const p = { name, description, kind, createdAt: Date.now(), items };
  p.id = await db.put("playlists", p);
  state.playlists.unshift(p);
  changed();
  return p;
}

export async function savePlaylist(p) { await db.put("playlists", p); changed(); }

export async function deletePlaylist(id) {
  await db.del("playlists", id);
  state.playlists = state.playlists.filter((p) => p.id !== id);
  changed();
}

export async function addToPlaylist(p, items) {
  const have = new Set(p.items.map((i) => i.r + ":" + i.p));
  items.forEach((i) => { if (!have.has(i.r + ":" + i.p)) p.items.push(i); });
  await savePlaylist(p);
}

/** Löst Playlist-Einträge zu Platte + Song auf (Einträge gelöschter Songs fallen weg). */
export function resolveItems(p) {
  return p.items.map((i) => {
    const r = getRecord(i.r);
    const t = r?.tracks.find((t) => t.pos === i.p);
    return r && t ? { ...i, rec: r, track: t, side: sideOf(t.pos) } : null;
  }).filter(Boolean);
}

/** Aufeinanderfolgende Songs derselben Plattenseite zu Blöcken zusammenfassen. */
export function blocksOf(items) {
  const out = [];
  items.forEach((it) => {
    const lastBlock = out[out.length - 1];
    const last = lastBlock && lastBlock[lastBlock.length - 1];
    if (last && last.r === it.r && last.side === it.side) lastBlock.push(it); else out.push([it]);
  });
  return out;
}

const posKey = (pos) => {
  const m = pos.match(/^([A-Za-z]*)(\d*)/);
  return (m[1] || "").toUpperCase() + String(Number(m[2] || 0)).padStart(3, "0") + pos;
};

export async function sortByRecord(p) {
  const order = [...new Set(p.items.map((i) => i.r))];
  p.items.sort((a, b) => order.indexOf(a.r) - order.indexOf(b.r) || posKey(a.p).localeCompare(posKey(b.p)));
  await savePlaylist(p);
}

const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

export async function generateRulePlaylist(rules) {
  const terms = rules.text.toLowerCase().split(/\s+/).filter(Boolean);
  const recs = shuffle(state.records.filter((r) =>
    (!rules.genres.length || r.genres.some((g) => rules.genres.includes(g))) &&
    (!rules.styles.length || r.styles.some((s) => rules.styles.includes(s))) &&
    (!rules.decades.length || rules.decades.includes(decadeOf(r))) &&
    (r.rating || 0) >= rules.minRating &&
    terms.every((t) => r._search.includes(t))));
  if (!recs.length) throw new Error("Keine Platten passen zu diesen Kriterien.");
  const target = rules.minutes * 60;
  let total = 0;
  const items = [];
  for (const r of recs) {
    if (total >= target) break;
    if (!r.tracks.length) continue;
    const sides = Object.values(Object.groupBy ? Object.groupBy(r.tracks, (t) => sideOf(t.pos))
      : r.tracks.reduce((m, t) => ((m[sideOf(t.pos)] = m[sideOf(t.pos)] || []).push(t), m), {}));
    const side = sides[Math.floor(Math.random() * sides.length)];
    const start = Math.floor(Math.random() * Math.max(1, side.length - rules.perRecord + 1));
    for (const t of side.slice(start, start + rules.perRecord)) {
      if (total >= target) break;
      items.push({ r: r.id, p: t.pos });
      total += t.dur || 240;
    }
  }
  if (!items.length) throw new Error("Die passenden Platten haben keine Songliste.");
  const desc = [rules.genres.join(", "), rules.styles.join(", "), rules.decades.join(", "),
    rules.text && `„${rules.text}“`, `ca. ${rules.minutes} Min.`].filter(Boolean).join(" · ");
  return createPlaylist(rules.name, desc, "regeln", items);
}

export async function generateAiPlaylist(occasion, minutes, progress) {
  if (!state.records.length) throw new Error("Der Katalog ist noch leer.");
  progress(`Mistral sucht passende Platten aus ${state.records.length} …`);
  const lines = state.records.map((r) =>
    [r.id, r.artist, r.title, displayYear(r) || "", r.genres.join(", "), r.styles.join(", ")].join(" | ")).join("\n");
  const ids = [...new Set(await mistral.pickRecords(occasion, minutes, lines))].filter((id) => getRecord(id));
  if (!ids.length) throw new Error("Mistral hat keine passenden Platten gefunden.");
  progress(`Mistral stellt Songs aus ${ids.length} Platten zusammen …`);
  const songLines = [];
  ids.forEach((id) => {
    const r = getRecord(id);
    r.tracks.forEach((t) => songLines.push(
      [`${r.id}:${t.pos}`, t.artists || r.artist, r.title, t.pos, t.title, fmtDur(t.dur)].join(" | ")));
  });
  const res = await mistral.pickTracks(occasion, minutes, songLines.join("\n"));
  const valid = new Set(songLines.map((l) => l.split(" | ")[0]));
  const items = [...new Set(res.song_ids || [])].filter((s) => valid.has(s)).map((s) => {
    const i = s.indexOf(":");
    return { r: Number(s.slice(0, i)), p: s.slice(i + 1) };
  });
  if (!items.length) throw new Error("Mistral hat keine Songs ausgewählt.");
  return createPlaylist(res.name || occasion.slice(0, 40), res.description || occasion, "ki", items);
}

// ---------------- Formatierung ----------------

export const fmtDur = (s) => (s ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}` : "");
export const fmtTotal = (s) => {
  const h = Math.floor(s / 3600), m = Math.round((s % 3600) / 60);
  return h ? `${h} Std. ${m} Min.` : `${m} Min.`;
};

// ---------------- Backup ----------------

export async function backupJson(withPhotos) {
  const records = state.records.map(({ _search, ...r }) => r);
  const photos = {};
  if (withPhotos) {
    for (const r of records) {
      if (!r.hasPhoto) continue;
      const b = await db.get("photos", r.id);
      if (b) photos[r.id] = await blobToBase64(b);
    }
  }
  return JSON.stringify({ app: "vinylkatalog", version: 1, exportedAt: new Date().toISOString(), records, playlists: state.playlists, photos });
}

export async function restoreJson(text) {
  const b = JSON.parse(text);
  if (b.app !== "vinylkatalog" || !Array.isArray(b.records)) throw new Error("Das ist keine Vinyl-Katalog-Sicherung.");
  await db.clear("records"); await db.clear("playlists"); await db.clear("photos");
  await db.bulkPut("records", b.records);
  await db.bulkPut("playlists", b.playlists || []);
  for (const [id, data] of Object.entries(b.photos || {})) {
    const bin = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    await db.put("photos", new Blob([bin], { type: "image/jpeg" }), Number(id));
  }
  photoUrls.clear();
  await load();
  changed();
  return b.records.length;
}

export function csv() {
  const q = (s) => `"${String(s ?? "").replace(/"/g, '""')}"`;
  const head = "Interpret;Titel;Jahr;Erstveröffentlichung;Label;Katalognummer;Land;Genre;Stil;Format;Beteiligte;Songs;Bewertung;Notizen;Discogs";
  const rows = filterRecords({}).map((r) => [
    r.artist, r.title, r.year, r.originalYear, r.labels.join(", "), r.catnos.join(", "), r.country,
    r.genres.join(", "), r.styles.join(", "), r.formats, r.musicians.join(", "),
    r.tracks.map((t) => `${t.pos} ${t.title}`).join(" | "), r.rating, r.notes, r.discogsUrl,
  ].map(q).join(";"));
  return "﻿" + [head, ...rows].join("\n");
}
