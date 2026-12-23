// Oberfläche: einfache Seitensteuerung über den Teil der Adresse nach "#".
import * as cat from "./catalog.js";
import { smartSearch, parseLink, versions } from "./discogs.js";
import * as mistral from "./mistral.js";
import * as gh from "./github.js";
import { settings, MODEL_LARGE, MODEL_SMALL } from "./settings.js";
const APP_VERSION = "2026-12-23a";

const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const view = $("#view");
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const safeUrl = (u) => (/^https:\/\//.test(u || "") ? u : "");
const ICON = {
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 4v7h-7"/></svg>',
  open: '<svg viewBox="0 0 24 24"><path d="M14 4h6v6M20 4l-9 9M18 14v6H4V6h6"/></svg>',
  trash: '<svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/></svg>',
  plus: '<svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg>',
  edit: '<svg viewBox="0 0 24 24"><path d="M4 20h4L19 9l-4-4L4 16z"/></svg>',
  sort: '<svg viewBox="0 0 24 24"><path d="M4 6h10M4 12h7M4 18h4M17 5v14M14 16l3 3 3-3"/></svg>',
  share: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="2.5"/><circle cx="18" cy="6" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="m8.2 10.8 7.6-3.6M8.2 13.2l7.6 3.6"/></svg>',
  camera: '<svg viewBox="0 0 24 24"><path d="M4 8h3l2-3h6l2 3h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>',
  search: '<svg viewBox="0 0 24 24"><circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/></svg>',
  spark: '<svg viewBox="0 0 24 24"><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/></svg>',
};

function toast(msg) {
  const t = $("#toast");
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.hidden = true), 3500);
}

function header(title, { sub = "", back = false, actions = "" } = {}) {
  $("#title").textContent = title;
  $("#subtitle").textContent = sub;
  $("#back").hidden = !back;
  $("#actions").innerHTML = actions;
  document.title = title === "Vinyl-Katalog" ? title : `${title} – Vinyl-Katalog`;
}
$("#back").onclick = () => (history.length > 1 ? history.back() : (location.hash = "#catalog"));

function coverImg(r, cls = "") {
  const src = safeUrl(r.coverUrl || r.thumb);
  if (src) return `<img class="cover ${cls}" src="${esc(src)}" alt="" loading="lazy" referrerpolicy="no-referrer">`;
  return `<img class="cover ${cls}" alt="" ${r.hasPhoto ? `data-photo="${r.id}"` : ""}>`;
}
async function fillPhotos() {
  for (const img of $$("img[data-photo]")) {
    const u = await cat.photoUrl(Number(img.dataset.photo));
    if (u) img.src = u;
  }
}

function busyHtml(text) { return `<div class="row"><div class="spinner"></div><span>${esc(text)}</span></div>`; }

// ============ Katalog ============
const catalogState = { query: "", sort: "artist", shown: 150 };
const SORTS = { artist: "Interpret", title: "Titel", year: "Jahr", added: "Neueste" };

function recordItem(r) {
  const l3 = [cat.displayYear(r), r.labels[0], r.genres[0]].filter(Boolean).join(" · ") + (r.rating ? "  " + "★".repeat(r.rating) : "");
  return `<a class="item" href="#record/${r.id}">${coverImg(r)}<span class="txt"><b>${esc(r.title)}</b><span class="l2">${esc(r.artist)}</span><span class="l3">${esc(l3)}</span></span></a>`;
}

// Sprungmarke einer Platte für die Leiste am Rand: Anfangsbuchstabe bzw. Jahrzehnt
function jumpKey(r, sort) {
  if (sort === "year") { const y = cat.displayYear(r); return y ? `'${String(Math.floor(y / 10) * 10).slice(2)}` : "?"; }
  const c = (sort === "title" ? r.title : r.artist).toLowerCase().replace(/^the /, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").charAt(0).toUpperCase();
  return c >= "A" && c <= "Z" ? c : "#";
}
const LETTERS = ["#", ..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"];

function indexBar(list, sort, jump) {
  document.getElementById("azbar")?.remove();
  if (!["artist", "title", "year"].includes(sort) || !list.length) { view.classList.remove("withbar"); return; }
  const first = new Map();
  list.forEach((r, i) => { const k = jumpKey(r, sort); if (!first.has(k)) first.set(k, i); });
  const keys = sort === "year" ? [...first.keys()] : LETTERS;
  const bar = document.createElement("div");
  bar.id = "azbar";
  bar.setAttribute("aria-label", "Schnell springen");
  bar.innerHTML = keys.map((k) => `<span data-k="${esc(k)}" class="${first.has(k) ? "" : "off"}">${esc(k)}</span>`).join("") + `<b id="azbubble" hidden></b>`;
  view.appendChild(bar);
  view.classList.add("withbar");
  const bubble = $("#azbubble");
  let last = null, hideT;
  const go = (k) => {
    if (!k || k === last) return;
    last = k;
    // Fehlender Buchstabe: zum nächsten vorhandenen springen (wie beim iPhone)
    let i = keys.indexOf(k), idx;
    while (i < keys.length && idx === undefined) idx = first.get(keys[i++]);
    if (idx === undefined) idx = list.length - 1;
    bubble.textContent = k; bubble.hidden = false;
    clearTimeout(hideT); hideT = setTimeout(() => (bubble.hidden = true), 700);
    if (navigator.vibrate) try { navigator.vibrate(5); } catch {}
    jump(idx);
  };
  const at = (e) => { const el = document.elementFromPoint(e.clientX, e.clientY); return el?.dataset?.k; };
  bar.addEventListener("pointerdown", (e) => { e.preventDefault(); last = null; bar.setPointerCapture?.(e.pointerId); go(at(e)); });
  bar.addEventListener("pointermove", (e) => { if (e.buttons || e.pointerType === "touch") go(at(e)); });
  bar.addEventListener("pointerup", () => (last = null));
}

function renderCatalog(facet, value) {
  const f = facet && cat.FACETS[facet];
  const list = cat.filterRecords({ query: catalogState.query, facet: f ? facet : null, value, sort: catalogState.sort });
  header(f ? `${f.label}: ${value}` : "Vinyl-Katalog", { sub: `${list.length} von ${cat.state.records.length} Platten`, back: !!f });
  if (!cat.state.records.length) {
    view.innerHTML = `<div class="empty"><p><b>Noch keine Platten im Katalog.</b></p>
      <p>Trage zuerst unter „Mehr“ deinen Discogs-Token und deinen Mistral-Zugang ein. Dann tippe unten auf „Erfassen“ und fotografiere ein Cover.</p>
      <p><a class="btn" href="#settings">Zu den Einstellungen</a></p>
      ${gh.isConfigured() ? `<p><button class="btn primary" id="ghload">Katalog von GitHub laden</button></p>` : ""}</div>`;
    $("#ghload")?.addEventListener("click", async () => {
      try { toast(`${await gh.restore(toast)} Platten geladen`); route(); } catch (e) { toast(e.message); }
    });
    return;
  }
  view.innerHTML = `
    <input type="search" id="q" placeholder="Suche: Interpret, Song, Musiker, Label, Jahr …" value="${esc(catalogState.query)}" aria-label="Suche">
    <div class="chips scroll">${Object.entries(SORTS).map(([k, l]) => `<button class="chip ${catalogState.sort === k ? "on" : ""}" data-sort="${k}">${l}</button>`).join("")}
      ${f ? `<a class="chip" href="#catalog">✕ Filter entfernen</a>` : ""}</div>
    <div id="results"></div>`;
  const draw = () => {
    const l = cat.filterRecords({ query: catalogState.query, facet: f ? facet : null, value, sort: catalogState.sort });
    $("#subtitle").textContent = `${l.length} von ${cat.state.records.length} Platten`;
    $("#results").innerHTML = (l.length ? "" : `<p class="empty">Nichts gefunden.</p>`) +
      `<div class="list">${l.slice(0, catalogState.shown).map(recordItem).join("")}</div>` +
      (l.length > catalogState.shown ? `<p style="text-align:center"><button class="btn" id="more">Weitere ${Math.min(150, l.length - catalogState.shown)} anzeigen</button></p>` : "");
    $("#more")?.addEventListener("click", () => { catalogState.shown += 150; draw(); });
    fillPhotos();
    indexBar(l, catalogState.sort, (idx) => {
      if (idx >= catalogState.shown) { catalogState.shown = Math.ceil((idx + 1) / 150) * 150; draw(); }
      const el = $$("#results .list .item")[idx];
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY - $("#top").offsetHeight - 4;
      window.scrollTo(0, Math.max(0, top));
    });
  };
  $("#q").addEventListener("input", (e) => { catalogState.query = e.target.value; catalogState.shown = 150; draw(); });
  $$("[data-sort]").forEach((b) => b.addEventListener("click", () => {
    catalogState.sort = b.dataset.sort;
    $$("[data-sort]").forEach((x) => x.classList.toggle("on", x === b));
    draw();
  }));
  draw();
}

// ============ Struktur ============
let browseFacet = "genre", browseByCount = true;
function renderBrowse() {
  header("Sammlung strukturiert", { sub: `${cat.state.records.length} Platten` });
  const draw = () => {
    let rows = cat.facetCounts(browseFacet);
    if (browseFacet === "decade") rows.sort((a, b) => a[0].localeCompare(b[0]));
    else if (browseByCount) rows.sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "de"));
    else rows.sort((a, b) => a[0].localeCompare(b[0], "de"));
    view.innerHTML = `
      <div class="chips scroll">${Object.entries(cat.FACETS).map(([k, f]) => `<button class="chip ${k === browseFacet ? "on" : ""}" data-f="${k}">${f.label}</button>`).join("")}</div>
      ${browseFacet !== "decade" ? `<div class="chips"><button class="chip ${browseByCount ? "on" : ""}" data-c="1">Nach Anzahl</button><button class="chip ${!browseByCount ? "on" : ""}" data-c="0">A–Z</button></div>` : ""}
      ${rows.length ? "" : `<p class="empty">Noch keine Daten.</p>`}
      <div class="list">${rows.map(([v, n]) => `<a class="item" href="#catalog/${browseFacet}/${encodeURIComponent(v)}"><span class="txt">${esc(v)}</span><span class="count">${n}</span></a>`).join("")}</div>`;
    $$("[data-f]").forEach((b) => b.addEventListener("click", () => { browseFacet = b.dataset.f; draw(); }));
    $$("[data-c]").forEach((b) => b.addEventListener("click", () => { browseByCount = b.dataset.c === "1"; draw(); }));
  };
  draw();
}

// ============ Platte ============
function renderRecord(id) {
  const r = cat.getRecord(id);
  if (!r) { header("Nicht gefunden", { back: true }); view.innerHTML = `<p class="empty">Diese Platte gibt es nicht (mehr).</p>`; return; }
  header(r.title, {
    back: true,
    actions: (r.discogsId ? `<button class="icon" id="refresh" aria-label="Von Discogs aktualisieren" title="Von Discogs aktualisieren">${ICON.refresh}</button>` : "") +
      (safeUrl(r.discogsUrl) ? `<a class="icon btn-a" href="${esc(r.discogsUrl)}" target="_blank" rel="noopener" aria-label="Auf Discogs öffnen" style="display:grid;place-items:center;width:44px;height:44px;color:var(--ink)">${ICON.open}</a>` : "") +
      `<button class="icon" id="del" aria-label="Löschen" title="Löschen">${ICON.trash}</button>`,
  });
  const total = r.tracks.reduce((s, t) => s + (t.dur || 0), 0);
  const people = {};
  r.credits.forEach((c) => (people[c.name] = people[c.name] || []).push(c.role + (c.tracks ? ` (${c.tracks})` : "")));
  view.innerHTML = `
    <div class="detail">
      ${coverImg(r, "big")}
      <div class="info">
        <h2>${esc(r.title)}</h2>
        <a class="artistlink" href="#catalog/artist/${encodeURIComponent(r.artist)}">${esc(r.artist)}</a>
        <div class="meta">
          ${r.originalYear ? `<div>Erstveröffentlichung: ${esc(r.originalYear)}</div>` : ""}
          ${r.year ? `<div>Diese Pressung: ${esc(r.year)}${r.country ? " · " + esc(r.country) : ""}</div>` : ""}
          ${r.formats ? `<div>${esc(r.formats)}</div>` : ""}
          ${r.labels.map((l) => `<div>Label: <a href="#catalog/label/${encodeURIComponent(l)}">${esc(l)}</a></div>`).join("")}
          ${r.catnos.length ? `<div>Katalognummer: ${esc(r.catnos.join(", "))}</div>` : ""}
        </div>
        <button class="btn" id="other" style="margin-top:8px">Andere Ausgabe wählen</button>
        <div class="stars" aria-label="Bewertung">${[1, 2, 3, 4, 5].map((s) => `<button data-star="${s}" aria-label="${s} Sterne">${s <= (r.rating || 0) ? "★" : "☆"}</button>`).join("")}</div>
      </div>
    </div>
    <div class="chips">${r.genres.map((g) => `<a class="chip" href="#catalog/genre/${encodeURIComponent(g)}">${esc(g)}</a>`).join("")}${r.styles.map((s) => `<a class="chip" href="#catalog/style/${encodeURIComponent(s)}">${esc(s)}</a>`).join("")}</div>
    <label class="field" for="notes">Notizen (Zustand, Fundort, …)</label>
    <textarea id="notes" rows="2">${esc(r.notes)}</textarea>
    <div class="row" style="justify-content:space-between"><h2>Songs${total ? " · " + cat.fmtTotal(total) : ""}</h2>
      ${r.tracks.length ? `<button class="btn" id="addall">${ICON.plus} Alle zur Playlist</button>` : ""}</div>
    <div class="list tracks">${r.tracks.map((t, i) => `
      <div class="item"><span class="pos">${esc(t.pos)}</span>
        <span class="txt"><b>${esc(t.title)}</b>${t.artists && t.artists !== r.artist ? `<span class="l3">${esc(t.artists)}</span>` : ""}${t.credits ? `<span class="l3">${esc(t.credits)}</span>` : ""}</span>
        <span class="dur">${cat.fmtDur(t.dur)}</span>
        <button class="icon" data-add="${i}" aria-label="Zur Playlist">${ICON.plus}</button></div>`).join("") || `<p class="hint">Keine Songliste vorhanden.</p>`}</div>
    ${Object.keys(people).length ? `<h2>Beteiligte</h2><div class="list">${Object.entries(people).map(([n, roles]) =>
      `<a class="item" href="#catalog/musician/${encodeURIComponent(n)}"><span class="txt"><b>${esc(n)}</b><span class="l3" style="white-space:normal">${esc(roles.join(", "))}</span></span></a>`).join("")}</div>` : ""}`;
  fillPhotos();
  $$("[data-star]").forEach((b) => b.addEventListener("click", async () => {
    const s = Number(b.dataset.star);
    r.rating = r.rating === s ? 0 : s;
    await cat.saveRecord(r);
    $$("[data-star]").forEach((x) => (x.textContent = Number(x.dataset.star) <= r.rating ? "★" : "☆"));
  }));
  $("#notes").addEventListener("change", async (e) => { r.notes = e.target.value; await cat.saveRecord(r); toast("Notiz gespeichert"); });
  $$("[data-add]").forEach((b) => b.addEventListener("click", () => addToPlaylistDialog([{ r: r.id, p: r.tracks[Number(b.dataset.add)].pos }])));
  $("#addall")?.addEventListener("click", () => addToPlaylistDialog(r.tracks.map((t) => ({ r: r.id, p: t.pos }))));
  $("#other").addEventListener("click", () => {
    resetScan();
    Object.assign(scan.fields, { artist: r.artist.replace(/\s*\(\d+\)$/, ""), title: r.title.replace(/\s*[([].*?[)\]]\s*/g, " ").trim() || r.title, catno: "", barcode: "", year: "" });
    scan.replaceId = r.id;
    location.hash = "#scan";
    runSearch(false);
  });
  $("#del").addEventListener("click", async () => {
    if (await confirmDialog("Platte löschen?", `„${r.title}“ wird aus dem Katalog und allen Playlisten entfernt.`, "Löschen")) {
      await cat.deleteRecord(r.id);
      toast("Gelöscht");
      location.hash = "#catalog";
    }
  });
  $("#refresh")?.addEventListener("click", async () => {
    toast("Aktualisiere von Discogs …");
    try { await cat.importRelease(r.discogsId, null, r.id); toast("Aktualisiert"); route(); } catch (e) { toast(e.message); }
  });
}

// ============ Dialoge ============
function openDialog(html) {
  const d = document.createElement("dialog");
  d.innerHTML = html;
  document.body.appendChild(d);
  d.addEventListener("close", () => d.remove());
  d.showModal();
  return d;
}

function confirmDialog(title, text, okLabel) {
  return new Promise((resolve) => {
    const d = openDialog(`<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="row" style="justify-content:flex-end">
      <button class="btn" data-x="0">Abbrechen</button><button class="btn primary" data-x="1">${esc(okLabel)}</button></div>`);
    $$("[data-x]", d).forEach((b) => b.addEventListener("click", () => { d.close(); resolve(b.dataset.x === "1"); }));
    d.addEventListener("cancel", () => resolve(false));
  });
}

function choiceDialog(title, text, options) {
  return new Promise((resolve) => {
    const d = openDialog(`<h3>${esc(title)}</h3><p>${esc(text)}</p><div class="row" style="justify-content:flex-end">
      ${options.map(([v, l], i) => `<button class="btn ${i === options.length - 1 ? "primary" : ""}" data-v="${esc(v)}">${esc(l)}</button>`).join("")}</div>`);
    $$("[data-v]", d).forEach((b) => b.addEventListener("click", () => { d.close(); resolve(b.dataset.v); }));
    d.addEventListener("cancel", () => resolve(null));
  });
}

function promptDialog(title, value, okLabel) {
  return new Promise((resolve) => {
    const d = openDialog(`<h3>${esc(title)}</h3><input type="text" id="pd" value="${esc(value)}"><div class="row" style="justify-content:flex-end;margin-top:12px">
      <button class="btn" data-x="0">Abbrechen</button><button class="btn primary" data-x="1">${esc(okLabel)}</button></div>`);
    $$("[data-x]", d).forEach((b) => b.addEventListener("click", () => { const v = $("#pd", d).value.trim(); d.close(); resolve(b.dataset.x === "1" && v ? v : null); }));
    d.addEventListener("cancel", () => resolve(null));
    $("#pd", d).focus();
  });
}

function addToPlaylistDialog(items) {
  const d = openDialog(`<h3>Zur Playlist hinzufügen</h3>
    <div class="list">${cat.state.playlists.map((p) => `<button class="item" style="width:100%;background:none;border-width:0 0 1px" data-p="${p.id}"><span class="txt">${esc(p.name)}</span><span class="count">${p.items.length}</span></button>`).join("")}</div>
    <label class="field" for="np">Neue Playlist</label><input type="text" id="np" placeholder="Name">
    <div class="row" style="justify-content:flex-end;margin-top:12px"><button class="btn" data-x>Abbrechen</button><button class="btn primary" id="npok">Neu anlegen</button></div>`);
  $$("[data-p]", d).forEach((b) => b.addEventListener("click", async () => {
    const p = cat.getPlaylist(b.dataset.p);
    await cat.addToPlaylist(p, items);
    d.close(); toast(`Zu „${p.name}“ hinzugefügt`);
  }));
  $("[data-x]", d).addEventListener("click", () => d.close());
  $("#npok", d).addEventListener("click", async () => {
    const name = $("#np", d).value.trim();
    if (!name) return $("#np", d).focus();
    await cat.createPlaylist(name, "", "manuell", items);
    d.close(); toast(`Playlist „${name}“ angelegt`);
  });
}

// ============ Erfassen ============
const scan = { photo: null, photoUrl: "", fields: { artist: "", title: "", catno: "", barcode: "", year: "" }, note: "", hits: null, busy: "", error: "", saved: null };
function resetScan() {
  if (scan.photoUrl) URL.revokeObjectURL(scan.photoUrl);
  Object.assign(scan, { photo: null, photoUrl: "", fields: { artist: "", title: "", catno: "", barcode: "", year: "" }, note: "", hits: null, busy: "", error: "", saved: null, replaceId: null });
}

function renderScan() {
  header("Platte erfassen", { sub: `${cat.state.records.length} Platten im Katalog` });
  const f = scan.fields;
  const missing = [!settings.discogsToken && "Discogs-Token", !mistral.isConfigured() && "Mistral-Zugang"].filter(Boolean);
  view.innerHTML = `
    ${missing.length ? `<div class="card err">Es fehlt: ${missing.join(" und ")}. <a href="#settings">Jetzt eintragen</a></div>` : ""}
    <div class="scanbox">
      ${scan.photoUrl ? `<img class="cover mid" src="${scan.photoUrl}" alt="Dein Foto">` : `<div class="cover mid"></div>`}
      <div>
        <label class="btn primary filebtn">${ICON.camera} ${scan.photo ? "Neues Foto" : "Cover fotografieren"}
          <input type="file" id="cam" accept="image/*" capture="environment"></label>
        <p class="hint">Cover gerade und formatfüllend, ohne Spiegelungen. Bei schwierigen Fällen die Rückseite mit Katalognummer fotografieren.</p>
      </div>
    </div>
    ${scan.saved ? `<div class="card"><b>${esc(scan.saved.msg)}</b><div class="row" style="margin-top:10px">
        <label class="btn primary filebtn">${ICON.camera} Nächste Platte<input type="file" id="cam2" accept="image/*" capture="environment"></label>
        <a class="btn" href="#record/${scan.saved.id}">Ansehen</a></div></div>` : ""}
    ${scan.busy ? busyHtml(scan.busy) : ""}
    ${scan.error ? `<p class="err">${esc(scan.error)}</p>` : ""}
    ${scan.note ? `<p class="hint" style="white-space:pre-line">${esc(scan.note)}</p>` : ""}
    <label class="field" for="f-artist">Interpret</label><input type="text" id="f-artist" value="${esc(f.artist)}">
    <label class="field" for="f-title">Albumtitel</label><input type="text" id="f-title" value="${esc(f.title)}">
    <div class="row"><div class="grow"><label class="field" for="f-catno">Katalognummer</label><input type="text" id="f-catno" value="${esc(f.catno)}"></div>
      <div class="grow"><label class="field" for="f-barcode">Barcode</label><input type="text" id="f-barcode" inputmode="numeric" value="${esc(f.barcode)}"></div>
      <div style="width:84px"><label class="field" for="f-year">Jahr</label><input type="text" id="f-year" inputmode="numeric" maxlength="4" placeholder="2009" value="${esc(f.year)}"></div></div>
    <p class="hint">Jahr nur bei Nachpressungen eintragen – das Jahr, das auf deiner Platte steht.</p>
    <p><button class="btn" id="search" ${scan.busy ? "disabled" : ""}>${ICON.search} Bei Discogs suchen</button></p>
    ${scan.replaceId && !scan.saved ? `<div class="card"><b>Ausgabe tauschen</b><p class="hint">Notizen, Bewertung und Foto bleiben erhalten. Richtige Platte nicht dabei? Albumtitel oben anpassen oder die Katalognummer vom Plattenrücken eintragen und neu suchen – oder die Platte auf discogs.com suchen und den Link hier einfügen.</p></div>` : ""}
    <div id="hits"></div>
    ${scan.saved ? "" : `<details${scan.replaceId ? " open" : ""}><summary class="hint">Discogs-Link direkt eingeben</summary>
      <label class="field" for="f-link">Link oder Nummer von discogs.com (z.&nbsp;B. …/release/1234567 oder …/master/12345)</label>
      <div class="row"><input type="text" id="f-link" class="grow" inputmode="url" placeholder="https://www.discogs.com/release/…">
      <button class="btn" id="linkgo" ${scan.busy ? "disabled" : ""}>Übernehmen</button></div></details>`}`;
  for (const k of Object.keys(f)) $("#f-" + k).addEventListener("input", (e) => (f[k] = e.target.value));
  $("#cam").addEventListener("change", onPhoto);
  $("#cam2")?.addEventListener("change", onPhoto);
  $("#search").addEventListener("click", () => runSearch(false));
  $("#linkgo")?.addEventListener("click", () => {
    const hit = parseLink($("#f-link").value);
    if (!hit) { scan.error = "Das sieht nicht nach einem Discogs-Link aus. Er muss …/release/Nummer oder …/master/Nummer enthalten."; return rerenderScan(); }
    takeHit(hit);
  });
  if (scan.hits && !scan.saved) {
    $("#hits").innerHTML = scan.hits.length
      ? `<h2>Treffer – antippen zum Übernehmen</h2><p class="hint">Gibt es mehrere Pressungen, nimm die mit passender Katalognummer. „Originalausgabe“ steht für die Erstveröffentlichung.</p>
        <div class="list">${scan.hits.map((h, i) => `<button class="item" style="width:100%;background:none;border-width:0 0 1px;text-align:left" data-hit="${i}" ${scan.busy ? "disabled" : ""}>
          ${coverImg(h)}<span class="txt"><b style="white-space:normal">${esc(h.title)}</b>
          <span class="l3">${esc([h.year, h.country, h.label, h.catno].filter(Boolean).join(" · "))}</span>
          <span class="l3">${esc((h.type === "master" ? "Originalausgabe · " : "") + h.format)}</span></span></button>
          ${h.type === "master" ? `<button class="btn" data-vers="${h.id}" style="margin:6px 0 10px" ${scan.busy ? "disabled" : ""}>Alle Pressungen dieses Albums${scan.fields.year.trim() ? " aus " + esc(scan.fields.year.trim()) : ""} zeigen</button>` : ""}`).join("")}</div>`
      : `<p class="hint">Nichts gefunden – Angaben anpassen und erneut suchen.</p>`;
    $$("[data-hit]").forEach((b) => b.addEventListener("click", () => takeHit(scan.hits[Number(b.dataset.hit)])));
    $$("[data-vers]").forEach((b) => b.addEventListener("click", () => showVersions(Number(b.dataset.vers))));
  }
}
const rerenderScan = () => { if (location.hash.startsWith("#scan")) renderScan(); };

async function onPhoto(e) {
  const file = e.target.files?.[0];
  if (!file) return;
  resetScan();
  scan.photo = file;
  scan.photoUrl = URL.createObjectURL(file);
  if (!mistral.isConfigured()) {
    scan.error = "Ohne Mistral-Zugang bitte Interpret und Titel selbst eintragen und suchen.";
    return rerenderScan();
  }
  scan.busy = "Mistral erkennt das Cover …";
  rerenderScan();
  try {
    const g = await cat.recognize(file);
    Object.assign(scan.fields, { artist: g.artist, title: g.title, catno: g.catalog_number, barcode: g.barcode });
    scan.note = [`Sicherheit: ${Math.round((g.confidence || 0) * 100)} %`, g.label && `Label: ${g.label}`, g.year && `Jahr: ${g.year}`].filter(Boolean).join(" · ") + (g.notes ? "\n" + g.notes : "");
    scan.busy = "";
    await runSearch((g.confidence || 0) >= 0.7);
  } catch (err) {
    scan.busy = ""; scan.error = err.message; rerenderScan();
  }
}

async function runSearch(autoTake) {
  const f = scan.fields;
  if (!Object.values(f).some((v) => v.trim())) { scan.error = "Bitte zuerst Interpret oder Titel eintragen."; return rerenderScan(); }
  scan.error = ""; scan.busy = "Suche bei Discogs …"; rerenderScan();
  try {
    scan.hits = await smartSearch({ artist: f.artist.trim(), title: f.title.trim(), catno: f.catno.trim(), barcode: f.barcode.trim(), year: f.year.trim() });
    scan.busy = "";
    if (autoTake && settings.quickMode && scan.hits.length) return takeHit(scan.hits[0]);
  } catch (err) { scan.busy = ""; scan.error = err.message; }
  rerenderScan();
}

async function showVersions(masterId) {
  const year = scan.fields.year.trim();
  scan.error = ""; scan.busy = "Lade alle Pressungen …"; rerenderScan();
  try {
    const list = await versions(masterId, { year });
    scan.hits = list;
    if (!list.length) scan.error = year ? `Keine Vinyl-Pressung aus ${year} gefunden – Jahr leeren und nochmal versuchen.` : "Keine Vinyl-Pressungen gefunden.";
  } catch (err) { scan.error = err.message; }
  scan.busy = "";
  rerenderScan();
  document.getElementById("hits")?.scrollIntoView();
}

async function takeHit(hit) {
  scan.error = ""; scan.busy = "Lade alle Details von Discogs …"; rerenderScan();
  try {
    if (scan.replaceId) {
      const rec = await cat.importHit(hit, null, scan.replaceId);
      scan.replaceId = null;
      scan.saved = { id: rec.id, msg: `Ausgabe getauscht: ${rec.artist} – ${rec.title}` };
    } else {
      const existing = hit.type === "release" ? await cat.findByDiscogsId(hit.id) : null;
      const rec = existing || await cat.importHit(hit, scan.photo);
      scan.saved = { id: rec.id, msg: (existing ? "Schon im Katalog: " : "Gespeichert: ") + `${rec.artist} – ${rec.title}` };
    }
  } catch (err) { scan.error = err.message; }
  scan.busy = "";
  rerenderScan();
}

// ============ Playlisten ============
const KIND = { ki: "KI", regeln: "Regeln", manuell: "Manuell" };
function renderPlaylists() {
  header("Playlisten", { sub: `${cat.state.playlists.length} Playlisten` });
  view.innerHTML = `
    <h2>Neue Playlist</h2>
    <div class="row"><a class="btn primary" href="#new-ai">${ICON.spark} Für einen Anlass (KI)</a><a class="btn" href="#new-rules">Nach Regeln</a><button class="btn" id="newman">${ICON.plus} Leer</button></div>
    <p class="hint">Einzelne Songs fügst du in der Plattenansicht über das Plus-Symbol hinzu.</p>
    <h2>Deine Playlisten</h2>
    ${cat.state.playlists.length ? "" : `<p class="hint">Noch keine.</p>`}
    <div class="list">${cat.state.playlists.map((p) => {
      const items = cat.resolveItems(p);
      const total = items.reduce((s, i) => s + (i.track.dur || 0), 0);
      return `<a class="item" href="#playlist/${p.id}"><span class="txt"><b>${esc(p.name)}</b>
        <span class="l3">${esc([KIND[p.kind] || "Manuell", `${items.length} Songs`, total ? cat.fmtTotal(total) : ""].filter(Boolean).join(" · "))}</span>
        ${p.description ? `<span class="l3">${esc(p.description)}</span>` : ""}</span></a>`;
    }).join("")}</div>`;
  $("#newman").addEventListener("click", async () => {
    const name = await promptDialog("Neue Playlist", "", "Anlegen");
    if (name) { const p = await cat.createPlaylist(name); location.hash = "#playlist/" + p.id; }
  });
}

function playlistText(p, blocks, total) {
  const lines = [p.name];
  if (p.description) lines.push(p.description);
  blocks.forEach((b) => {
    const f = b[0];
    lines.push("", `${f.rec.artist} – ${f.rec.title}${f.side ? ` (Seite ${f.side})` : ""}`);
    b.forEach((i) => lines.push(`   ${i.track.pos}  ${i.track.title}  ${cat.fmtDur(i.track.dur)}`));
  });
  if (total) lines.push("", "Gesamt: " + cat.fmtTotal(total));
  return lines.join("\n");
}

function renderPlaylist(id) {
  const p = cat.getPlaylist(id);
  if (!p) { header("Nicht gefunden", { back: true }); view.innerHTML = `<p class="empty">Diese Playlist gibt es nicht (mehr).</p>`; return; }
  const items = cat.resolveItems(p);
  const blocks = cat.blocksOf(items);
  const total = items.reduce((s, i) => s + (i.track.dur || 0), 0);
  header(p.name, {
    back: true,
    sub: `${items.length} Songs · ${blocks.length} Plattenseiten${total ? " · " + cat.fmtTotal(total) : ""}`,
    actions: `<button class="icon" id="psort" aria-label="Nach Platte sortieren" title="Nach Platte sortieren">${ICON.sort}</button>
      <button class="icon" id="pshare" aria-label="Teilen" title="Teilen">${ICON.share}</button>
      <button class="icon" id="pren" aria-label="Umbenennen" title="Umbenennen">${ICON.edit}</button>
      <button class="icon" id="pdel" aria-label="Löschen" title="Löschen">${ICON.trash}</button>`,
  });
  view.innerHTML = `${p.description ? `<p>${esc(p.description)}</p>` : ""}
    ${items.length ? "" : `<p class="empty">Leer. Füge Songs in der Plattenansicht über das Plus-Symbol hinzu.</p>`}
    ${blocks.map((b) => {
      const f = b[0];
      return `<div class="block"><a class="head" href="#record/${f.r}" style="color:inherit;text-decoration:none">${coverImg(f.rec)}
        <span><b>${esc(f.rec.title)}</b><br><span class="side">${esc(f.rec.artist)}${f.side ? " · Seite " + esc(f.side) : ""}</span></span></a>
        <div class="list tracks" style="margin-left:54px">${b.map((i) => `<div class="item"><span class="pos">${esc(i.track.pos)}</span>
          <span class="txt"><b>${esc(i.track.title)}</b></span><span class="dur">${cat.fmtDur(i.track.dur)}</span>
          <button class="icon" data-rm="${i.r}|${esc(i.p)}" aria-label="Entfernen">${ICON.trash}</button></div>`).join("")}</div></div>`;
    }).join("")}`;
  fillPhotos();
  $$("[data-rm]").forEach((b) => b.addEventListener("click", async () => {
    const [r, ...pp] = b.dataset.rm.split("|");
    const pos = pp.join("|");
    p.items = p.items.filter((i) => !(i.r === Number(r) && i.p === pos));
    await cat.savePlaylist(p); renderPlaylist(id);
  }));
  $("#psort").addEventListener("click", async () => { await cat.sortByRecord(p); renderPlaylist(id); toast("Nach Platte und Seite sortiert"); });
  $("#pshare").addEventListener("click", async () => {
    const text = playlistText(p, blocks, total);
    try {
      if (navigator.share) await navigator.share({ title: p.name, text });
      else { await navigator.clipboard.writeText(text); toast("Kopiert"); }
    } catch {}
  });
  $("#pren").addEventListener("click", async () => {
    const name = await promptDialog("Umbenennen", p.name, "Speichern");
    if (name) { p.name = name; await cat.savePlaylist(p); renderPlaylist(id); }
  });
  $("#pdel").addEventListener("click", async () => {
    if (await confirmDialog("Playlist löschen?", `„${p.name}“ wird gelöscht. Die Platten bleiben im Katalog.`, "Löschen")) {
      await cat.deletePlaylist(p.id); location.hash = "#playlists";
    }
  });
}

function topValues(values, n) {
  const m = new Map();
  values.forEach((v) => m.set(v, (m.get(v) || 0) + 1));
  return [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map((e) => e[0]);
}

const rules = { name: "", genres: [], styles: [], decades: [], text: "", minutes: 60, perRecord: 2, minRating: 0 };
function renderRules() {
  header("Playlist nach Regeln", { back: true });
  const recs = cat.state.records;
  const genres = topValues(recs.flatMap((r) => r.genres), 30);
  const styles = topValues(recs.filter((r) => !rules.genres.length || r.genres.some((g) => rules.genres.includes(g))).flatMap((r) => r.styles), 40);
  const decades = [...new Set(recs.map(cat.decadeOf))].sort();
  const group = (key, title, opts) => opts.length ? `<label class="field">${title}</label><div class="chips">${opts.map((o) =>
    `<button class="chip ${rules[key].includes(o) ? "on" : ""}" data-k="${key}" data-v="${esc(o)}">${esc(o)}</button>`).join("")}</div>` : "";
  view.innerHTML = `
    <label class="field" for="r-name">Name der Playlist</label><input type="text" id="r-name" value="${esc(rules.name)}" placeholder="z. B. Jazz am Sonntag">
    ${group("genres", "Genre", genres)}${group("styles", "Stil", styles)}${group("decades", "Jahrzehnt", decades)}
    <label class="field" for="r-text">Muss enthalten (z. B. Musiker, Label, Wort)</label><input type="text" id="r-text" value="${esc(rules.text)}">
    <label class="field" for="r-min">Dauer: <b id="r-minv">${rules.minutes}</b> Minuten</label><input type="range" id="r-min" min="15" max="240" step="5" value="${rules.minutes}">
    <label class="field" for="r-per">Höchstens <b id="r-perv">${rules.perRecord}</b> Songs pro Platte</label><input type="range" id="r-per" min="1" max="6" value="${rules.perRecord}">
    <label class="field" for="r-rat">Mindestbewertung: <b id="r-ratv">${rules.minRating ? "★".repeat(rules.minRating) : "egal"}</b></label><input type="range" id="r-rat" min="0" max="5" value="${rules.minRating}">
    <p id="r-err" class="err"></p>
    <button class="btn primary" id="r-go">Playlist erstellen</button>`;
  $$("[data-k]").forEach((b) => b.addEventListener("click", () => {
    const arr = rules[b.dataset.k], v = b.dataset.v;
    const i = arr.indexOf(v);
    i >= 0 ? arr.splice(i, 1) : arr.push(v);
    if (b.dataset.k === "genres") rules.styles = [];
    renderRules();
  }));
  $("#r-name").addEventListener("input", (e) => (rules.name = e.target.value));
  $("#r-text").addEventListener("input", (e) => (rules.text = e.target.value));
  $("#r-min").addEventListener("input", (e) => { rules.minutes = +e.target.value; $("#r-minv").textContent = rules.minutes; });
  $("#r-per").addEventListener("input", (e) => { rules.perRecord = +e.target.value; $("#r-perv").textContent = rules.perRecord; });
  $("#r-rat").addEventListener("input", (e) => { rules.minRating = +e.target.value; $("#r-ratv").textContent = rules.minRating ? "★".repeat(rules.minRating) : "egal"; });
  $("#r-go").addEventListener("click", async () => {
    try {
      const name = rules.name.trim() || [...rules.genres, ...rules.styles, ...rules.decades].join(", ") || "Zufallsmix";
      const p = await cat.generateRulePlaylist({ ...rules, name });
      location.replace("#playlist/" + p.id);
    } catch (e) { $("#r-err").textContent = e.message; }
  });
}

const ai = { occasion: "", minutes: 60, busy: "", error: "" };
const EXAMPLES = ["Sonntagsfrühstück, entspannt", "Dinner mit Freunden", "Party, tanzbar", "Regentag, melancholisch",
  "Konzentriert arbeiten", "Grillabend im Sommer", "Später Abend mit Rotwein"];
function renderAi() {
  header("Playlist für einen Anlass", { back: true });
  view.innerHTML = `
    ${mistral.isConfigured() ? "" : `<div class="card err">Dafür wird ein Mistral-Zugang benötigt. <a href="#settings">Eintragen</a></div>`}
    <label class="field" for="a-occ">Anlass, Stimmung, Wünsche</label>
    <textarea id="a-occ" rows="3" placeholder="z. B. Geburtstag meiner Mutter, 70er Soul und Jazz, nicht zu laut">${esc(ai.occasion)}</textarea>
    <div class="chips">${EXAMPLES.map((x) => `<button class="chip ${ai.occasion === x ? "on" : ""}" data-ex="${esc(x)}">${esc(x)}</button>`).join("")}</div>
    <label class="field" for="a-min">Dauer: <b id="a-minv">${ai.minutes}</b> Minuten</label>
    <input type="range" id="a-min" min="15" max="240" step="5" value="${ai.minutes}">
    <p class="hint">Mistral bekommt dafür eine Liste deiner Platten (Interpret, Titel, Jahr, Genre) und danach die Songlisten der ausgewählten Platten. Die Nutzung wird über dein Mistral-Konto abgerechnet.</p>
    ${ai.busy ? busyHtml(ai.busy) : ""}
    ${ai.error ? `<p class="err">${esc(ai.error)}</p>` : ""}
    <button class="btn primary" id="a-go" ${ai.busy || !mistral.isConfigured() ? "disabled" : ""}>${ICON.spark} Playlist zusammenstellen</button>`;
  $("#a-occ").addEventListener("input", (e) => (ai.occasion = e.target.value));
  $$("[data-ex]").forEach((b) => b.addEventListener("click", () => { ai.occasion = b.dataset.ex; renderAi(); }));
  $("#a-min").addEventListener("input", (e) => { ai.minutes = +e.target.value; $("#a-minv").textContent = ai.minutes; });
  $("#a-go").addEventListener("click", async () => {
    if (!ai.occasion.trim()) { ai.error = "Bitte einen Anlass beschreiben."; return renderAi(); }
    ai.error = "";
    const redraw = () => { if (location.hash === "#new-ai") renderAi(); };
    try {
      const p = await cat.generateAiPlaylist(ai.occasion.trim(), ai.minutes, (m) => { ai.busy = m; redraw(); });
      ai.busy = "";
      location.replace("#playlist/" + p.id);
    } catch (e) { ai.busy = ""; ai.error = e.message; redraw(); }
  });
}

// ============ Einstellungen ============
function download(name, text, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([text], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function renderSettings() {
  header("Einstellungen", { sub: `${cat.state.records.length} Platten · ${cat.state.playlists.length} Playlisten` });
  const stamp = new Date().toLocaleDateString("sv"); // JJJJ-MM-TT
  const last = settings.lastBackup ? new Date(settings.lastBackup).toLocaleDateString("de-DE") : "noch nie";
  view.innerHTML = `
    <h2>Discogs (Plattendaten)</h2>
    <p class="hint">Kostenlos: Auf discogs.com anmelden → Einstellungen → Entwickler → „Neuen Token erstellen“.</p>
    <input type="password" id="s-discogs" value="${esc(settings.discogsToken)}" placeholder="Persönlicher Discogs-Token" autocomplete="off" aria-label="Discogs-Token">
    <p><a href="https://www.discogs.com/settings/developers" target="_blank" rel="noopener">Discogs-Entwicklerseite öffnen</a></p>

    <h2>Mistral (Covererkennung und KI-Playlisten)</h2>
    <p class="hint">Die Anfragen laufen über deinen eigenen Vercel-Dienst. Den Mistral-API-Key hinterlegst du nur bei Vercel, nicht hier.</p>
    <label class="field" for="s-mistral-url">Vercel-API-Adresse</label>
    <input type="url" id="s-mistral-url" value="${esc(settings.mistralEndpoint)}" placeholder="https://dein-projekt.vercel.app/api/mistral" autocomplete="off" autocapitalize="off">
    <label class="field" for="s-mistral-key">Zugangsschlüssel für Vercel</label>
    <input type="password" id="s-mistral-key" value="${esc(settings.mistralAppKey)}" placeholder="VINYL_APP_KEY" autocomplete="off">
    <p><button class="btn" id="s-mistral-generate">Neuen Zugangsschlüssel erzeugen</button></p>
    <p class="hint">Zum Einrichten erzeugst du hier einen Schlüssel und hinterlegst ihn bei Vercel als <b>VINYL_APP_KEY</b>. Den Mistral-API-Key hinterlegst du dort als <b>MISTRAL_API_KEY</b>.</p>
    <p><a href="https://vercel.com/dashboard" target="_blank" rel="noopener">Vercel öffnen</a> · <a href="https://console.mistral.ai/api-keys" target="_blank" rel="noopener">Mistral-API-Schlüssel öffnen</a></p>
    <label class="radio"><input type="radio" name="model" value="${MODEL_SMALL}" ${settings.model === MODEL_SMALL ? "checked" : ""}>
      <span><b>Mistral Small</b> – für den Start und die meisten Cover, geringerer Verbrauch</span></label>
    <label class="radio"><input type="radio" name="model" value="${MODEL_LARGE}" ${settings.model === MODEL_LARGE ? "checked" : ""}>
      <span><b>Mistral Large</b> – für schwierige Cover, höherer Verbrauch</span></label>
    <label class="switch"><span><b>Schnellmodus</b><br><span class="hint">Bei sicherer Erkennung wird der beste Treffer sofort gespeichert – ideal zum Durcharbeiten vieler Platten.</span></span>
      <input type="checkbox" id="s-quick" ${settings.quickMode ? "checked" : ""}></label>

    <h2>Katalog auf GitHub speichern</h2>
    <p class="hint">Jede Änderung wird automatisch in dein privates GitHub-Repository gesichert. Dort sind auch alle früheren Stände abrufbar, und du kannst den Katalog auf jedem Gerät laden.</p>
    <label class="field" for="s-ghrepo">Repository (privat!)</label>
    <input type="text" id="s-ghrepo" value="${esc(settings.ghRepo)}" placeholder="benutzer/repository" autocomplete="off" autocapitalize="off">
    <label class="field" for="s-ghtoken">GitHub-Token (Fine-grained, Contents: Read and write)</label>
    <input type="password" id="s-ghtoken" value="${esc(settings.ghToken)}" placeholder="github_pat_…" autocomplete="off">
    <p><a href="https://github.com/settings/personal-access-tokens/new" target="_blank" rel="noopener">Token auf GitHub erstellen</a></p>
    <div class="row"><button class="btn primary" id="gh-connect">Verbinden</button>
      <button class="btn" id="gh-sync" ${gh.isConfigured() ? "" : "disabled"}>Jetzt sichern</button>
      <button class="btn" id="gh-load" ${gh.isConfigured() ? "" : "disabled"}>Von GitHub laden</button></div>
    <p class="hint" id="gh-status"></p>

    <h2>Sicherung als Datei</h2>
    <p class="hint">Zusätzlich kannst du eine Sicherungsdatei speichern, z. B. in Google Drive. Letzte Datei-Sicherung: ${esc(last)}.</p>
    <div class="row">
      <button class="btn primary" id="b-json">Backup speichern</button>
      <button class="btn" id="b-photos">Backup mit Fotos</button>
      <label class="btn filebtn">Backup laden<input type="file" id="b-load" accept="application/json,.json"></label>
    </div>
    <p><button class="btn" id="b-csv">Als Tabelle (CSV) exportieren</button></p>
    <p class="hint" id="persist"></p>
    <h2>App</h2>
    <p class="hint">Version ${APP_VERSION}. Fehlt etwas Neues? Dann hier die neueste Version laden – deine Daten bleiben erhalten.</p>
    <p><button class="btn" id="b-update">App aktualisieren</button></p>`;
  $("#b-update").addEventListener("click", async () => {
    toast("Lade neueste Version …");
    try {
      if ("serviceWorker" in navigator) for (const r of await navigator.serviceWorker.getRegistrations()) await r.unregister();
      if (window.caches) for (const k of await caches.keys()) await caches.delete(k);
    } catch {}
    location.replace(location.pathname + "?v=" + Date.now() + "#settings");
  });
  $("#s-discogs").addEventListener("change", (e) => { settings.discogsToken = e.target.value; toast("Gespeichert"); });
  $("#s-mistral-url").addEventListener("change", (e) => { settings.mistralEndpoint = e.target.value; toast("Gespeichert"); });
  $("#s-mistral-key").addEventListener("change", (e) => { settings.mistralAppKey = e.target.value; toast("Gespeichert"); });
  $("#s-mistral-generate").addEventListener("click", () => {
    if (settings.mistralAppKey && !confirm("Den vorhandenen Zugangsschlüssel ersetzen?")) return;
    try {
      const key = mistral.createAppKey();
      settings.mistralAppKey = key;
      $("#s-mistral-key").value = key;
      toast("Schlüssel erzeugt – jetzt bei Vercel als VINYL_APP_KEY hinterlegen");
    } catch (e) { toast(e.message); }
  });
  $$("[name=model]").forEach((r) => r.addEventListener("change", () => (settings.model = r.value)));
  $("#s-quick").addEventListener("change", (e) => (settings.quickMode = e.target.checked));
  const backup = async (photos) => {
    toast("Backup wird erstellt …");
    download(`vinyl-backup-${stamp}.json`, await cat.backupJson(photos), "application/json");
    settings.lastBackup = Date.now();
  };
  $("#b-json").addEventListener("click", () => backup(false));
  $("#b-photos").addEventListener("click", () => backup(true));
  $("#b-csv").addEventListener("click", () => download(`vinyl-katalog-${stamp}.csv`, cat.csv(), "text/csv"));
  $("#b-load").addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (!(await confirmDialog("Backup laden?", "Der aktuelle Katalog und alle Playlisten werden durch das Backup ersetzt.", "Ersetzen"))) return;
    try { toast(`${await cat.restoreJson(await file.text())} Platten geladen`); renderSettings(); } catch (err) { toast(err.message); }
  });
  const showGh = () => {
    const el = $("#gh-status");
    if (!el) return;
    const lastGh = settings.ghLastSync ? new Date(settings.ghLastSync).toLocaleString("de-DE", { dateStyle: "short", timeStyle: "short" }) : "noch nie";
    el.textContent = !gh.isConfigured() ? "Nicht verbunden." :
      `${gh.status.message || "Verbunden."} Letzte Sicherung: ${lastGh}.`;
    el.classList.toggle("err", gh.status.state === "error");
  };
  showGh();
  gh.onStatus(showGh);
  $("#gh-connect").addEventListener("click", async () => {
    settings.ghRepo = $("#s-ghrepo").value;
    settings.ghToken = $("#s-ghtoken").value;
    $("#s-ghrepo").value = settings.ghRepo;
    if (!gh.isConfigured()) return toast("Bitte Repository und Token eintragen.");
    $("#gh-status").textContent = "Prüfe Verbindung …";
    try {
      const info = await gh.check();
      if (!info.private && !(await confirmDialog("Repository ist öffentlich",
        "Dieses Repository kann jeder sehen. Für deinen Katalog besser ein privates Repository verwenden. Trotzdem fortfahren?", "Fortfahren"))) return;
      if (info.hasCatalog) {
        const choice = cat.state.records.length
          ? await choiceDialog("Auf GitHub liegt schon ein Katalog", "Welcher Stand soll gelten?",
            [["", "Abbrechen"], ["up", "Den vom Handy hochladen"], ["down", "Den von GitHub laden"]])
          : "down";
        if (choice === "down") { toast(`${await gh.restore(toast)} Platten geladen`); return renderSettings(); }
        if (choice !== "up") return;
      }
      settings.ghHashes = {}; settings.ghPhotos = [];
      await gh.syncNow();
      renderSettings();
    } catch (e) { $("#gh-status").textContent = e.message; $("#gh-status").classList.add("err"); }
  });
  $("#gh-sync").addEventListener("click", () => gh.syncNow());
  $("#gh-load").addEventListener("click", async () => {
    if (!(await confirmDialog("Von GitHub laden?", "Der Katalog auf diesem Gerät wird durch den Stand auf GitHub ersetzt.", "Laden"))) return;
    try { toast(`${await gh.restore(toast)} Platten geladen`); renderSettings(); } catch (e) { toast(e.message); }
  });
  if (navigator.storage?.persisted) {
    const ok = await navigator.storage.persisted();
    $("#persist").textContent = ok ? "Der Browser hat zugesagt, die Daten nicht automatisch zu löschen." :
      "Tipp: Füge die App über das Chrome-Menü zum Startbildschirm hinzu, damit der Browser die Daten dauerhaft behält.";
  }
}

// ============ Steuerung ============
function route() {
  const [name, a, b] = (location.hash.slice(1) || "catalog").split("/");
  const tab = { record: "catalog", playlist: "playlists", "new-ai": "playlists", "new-rules": "playlists" }[name] || name;
  $$("#tabs a").forEach((x) => x.classList.toggle("on", x.dataset.tab === tab));
  window.scrollTo(0, 0);
  view.classList.remove("withbar");
  switch (name) {
    case "catalog": return renderCatalog(a, b && decodeURIComponent(b));
    case "browse": return renderBrowse();
    case "record": return renderRecord(a);
    case "scan": return renderScan();
    case "playlists": return renderPlaylists();
    case "playlist": return renderPlaylist(a);
    case "new-rules": return renderRules();
    case "new-ai": return renderAi();
    case "settings": return renderSettings();
    default: location.replace("#catalog");
  }
}

window.addEventListener("hashchange", route);
cat.onChange(() => gh.schedule());
gh.onStatus((st) => { if (st.state === "error") toast("GitHub-Sicherung: " + st.message); });
document.addEventListener("visibilitychange", () => { if (document.visibilityState === "hidden" && gh.status.state === "pending") gh.syncNow(); });
(async () => {
  try {
    await cat.load();
    route();
    if (gh.isConfigured() && cat.state.records.length) gh.schedule(3000); // nicht gesicherte Änderungen nachholen
  } catch (e) {
    view.innerHTML = `<p class="empty err">Der Speicher des Browsers ist nicht verfügbar: ${esc(e.message)}</p>`;
  }
  try { await navigator.storage?.persist?.(); } catch {}
  if ("serviceWorker" in navigator && location.protocol === "https:") navigator.serviceWorker.register("sw.js").catch(() => {});
})();
