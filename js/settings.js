// Einstellungen im localStorage des Browsers.
const get = (k, d) => { try { return localStorage.getItem(k) ?? d; } catch { return d; } };
const set = (k, v) => { try { localStorage.setItem(k, v); } catch {} };

export const MODEL_OPUS = "claude-opus-5-5";
export const MODEL_HAIKU = "claude-haiku-5-5";

export const settings = {
  get discogsToken() { return get("discogsToken", ""); },
  set discogsToken(v) { set("discogsToken", v.trim()); },
  get anthropicKey() { return get("anthropicKey", ""); },
  set anthropicKey(v) { set("anthropicKey", v.trim()); },
  get model() { return get("model", MODEL_OPUS); },
  set model(v) { set("model", v); },
  get quickMode() { return get("quickMode", "0") === "1"; },
  set quickMode(v) { set("quickMode", v ? "1" : "0"); },
  get lastBackup() { return Number(get("lastBackup", "0")); },
  set lastBackup(v) { set("lastBackup", String(v)); },
};
