import test from "node:test";
import assert from "node:assert/strict";
import { createTranslator, isTerm, readTranslation, translateSelection } from "../deepseek.js";

const signal = new AbortController().signal;
const event = (content, reason = null) =>
  "data: " + JSON.stringify({ choices: [{ delta: { content }, finish_reason: reason }] }) + "\r\n\r\n";
const done = "data: [DONE]\n\n";

test("distinguish academic terms from sentences, formulas and PDF line breaks", () => {
  for (const term of ["weight decay", "self-attention", "AdamW", "μP", "in-context learning"]) {
    assert.equal(isTerm(term), true, term);
  }
  for (const sentence of ["It is stable", "We compare.", "a = b + c", "self-\nattention", "one two three four five"]) {
    assert.equal(isTerm(sentence), false, sentence);
  }
});

test("incremental SSE survives byte splits including Chinese, CRLF and keep-alives", async () => {
  const raw = ": keep-alive\r\n\r\n" + event("权重") + event("衰减") + event("", "stop") + done;
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of new TextEncoder().encode(raw)) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  const seen = [];
  assert.equal(await readTranslation(response, text => seen.push(text)), "权重衰减");
  assert.deepEqual(seen, ["权重", "权重衰减"]);
});

test("reject incomplete, empty, malformed and truncated streams", async () => {
  for (const data of [event("半截"), done, "data: {\n\n", event("过长", "length") + done,
    event("", "content_filter") + done, 'data: {"error":{}}\n\n' + done]) {
    await assert.rejects(readTranslation(new Response(data), () => {}));
  }
  const json = Response.json({ choices: [{ message: { content: "完整译文" }, finish_reason: "stop" }] });
  assert.equal(await readTranslation(json), "完整译文");
});

test("one request per original selection, with numeric guidance only when needed", async t => {
  const original = "We use self-\nattention. The hyperpara-\nmeters are fixed.";
  const numeric = "We trained on 25B tokens.";
  const previous = globalThis.chrome;
  globalThis.chrome = { storage: { local: { get: async key => ({ [key]: "test-only" }) } } };
  t.after(() => {
    if (previous === undefined) delete globalThis.chrome;
    else globalThis.chrome = previous;
  });
  const fake = t.mock.method(globalThis, "fetch", async (url, options) => {
    const body = JSON.parse(options.body);
    assert.equal(url, "https://api.deepseek.com/chat/completions");
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(body.stream, true);
    assert.equal(body.messages.length, 2);
    if (body.messages[1].content === numeric) {
      assert.match(body.messages[0].content, /25B.*不换算/);
      return new Response(event("用 250 亿 tokens 训练。") + done);
    }
    assert.deepEqual(body.messages[1], { role: "user", content: original });
    assert.match(body.messages[0].content, /连字符/);
    assert.doesNotMatch(body.messages[0].content, /不换算/);
    assert.match(body.messages[0].content, /只输出译文/);
    return new Response(event("译文") + done);
  });
  await assert.rejects(translateSelection("a".repeat(4001), signal), /4,000/);
  const get = createTranslator();
  assert.equal(await get(original, signal), "译文");
  assert.equal(await get(original, signal), "译文");
  assert.equal(fake.mock.callCount(), 1);
  assert.equal(await get(numeric, signal), "用 25B tokens 训练。");
  assert.equal(await get(numeric, signal), "用 25B tokens 训练。");
  assert.equal(fake.mock.callCount(), 2);
});

test("cache evicts least recently used, resets per document and supports explicit refresh", async () => {
  let count = 0;
  const request = async () => ++count;
  const get = createTranslator(request);
  for (let i = 0; i < 100; i++) await get(String(i), signal);
  assert.equal(await get("0", signal), 1);
  await get("new", signal);
  assert.equal(await get("0", signal), 1);
  assert.equal(await get("1", signal), 102);
  assert.equal(await get("1", signal, null, true), 103);
  assert.equal(await get("1", signal), 103);
  assert.equal(await createTranslator(request)("1", signal), 104);
});

test("failed and aborted translations cannot replace a complete cached result", async () => {
  let fail = true;
  const get = createTranslator(async () => {
    if (fail) throw new Error("offline");
    return "成功";
  });
  await assert.rejects(get("x", signal));
  fail = false;
  await assert.rejects(get("x", AbortSignal.abort()));
  fail = true;
  await assert.rejects(get("x", signal));
  fail = false;
  assert.equal(await get("x", signal), "成功");
  fail = true;
  await assert.rejects(get("x", signal, null, true));
  assert.equal(await get("x", signal), "成功");
});
