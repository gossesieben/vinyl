import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import handler from "../api/mistral.js";

const store = new Map();
globalThis.localStorage = {
  getItem: (key) => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => store.set(key, String(value)),
  removeItem: (key) => store.delete(key),
};

const { settings } = await import("../js/settings.js");
const mistral = await import("../js/mistral.js");
let upstreamBody;

function upstream(value) {
  return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(value) } }] }), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  store.clear();
  process.env.MISTRAL_API_KEY = "test-mistral-key";
  process.env.VINYL_APP_KEY = "test-app-key";
  process.env.VINYL_ALLOWED_ORIGINS = "https://gossesieben.github.io";
  settings.mistralEndpoint = "https://example.vercel.app/api/mistral";
  settings.mistralAppKey = "test-app-key";
  upstreamBody = null;
  globalThis.fetch = async (input, options = {}) => {
    const url = typeof input === "string" ? input : input.url;
    if (url === "https://example.vercel.app/api/mistral") {
      const request = new Request(url, { ...options, headers: { ...options.headers, Origin: "https://gossesieben.github.io" } });
      return handler.fetch(request);
    }
    if (url === "https://api.mistral.ai/v1/chat/completions") {
      upstreamBody = JSON.parse(options.body);
      if (upstreamBody.response_format.json_schema.name === "cover_recognition") {
        return upstream({
          artist: "Kraftwerk", title: "Autobahn", catalog_number: "123", label: "Label",
          year: "2009", barcode: "12-345", confidence: 0.9, notes: "",
        });
      }
      return upstream({ record_ids: [3, 1] });
    }
    throw new Error("Unerwarteter Netzaufruf");
  };
});

test("Covererkennung funktioniert durch App und Vercel-Funktion hindurch", async () => {
  const result = await mistral.recognizeCover("aGVsbG8=");
  assert.equal(result.artist, "Kraftwerk");
  assert.equal(result.barcode, "12345");
  assert.equal(upstreamBody.model, "mistral-small-2506");
  assert.equal(upstreamBody.response_format.json_schema.name, "cover_recognition");
});

test("die Plattenauswahl funktioniert durch App und Vercel-Funktion hindurch", async () => {
  const result = await mistral.pickRecords("Dinner", 60, "1 | Interpret | Album | 2000 | Rock | Pop");
  assert.deepEqual(result, [3, 1]);
  assert.equal(upstreamBody.response_format.json_schema.name, "record_selection");
  assert.match(upstreamBody.messages[1].content, /Dinner/);
});
