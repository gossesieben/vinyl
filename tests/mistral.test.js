import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const store = new Map([["anthropicKey", "alter Schlüssel"]]);
globalThis.localStorage = {
  getItem: (key) => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { settings, MODEL_LARGE, MODEL_SMALL } = await import("../js/settings.js");
const mistral = await import("../js/mistral.js");
const legacyKeyRemoved = !store.has("anthropicKey");

beforeEach(() => {
  store.clear();
  globalThis.fetch = async () => { throw new Error("Unerwarteter Netzaufruf"); };
});

test("der alte Anthropic-Schlüssel wird beim Update entfernt", () => {
  assert.equal(legacyKeyRemoved, true);
});

test("Mistral Small ist Standard und alte Modellnamen werden ersetzt", () => {
  assert.equal(settings.model, MODEL_SMALL);
  store.set("model", "claude-opus-5-5");
  assert.equal(settings.model, MODEL_SMALL);
  settings.model = MODEL_LARGE;
  assert.equal(settings.model, MODEL_LARGE);
});

test("die Vercel-Adresse wird beim Speichern normalisiert", () => {
  settings.mistralEndpoint = "  https://example.vercel.app/api/mistral/  ";
  assert.equal(settings.mistralEndpoint, "https://example.vercel.app/api/mistral");
});

test("der App-Schlüssel ist eine lange Zufallszeichenkette", () => {
  const first = mistral.createAppKey();
  const second = mistral.createAppKey();
  assert.match(first, /^[0-9a-f]{64}$/);
  assert.match(second, /^[0-9a-f]{64}$/);
  assert.notEqual(first, second);
});

test("die Konfiguration verlangt Adresse und App-Schlüssel", () => {
  assert.equal(mistral.isConfigured(), false);
  settings.mistralEndpoint = "https://example.vercel.app/api/mistral";
  settings.mistralAppKey = "test-app-key";
  assert.equal(mistral.isConfigured(), true);
});

test("die App sendet Ablauf, Nutzdaten, Modell und App-Schlüssel an Vercel", async () => {
  settings.mistralEndpoint = "https://example.vercel.app/api/mistral";
  settings.mistralAppKey = "test-app-key";
  settings.model = MODEL_LARGE;
  let captured;
  globalThis.fetch = async (url, options) => {
    captured = { url, options };
    return Response.json({ artist: "Kraftwerk", title: "Autobahn" });
  };
  const result = await mistral.recognizeCover("aGVsbG8=");
  assert.equal(result.artist, "Kraftwerk");
  assert.equal(captured.url, "https://example.vercel.app/api/mistral");
  assert.equal(captured.options.method, "POST");
  assert.equal(captured.options.headers["X-Vinyl-Key"], "test-app-key");
  const sent = JSON.parse(captured.options.body);
  assert.equal(sent.operation, "recognizeCover");
  assert.equal(sent.payload.image, "aGVsbG8=");
  assert.equal(sent.model, MODEL_LARGE);
});

test("die Plattenauswahl gibt weiterhin ein ID-Array zurück", async () => {
  settings.mistralEndpoint = "https://example.vercel.app/api/mistral";
  settings.mistralAppKey = "test-app-key";
  globalThis.fetch = async () => Response.json({ record_ids: [3, 1] });
  assert.deepEqual(await mistral.pickRecords("Dinner", 60, "1 | Interpret | Album"), [3, 1]);
});

test("Fehlermeldungen des Vermittlungsdienstes bleiben sichtbar", async () => {
  settings.mistralEndpoint = "https://example.vercel.app/api/mistral";
  settings.mistralAppKey = "test-app-key";
  globalThis.fetch = async () => Response.json({ error: "Kontingent aufgebraucht" }, { status: 402 });
  await assert.rejects(mistral.recognizeCover("aGVsbG8="), /Kontingent aufgebraucht/);
});

test("unsichere Adressen werden vor dem Netzaufruf abgelehnt", async () => {
  settings.mistralEndpoint = "http://example.com/api/mistral";
  settings.mistralAppKey = "test-app-key";
  let called = false;
  globalThis.fetch = async () => { called = true; return Response.json({}); };
  await assert.rejects(mistral.recognizeCover("aGVsbG8="), /HTTPS-Adresse/);
  assert.equal(called, false);
});
