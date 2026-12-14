// Discogs-API (https://www.discogs.com/developers). Token als Parameter -> einfache GET-Anfragen ohne Preflight.
import { settings } from "./settings.js";

const BASE = "https://api.discogs.com/";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function get(path, params = {}) {
  const token = settings.discogsToken;
  if (!token) throw new Error("Kein Discogs-Token hinterlegt (Einstellungen).");
  const url = new URL(path, BASE);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  url.searchParams.set("token", token);
  for (let attempt = 0; ; attempt++) {
    let res;
    try {
      res = await fetch(url);
    } catch (e) {
      throw new Error("Discogs ist nicht erreichbar (keine Internetverbindung?).");
    }
    if (res.ok) return res.json();
    if (res.status === 429 && attempt < 4) { await sleep(5000 * (attempt + 1)); continue; }
    if (res.status === 401) throw new Error("Discogs-Token ist ungültig.");
    if (res.status === 404) throw new Error("Bei Discogs nicht gefunden.");
    throw new Error("Discogs-Fehler " + res.status);
  }
}

export async function search({ artist, title, catno, barcode, q, vinylOnly = true, type = "release" }) {
  const data = await get("database/search", {
    type, per_page: "25", artist, release_title: title, catno, barcode, q,
    format: vinylOnly ? "Vinyl" : "",
  });
  return (data.results || []).map((o) => ({
    id: o.id,
    type: o.type || type,
    title: o.title || "",
    year: o.year || "",
    country: o.country || "",
    label: [...new Set(o.label || [])].slice(0, 2).join(", "),
    catno: o.catno || "",
    format: [...new Set(o.format || [])].join(", "),
    thumb: o.thumb || o.cover_image || "",
  }));
}

/** Sucht schrittweise lockerer, bis etwas gefunden wird. */
export async function smartSearch({ artist = "", title = "", catno = "", barcode = "" }) {
  let r;
  if (barcode) { r = await search({ barcode, vinylOnly: false }); if (r.length) return r; }
  if (catno) { r = await search({ artist, catno }); if (r.length) return r; }
  if (artist || title) {
    r = await search({ artist, title }); if (r.length) return r;
    r = await search({ artist, title, type: "master" }); if (r.length) return r;
  }
  const q = [artist, title, catno].filter(Boolean).join(" ");
  if (!q) return [];
  r = await search({ q }); if (r.length) return r;
  return search({ q, vinylOnly: false });
}

export const release = (id) => get("releases/" + id);
export const master = (id) => get("masters/" + id);
