import { timingSafeEqual } from "node:crypto";

const MODELS = new Set(["mistral-small-2506", "mistral-large-4-0"]);
const DEFAULT_ORIGIN = "https://gossesieben.github.io";
const MAX_BODY_LENGTH = 4_500_000;

export const config = { runtime: "nodejs" };

const obj = (props) => ({
  type: "object", properties: props, required: Object.keys(props), additionalProperties: false,
});
const str = { type: "string" };
const isObject = (value) => !!value && typeof value === "object" && !Array.isArray(value);
const validText = (value, maxLength) => typeof value === "string" && value.trim().length > 0 && value.length <= maxLength;

function allowedOrigins() {
  return (process.env.VINYL_ALLOWED_ORIGINS || DEFAULT_ORIGIN).split(",").map((origin) => origin.trim()).filter(Boolean);
}

function originAllowed(request) {
  const origin = request.headers.get("Origin");
  if (!origin || allowedOrigins().includes(origin)) return true;
  const host = request.headers.get("Host");
  return !!host && origin === `https://${host}`;
}

function corsHeaders(request) {
  const origin = request.headers.get("Origin");
  const origins = allowedOrigins();
  return {
    "Access-Control-Allow-Origin": origin && originAllowed(request) ? origin : (origins[0] || DEFAULT_ORIGIN),
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, X-Vinyl-Key",
    "Access-Control-Max-Age": "86400",
    "Cache-Control": "no-store",
    "Vary": "Origin",
  };
}

function json(request, status, body) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", ...corsHeaders(request) },
  });
}

function fail(request, status, message) {
  return json(request, status, { error: message });
}

function safeEqual(provided, expected) {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

class MistralError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

async function callMistral(request, { model, system, content, schema, schemaName }) {
  let response;
  try {
    response = await fetch("https://api.mistral.ai/v1/chat/completions", {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${process.env.MISTRAL_API_KEY}`,
        "Content-Type": "application/json",
        "Accept": "application/json",
      },
      body: JSON.stringify({
        model,
        max_tokens: 16000,
        temperature: 0,
        messages: [
          { role: "system", content: system },
          { role: "user", content },
        ],
        response_format: {
          type: "json_schema",
          json_schema: { name: schemaName, schema, strict: true },
        },
      }),
      signal: request.signal,
    });
  } catch {
    throw new MistralError(502, "Mistral ist nicht erreichbar. Bitte prüfe deine Internetverbindung und versuche es erneut.");
  }

  if (!response.ok) {
    if (response.status === 401) throw new MistralError(502, "Der Mistral-API-Schlüssel bei Vercel ist ungültig.");
    if (response.status === 402) throw new MistralError(402, "Das enthaltene Mistral-Kontingent ist aufgebraucht oder die API-Nutzung ist nicht freigeschaltet.");
    if (response.status === 429) throw new MistralError(429, "Zu viele Anfragen an Mistral – bitte kurz warten.");
    throw new MistralError(502, `Mistral-Fehler (HTTP ${response.status}).`);
  }

  const data = await response.json().catch(() => null);
  const contentText = data?.choices?.[0]?.message?.content;
  if (typeof contentText !== "string" || !contentText) throw new MistralError(502, "Mistral hat eine leere oder ungültige Antwort gesendet.");
  try {
    const parsed = JSON.parse(contentText);
    if (!isObject(parsed)) throw new Error();
    return parsed;
  } catch {
    throw new MistralError(502, "Mistral hat kein gültiges JSON gesendet.");
  }
}

async function handleRequest(request) {
  if (!originAllowed(request)) return fail(request, 403, "Diese Herkunft ist nicht freigeschaltet.");
  if (request.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders(request) });
  if (request.method !== "POST") return fail(request, 405, "Nur POST ist erlaubt.");
  if (!process.env.MISTRAL_API_KEY || !process.env.VINYL_APP_KEY) {
    return fail(request, 500, "Bei Vercel fehlen die erforderlichen Einstellungen für den Vermittlungsdienst.");
  }
  if (!safeEqual(request.headers.get("X-Vinyl-Key") || "", process.env.VINYL_APP_KEY)) {
    return fail(request, 401, "Der Zugangsschlüssel ist ungültig.");
  }
  if (!(request.headers.get("Content-Type") || "").includes("application/json")) {
    return fail(request, 415, "Es wird eine JSON-Anfrage erwartet.");
  }

  const contentLength = Number(request.headers.get("Content-Length"));
  if (Number.isFinite(contentLength) && contentLength > MAX_BODY_LENGTH) return fail(request, 413, "Die Anfrage ist zu groß.");
  let body;
  try {
    const raw = await request.text();
    if (raw.length > MAX_BODY_LENGTH) return fail(request, 413, "Die Anfrage ist zu groß.");
    body = JSON.parse(raw);
  } catch {
    return fail(request, 400, "Die Anfrage enthält kein gültiges JSON.");
  }
  if (!isObject(body) || !isObject(body.payload) || !MODELS.has(body.model)) {
    return fail(request, 400, "Die Anfrage ist ungültig.");
  }

  const { operation, payload, model } = body;
  let system, content, schema, schemaName;
  if (operation === "recognizeCover") {
    if (!validText(payload.image, 3_500_000) || payload.image.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload.image)) {
      return fail(request, 400, "Das Coverbild ist ungültig oder zu groß.");
    }
    schemaName = "cover_recognition";
    schema = obj({
      artist: str, title: str, catalog_number: str, label: str, year: str, barcode: str,
      confidence: { type: "number" }, notes: str,
    });
    system = `Du hilfst beim Katalogisieren einer Schallplattensammlung. Du bekommst ein Foto
eines Plattencovers (Vorderseite, Rückseite oder Plattenlabel).
Bestimme Interpret und Albumtitel so, wie sie bei Discogs geführt werden.
Lies Katalognummer, Label, Jahr und Barcode nur ab, wenn sie auf dem Foto zu sehen sind;
sonst leere Zeichenkette. Erfinde nichts. Wenn du das Album am Coverbild erkennst, ohne
dass Schrift zu sehen ist, gib es trotzdem an und senke confidence (0 bis 1).
Bei Samplern mit verschiedenen Interpreten: artist = "Various".
In notes kurz auf Deutsch, was unsicher ist.`;
    content = [
      { type: "text", text: "Welche Schallplatte ist das?" },
      { type: "image_url", image_url: `data:image/jpeg;base64,${payload.image}` },
    ];
  } else if (operation === "pickRecords") {
    if (!validText(payload.occasion, 1000) || !Number.isFinite(payload.minutes) || payload.minutes < 15 || payload.minutes > 240 || !validText(payload.catalogLines, 500_000)) {
      return fail(request, 400, "Die Angaben für die Playlist sind ungültig.");
    }
    schemaName = "record_selection";
    schema = obj({ record_ids: { type: "array", items: { type: "integer" } } });
    system = `Du bist ein erfahrener DJ und Plattensammler. Du stellst aus der Sammlung des Nutzers
Musik für einen Anlass zusammen. Jede Zeile der Sammlung hat das Format
id | Interpret | Titel | Jahr | Genres | Stile.
Wähle die Platten, die am besten zum Anlass passen; nutze dein Wissen über die Alben.
Wähle etwa doppelt so viele Platten, wie für die Spieldauer nötig sind (rechne mit
2 bis 3 Songs pro Platte), höchstens 40. Gib nur ids aus der Liste zurück.`;
    content = `Anlass: ${payload.occasion}\nGewünschte Dauer: etwa ${payload.minutes} Minuten\n\nSammlung:\n${payload.catalogLines}`;
  } else if (operation === "pickTracks") {
    if (!validText(payload.occasion, 1000) || !Number.isFinite(payload.minutes) || payload.minutes < 15 || payload.minutes > 240 || !validText(payload.trackLines, 1_000_000)) {
      return fail(request, 400, "Die Angaben für die Playlist sind ungültig.");
    }
    schemaName = "track_selection";
    schema = obj({ name: str, description: str, song_ids: { type: "array", items: str } });
    system = `Du bist ein erfahrener DJ. Stelle aus den angebotenen Songs eine Playlist für den Anlass
zusammen. Format der Zeilen: song_id | Interpret | Album | Position | Songtitel | Dauer.
Die Platten werden von Hand aufgelegt: Nimm deshalb gern mehrere aufeinanderfolgende
Songs derselben Plattenseite, statt ständig die Platte zu wechseln.
Triff die gewünschte Gesamtdauer möglichst genau (Songs ohne Dauer mit 4 Minuten rechnen).
Achte auf einen guten Spannungsbogen. name: kurzer deutscher Playlistname,
description: ein Satz auf Deutsch. Gib nur song_ids aus der Liste zurück.`;
    content = `Anlass: ${payload.occasion}\nGewünschte Dauer: etwa ${payload.minutes} Minuten\n\nVerfügbare Songs:\n${payload.trackLines}`;
  } else {
    return fail(request, 400, "Der angeforderte Ablauf ist nicht erlaubt.");
  }

  try {
    const result = await callMistral(request, { model, system, content, schema, schemaName });
    if (operation === "recognizeCover") return json(request, 200, { ...result, barcode: (result.barcode || "").replace(/\D/g, "") });
    return json(request, 200, result);
  } catch (error) {
    if (error instanceof MistralError) return fail(request, error.status, error.message);
    return fail(request, 500, "Der Vermittlungsdienst hat einen unerwarteten Fehler gemeldet.");
  }
}

export default { fetch: handleRequest };
