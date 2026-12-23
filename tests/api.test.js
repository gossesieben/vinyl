import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/mistral.js";

const ORIGIN = "https://gossesieben.github.io";
const APP_KEY = "test-app-key";

function request(body, { method = "POST", key = APP_KEY, origin = ORIGIN, host = "example.vercel.app" } = {}) {
  const headers = new Headers();
  if (host) headers.set("Host", host);
  if (origin) headers.set("Origin", origin);
  if (key) headers.set("X-Vinyl-Key", key);
  if (method === "POST") headers.set("Content-Type", "application/json");
  return new Request("https://example.vercel.app/api/mistral", {
    method,
    headers,
    body: method === "POST" ? JSON.stringify(body) : undefined,
  });
}

function payload(operation = "recognizeCover", data = { image: "aGVsbG8=" }) {
  return { operation, payload: data, model: "mistral-small-2506" };
}

function upstreamJson(value) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  process.env.MISTRAL_API_KEY = "test-mistral-key";
  process.env.VINYL_APP_KEY = APP_KEY;
  process.env.VINYL_ALLOWED_ORIGINS = ORIGIN;
  globalThis.fetch = async () => { throw new Error("Unerwarteter Netzaufruf"); };
});

test("OPTIONS erlaubt die GitHub-Pages-Herkunft", async () => {
  const response = await handler.fetch(request(null, { method: "OPTIONS", key: null }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), ORIGIN);
  assert.equal(response.headers.get("Access-Control-Allow-Headers"), "Content-Type, X-Vinyl-Key");
  assert.equal(response.headers.get("Access-Control-Allow-Methods"), "POST, OPTIONS");
});

test("eine nicht freigeschaltete Herkunft wird abgelehnt", async () => {
  const response = await handler.fetch(request(null, { method: "OPTIONS", key: null, origin: "https://example.com" }));
  assert.equal(response.status, 403);
});

test("die eigene Vercel-Adresse wird für die Testversion akzeptiert", async () => {
  const response = await handler.fetch(request(null, {
    method: "OPTIONS", key: null, origin: "https://example.vercel.app",
  }));
  assert.equal(response.status, 204);
  assert.equal(response.headers.get("Access-Control-Allow-Origin"), "https://example.vercel.app");
});

test("ein falscher App-Schlüssel wird ohne Mistral-Aufruf abgelehnt", async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return upstreamJson({}); };
  const response = await handler.fetch(request(payload(), { key: "wrong" }));
  assert.equal(response.status, 401);
  assert.equal(called, false);
});

test("fehlende Server-Konfiguration wird gemeldet", async () => {
  delete process.env.MISTRAL_API_KEY;
  const response = await handler.fetch(request(payload()));
  assert.equal(response.status, 500);
  assert.match((await response.json()).error, /Einstellungen/);
});

test("Covererkennung sendet Bild, Modell und JSON-Schema an Mistral", async () => {
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return upstreamJson({
      artist: "Kraftwerk", title: "Autobahn", catalog_number: "123", label: "Label",
      year: "2009", barcode: "12-345", confidence: 0.9, notes: "",
    });
  };
  const response = await handler.fetch(request(payload()));
  assert.equal(response.status, 200);
  const result = await response.json();
  assert.equal(result.artist, "Kraftwerk");
  assert.equal(result.barcode, "12345");
  assert.equal(captured.url, "https://api.mistral.ai/v1/chat/completions");
  assert.equal(captured.options.headers.Authorization, "Bearer test-mistral-key");
  const sent = JSON.parse(captured.options.body);
  assert.equal(sent.model, "mistral-small-2506");
  assert.equal(sent.messages[1].content[1].image_url, "data:image/jpeg;base64,aGVsbG8=");
  assert.equal(sent.response_format.type, "json_schema");
  assert.equal(sent.response_format.json_schema.name, "cover_recognition");
  assert.equal(sent.response_format.json_schema.strict, true);
});

test("Plattenauswahl liefert die strukturierte Mistral-Antwort", async () => {
  let sent;
  globalThis.fetch = async (url, options) => {
    sent = JSON.parse(options.body);
    return upstreamJson({ record_ids: [3, 1] });
  };
  const response = await handler.fetch(request(payload("pickRecords", {
    occasion: "Dinner", minutes: 60, catalogLines: "1 | Interpret | Album | 2000 | Rock | Pop",
  })));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { record_ids: [3, 1] });
  assert.equal(sent.response_format.json_schema.name, "record_selection");
  assert.match(sent.messages[1].content, /Dinner/);
});

test("Songauswahl liefert Name, Beschreibung und IDs", async () => {
  let sent;
  globalThis.fetch = async (url, options) => {
    sent = JSON.parse(options.body);
    return upstreamJson({ name: "Dinner", description: "Entspannt", song_ids: ["1:A1"] });
  };
  const response = await handler.fetch(request(payload("pickTracks", {
    occasion: "Dinner", minutes: 60, trackLines: "1:A1 | Interpret | Album | A1 | Song | 3:30",
  })));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { name: "Dinner", description: "Entspannt", song_ids: ["1:A1"] });
  assert.equal(sent.response_format.json_schema.name, "track_selection");
});

test("ein aufgebrauchtes Mistral-Kontingent wird verständlich gemeldet", async () => {
  globalThis.fetch = async () => new Response(JSON.stringify({ message: "interne Details" }), { status: 402 });
  const response = await handler.fetch(request(payload()));
  assert.equal(response.status, 402);
  const text = await response.text();
  assert.match(text, /Kontingent/);
  assert.doesNotMatch(text, /interne Details/);
});

test("unbekannte Abläufe und Modelle werden abgelehnt", async () => {
  let called = false;
  globalThis.fetch = async () => { called = true; return upstreamJson({}); };
  const operationResponse = await handler.fetch(request(payload("somethingElse", {})));
  assert.equal(operationResponse.status, 400);
  const modelRequest = payload();
  modelRequest.model = "unbekannt";
  const modelResponse = await handler.fetch(request(modelRequest));
  assert.equal(modelResponse.status, 400);
  assert.equal(called, false);
});
