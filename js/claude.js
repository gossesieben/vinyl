// Claude-API: Covererkennung und KI-Playlisten.
import Anthropic from "../vendor/anthropic-sdk.js";
import { settings } from "./settings.js";

let client = null, clientKey = null;
function getClient() {
  const key = settings.anthropicKey;
  if (!key) throw new Error("Kein Anthropic-API-Key hinterlegt (Einstellungen).");
  if (!client || clientKey !== key) {
    // Der Key liegt nur in diesem Browser und geht direkt an api.anthropic.com.
    client = new Anthropic({ apiKey: key, dangerouslyAllowBrowser: true });
    clientKey = key;
  }
  return client;
}

const obj = (props) => ({
  type: "object", properties: props, required: Object.keys(props), additionalProperties: false,
});
const str = { type: "string" };

async function callJson({ system, content, schema, effort }) {
  const model = settings.model;
  const params = {
    model,
    max_tokens: 16000,
    system,
    messages: [{ role: "user", content }],
    output_config: { effort, format: { type: "json_schema", schema } },
  };
  if (!model.includes("haiku")) {
    // Wird eine Anfrage abgelehnt, übernimmt automatisch ein anderes Modell.
    params.betas = ["server-side-fallback-2026-07-01"];
    params.fallbacks = "default";
  }
  let msg;
  try {
    msg = await getClient().beta.messages.create(params);
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error("Anthropic-API-Key ist ungültig.");
    if (e instanceof Anthropic.RateLimitError) throw new Error("Zu viele Anfragen an Claude – bitte kurz warten.");
    if (e instanceof Anthropic.APIConnectionError) throw new Error("Claude ist nicht erreichbar (keine Internetverbindung?).");
    if (e instanceof Anthropic.APIError) throw new Error("Claude-Fehler: " + (e.message || e.status));
    throw e;
  }
  if (msg.stop_reason === "refusal") throw new Error("Claude hat die Anfrage abgelehnt.");
  if (msg.stop_reason === "max_tokens") throw new Error("Die Antwort von Claude war zu lang.");
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("");
  if (!text) throw new Error("Leere Antwort von Claude.");
  return JSON.parse(text);
}

export const isConfigured = () => !!settings.anthropicKey;

export async function recognizeCover(base64Jpeg) {
  const schema = obj({
    artist: str, title: str, catalog_number: str, label: str, year: str, barcode: str,
    confidence: { type: "number" }, notes: str,
  });
  const system = `Du hilfst beim Katalogisieren einer Schallplattensammlung. Du bekommst ein Foto
eines Plattencovers (Vorderseite, Rückseite oder Plattenlabel).
Bestimme Interpret und Albumtitel so, wie sie bei Discogs geführt werden.
Lies Katalognummer, Label, Jahr und Barcode nur ab, wenn sie auf dem Foto zu sehen sind;
sonst leere Zeichenkette. Erfinde nichts. Wenn du das Album am Coverbild erkennst, ohne
dass Schrift zu sehen ist, gib es trotzdem an und senke confidence (0 bis 1).
Bei Samplern mit verschiedenen Interpreten: artist = "Various".
In notes kurz auf Deutsch, was unsicher ist.`;
  const j = await callJson({
    system, schema, effort: "low",
    content: [
      { type: "image", source: { type: "base64", media_type: "image/jpeg", data: base64Jpeg } },
      { type: "text", text: "Welche Schallplatte ist das?" },
    ],
  });
  return { ...j, barcode: (j.barcode || "").replace(/\D/g, "") };
}

export async function pickRecords(occasion, minutes, catalogLines) {
  const system = `Du bist ein erfahrener DJ und Plattensammler. Du stellst aus der Sammlung des Nutzers
Musik für einen Anlass zusammen. Jede Zeile der Sammlung hat das Format
id | Interpret | Titel | Jahr | Genres | Stile.
Wähle die Platten, die am besten zum Anlass passen; nutze dein Wissen über die Alben.
Wähle etwa doppelt so viele Platten, wie für die Spieldauer nötig sind (rechne mit
2 bis 3 Songs pro Platte), höchstens 40. Gib nur ids aus der Liste zurück.`;
  const j = await callJson({
    system, effort: "medium",
    schema: obj({ record_ids: { type: "array", items: { type: "integer" } } }),
    content: `Anlass: ${occasion}\nGewünschte Dauer: etwa ${minutes} Minuten\n\nSammlung:\n${catalogLines}`,
  });
  return j.record_ids || [];
}

export async function pickTracks(occasion, minutes, trackLines) {
  const system = `Du bist ein erfahrener DJ. Stelle aus den angebotenen Songs eine Playlist für den Anlass
zusammen. Format der Zeilen: song_id | Interpret | Album | Position | Songtitel | Dauer.
Die Platten werden von Hand aufgelegt: Nimm deshalb gern mehrere aufeinanderfolgende
Songs derselben Plattenseite, statt ständig die Platte zu wechseln.
Triff die gewünschte Gesamtdauer möglichst genau (Songs ohne Dauer mit 4 Minuten rechnen).
Achte auf einen guten Spannungsbogen. name: kurzer deutscher Playlistname,
description: ein Satz auf Deutsch. Gib nur song_ids aus der Liste zurück.`;
  return callJson({
    system, effort: "medium",
    schema: obj({ name: str, description: str, song_ids: { type: "array", items: str } }),
    content: `Anlass: ${occasion}\nGewünschte Dauer: etwa ${minutes} Minuten\n\nVerfügbare Songs:\n${trackLines}`,
  });
}
