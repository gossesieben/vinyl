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

export async function search({ artist, title, catno, barcode, q, year, vinylOnly = true, type = "release" }) {
  const data = await get("database/search", {
    type, per_page: "50", artist, release_title: title, catno, barcode, q, year: type === "release" ? year : "",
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

const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]/g, "");

/** Bewertet einen Treffer: LPs/Alben nach vorne, Singles, Promos usw. nach hinten. */
function score(h, { title = "", catno = "", year = "" }) {
  const f = " " + h.format.toLowerCase() + " ";
  let s = 0;
  if (catno && norm(h.catno) && norm(h.catno) === norm(catno)) s += 100;
  if (year && String(h.year) === String(year)) s += 40;
  if (h.type === "master") s += 15;
  if (/\blp\b|album/.test(f)) s += 20;
  if (/single/.test(f)) s -= 30;
  if (/7"|\b7 inch|\b45 rpm/.test(f)) s -= 20;
  if (/maxi/.test(f)) s -= 15;
  if (/\bep\b/.test(f)) s -= 10;
  if (/promo/.test(f)) s -= 15;
  if (/test pressing|unofficial/.test(f)) s -= 25;
  if (title) {
    const t = norm(h.title.split(" - ").slice(1).join(" - ") || h.title);
    if (t === norm(title)) s += 10;
  }
  return s;
}

export function rank(hits, ctx) {
  return hits
    .map((h, i) => ({ h, i, s: score(h, ctx) }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map((x) => x.h);
}

/** Sucht schrittweise lockerer, bis etwas gefunden wird; Ergebnis ist sortiert. */
export async function smartSearch({ artist = "", title = "", catno = "", barcode = "", year = "" }) {
  const ctx = { title, catno, year };
  let r;
  if (barcode) { r = await search({ barcode, vinylOnly: false }); if (r.length) return rank(r, ctx); }
  if (catno) { r = await search({ artist, catno, year }); if (r.length) return rank(r, ctx); }
  if (artist || title) {
    const [rel, mas, loose] = await Promise.all([
      search({ artist, title, year }),
      search({ artist, title, type: "master" }).catch(() => []),
      search({ q: [artist, title].filter(Boolean).join(" "), year }).catch(() => []),
    ]);
    const seen = new Set();
    r = [...mas, ...rel, ...loose].filter((h) => !seen.has(h.type + h.id) && seen.add(h.type + h.id));
    if (r.length) return rank(r, ctx);
  }
  const q = [artist, title, catno].filter(Boolean).join(" ");
  if (!q) return [];
  r = await search({ q }); if (r.length) return rank(r, ctx);
  return rank(await search({ q, vinylOnly: false }), ctx);
}

/** Discogs-Link oder -Nummer → { type, id }; „m123“ oder /master/ = Originalausgabe. */
export function parseLink(text) {
  const t = String(text || "").trim();
  let m = t.match(/\/(master|release)s?\/(\d+)/i) || t.match(/^\[?([mr])(\d+)\]?$/i) || t.match(/^()(\d+)$/);
  if (!m) return null;
  return { type: /^m/i.test(m[1]) ? "master" : "release", id: Number(m[2]) };
}

/** Alle Vinyl-Pressungen eines Albums (Master), optional nur aus einem Jahr. */
export async function versions(masterId, { year = "" } = {}) {
  const out = [];
  for (let page = 1; page <= 5; page++) {
    const d = await get(`masters/${masterId}/versions`, { format: "Vinyl", released: year, per_page: "100", page: String(page), sort: "released", sort_order: "asc" });
    (d.versions || []).forEach((v) => out.push({
      id: v.id, type: "release", title: v.title || "", year: v.released || "", country: v.country || "",
      label: v.label || "", catno: v.catno || "", format: v.format || "", thumb: v.thumb || "",
    }));
    if (!d.pagination || page >= d.pagination.pages) break;
  }
  return out;
}

export const release = (id) => get("releases/" + id);
export const master = (id) => get("masters/" + id);
