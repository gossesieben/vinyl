import { settings } from "./settings.js";

export const isConfigured = () => !!settings.mistralEndpoint && !!settings.mistralAppKey;

export function createAppKey() {
  if (!globalThis.crypto?.getRandomValues) throw new Error("Dieser Browser kann keinen sicheren Schlüssel erzeugen.");
  const bytes = new Uint8Array(32);
  globalThis.crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function endpoint() {
  try {
    const url = new URL(settings.mistralEndpoint);
    if (url.protocol !== "https:") throw new Error();
    return url.href;
  } catch {
    throw new Error("Bitte trage eine gültige HTTPS-Adresse deines Vercel-Vermittlungsdienstes ein.");
  }
}

async function call(operation, payload) {
  if (!isConfigured()) throw new Error("Bitte trage zuerst die Vercel-Adresse und den Zugangsschlüssel ein.");
  const url = endpoint();
  let response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Vinyl-Key": settings.mistralAppKey },
      body: JSON.stringify({ operation, payload, model: settings.model }),
    });
  } catch {
    throw new Error("Der Vercel-Vermittlungsdienst ist nicht erreichbar. Bitte prüfe Adresse und Internetverbindung.");
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error || `Der Vermittlungsdienst hat mit HTTP ${response.status} geantwortet.`);
  if (!data || typeof data !== "object") throw new Error("Der Vermittlungsdienst hat eine ungültige Antwort gesendet.");
  return data;
}

export function recognizeCover(base64Jpeg) {
  return call("recognizeCover", { image: base64Jpeg });
}

export async function pickRecords(occasion, minutes, catalogLines) {
  const result = await call("pickRecords", { occasion, minutes, catalogLines });
  return result.record_ids || [];
}

export function pickTracks(occasion, minutes, trackLines) {
  return call("pickTracks", { occasion, minutes, trackLines });
}
