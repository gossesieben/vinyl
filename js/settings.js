// Einstellungen im localStorage des Browsers.
const get = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

try { localStorage.removeItem("anthropicKey"); } catch {}

export const MODEL_LARGE = "mistral-large-4-0";
export const MODEL_SMALL = "mistral-small-2506";

export const settings = {
  get discogsToken() { return get("discogsToken", ""); },
  set discogsToken(v) { set("discogsToken", v.trim()); },
  get mistralEndpoint() { return get("mistralEndpoint", ""); },
  set mistralEndpoint(v) { set("mistralEndpoint", v.trim().replace(/\/+$/, "")); },
  get mistralAppKey() { return get("mistralAppKey", ""); },
  set mistralAppKey(v) { set("mistralAppKey", v.trim()); },
  get model() {
    const value = get("model", MODEL_SMALL);
    return value === MODEL_LARGE || value === MODEL_SMALL ? value : MODEL_SMALL;
  },
  set model(v) { set("model", v); },
  get quickMode() { return get("quickMode", "0") === "1"; },
  set quickMode(v) { set("quickMode", v ? "1" : "0"); },
  get lastBackup() { return Number(get("lastBackup", "0")); },
  set lastBackup(v) { set("lastBackup", String(v)); },
};

// GitHub-Speicher
const json = (k, d) => { try { return JSON.parse(get(k, "")) ?? d; } catch { return d; } };
Object.defineProperties(settings, {
  ghToken: { get: () => get("ghToken", ""), set: (v) => set("ghToken", v.trim()) },
  ghRepo: { get: () => get("ghRepo", ""), set: (v) => set("ghRepo", v.trim().replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "")) },
  ghLastSync: { get: () => Number(get("ghLastSync", "0")), set: (v) => set("ghLastSync", String(v)) },
  ghHashes: { get: () => json("ghHashes", {}), set: (v) => set("ghHashes", JSON.stringify(v)) },
  ghPhotos: { get: () => json("ghPhotos", []), set: (v) => set("ghPhotos", JSON.stringify(v)) },
});
