import test from "node:test";
import assert from "node:assert/strict";
import { API_KEY_SETTING, createTranslator, readTranslation, translateSelection } from "../deepseek.js";
import { medianFirst, saveTiming, startTiming, TIMINGS_KEY, TIMINGS_LIMIT } from "../timings.js";

const event = content => "data: " + JSON.stringify({ choices: [{ delta: { content } }] }) + "\n\n";
const done = "data: [DONE]\n\n";

function storage(t) {
  const previous = globalThis.chrome;
  const values = { [API_KEY_SETTING]: "test-only" };
  globalThis.chrome = {
    extension: { inIncognitoContext: false },
    storage: { local: {
      async get(key) { return { [key]: values[key] }; },
      async set(data) { Object.assign(values, data); },
    } },
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
  });
  return values;
}

test("first visible chunk arrives before completion, ignoring keep-alive and leading space", async () => {
  const encoder = new TextEncoder();
  let source;
  const body = new ReadableStream({ start(c) { source = c; } });
  const seen = [];
  const first = Promise.withResolvers();
  const result = readTranslation(new Response(body), text => {
    seen.push(text);
    first.resolve(text);
  });
  source.enqueue(encoder.encode(": keep-alive\n\n" + event("") + event("\n ") + event(" μP")));
  assert.equal(await first.promise, "μP");
  source.enqueue(encoder.encode(event(" ") + event("缩放") + done));
  source.close();
  assert.equal(await result, "μP 缩放");
  assert.deepEqual(seen, ["μP", "μP ", "μP 缩放"]);
});

test("dispatch precedes the mark hook, cached lookups skip it, retry calls it once", async t => {
  storage(t);
  const order = [];
  t.mock.method(globalThis, "fetch", () => {
    order.push("fetch");
    return Promise.resolve(new Response(event("字") + done));
  });
  const get = createTranslator(translateSelection);
  const run = refresh => get("example", new AbortController().signal, () => order.push("text"), refresh, sent => {
    assert.ok(Number.isFinite(sent));
    order.push("mark");
  });
  await run(false);
  await run(false);
  await run(true);
  assert.deepEqual(order, ["fetch", "mark", "text", "fetch", "mark", "text"]);
});

test("start, fetch, first result and first write are distinct, first chunk wins", t => {
  let now = 100;
  t.mock.method(performance, "now", () => now);
  const timing = startTiming();
  timing.request(104);
  now = 1204;
  timing.receive();
  now = 1206;
  timing.write();
  now = 1800;
  timing.receive();
  timing.write();
  assert.deepEqual(timing.finish(true, false), {
    kind: "api", prepare: 4, wait: 1100, first: 1106, total: 1700,
  });
  assert.equal(timing.finish(true, true).kind, "retry");
  const cached = startTiming();
  cached.receive();
  cached.write();
  assert.deepEqual(cached.finish(true, false), { kind: "cache", prepare: null, wait: null, first: 0, total: 0 });
  const failed = startTiming();
  assert.equal(failed.finish(false, false), null);
  failed.request(1800);
  now = 1900;
  assert.deepEqual(failed.finish(false, true), { kind: "error", prepare: 0, wait: null, first: null, total: 100 });
});

test("medians exclude cache hits, failed streams and missing samples", () => {
  const rows = [{ kind: "cache", first: 1 }, { kind: "error", first: 31 }, { kind: "api", first: null }];
  assert.equal(medianFirst(rows), null);
  rows.push({ kind: "api", first: 99 }, { kind: "retry", first: 201 });
  assert.equal(medianFirst(rows), 150);
  rows.push({ kind: "api", first: 179 });
  assert.equal(medianFirst(rows), 179);
});

test("history stays bounded, private browsing and storage failure do not add rows", async t => {
  const values = storage(t);
  const previous = Object.getOwnPropertyDescriptor(navigator, "locks");
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: (id, fn) => fn() } });
  t.after(() => {
    if (previous) Object.defineProperty(navigator, "locks", previous);
    else delete navigator.locks;
  });
  for (let i = 0; i < TIMINGS_LIMIT + 3; i++) await saveTiming({ first: i, kind: "api" });
  const rows = values[TIMINGS_KEY];
  assert.equal(rows.length, TIMINGS_LIMIT);
  assert.equal(rows.at(-1).first, 3);
  chrome.extension.inIncognitoContext = true;
  await saveTiming({ first: 700 });
  chrome.extension.inIncognitoContext = false;
  t.mock.method(chrome.storage.local, "get", () => Promise.reject(Error("offline")));
  await saveTiming({ first: 701 });
  assert.equal(values[TIMINGS_KEY], rows);
});
