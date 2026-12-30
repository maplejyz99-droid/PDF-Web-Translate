import test from "node:test";
import assert from "node:assert/strict";
import { missingReference, preserveNumbers, termHints } from "../academic.js";
import { createTranslator } from "../deepseek.js";

test("terms are bounded, contextual hints, with no substring or duplicate matches", () => {
  const hints = termHints("Self-\nattention and SELF-ATTENTION. Tokens, token and ﬁne-tuning. Ablation studies.");
  for (const word of ["自注意力", "保留英文", "微调", "消融实验"]) assert.equal(hints.split(word).length, 2);
  assert.equal(termHints("tokenizer, retokenize, subembedding, scaling lawsuit"), "");
  assert.equal(termHints("weight decay, learning rate transfer, preconditioning, scaling laws, " +
    "gradient clipping, token, self-attention, residual connection").split("＝").length, 7);
});

test("a modifier stays attached to its own attention method", () => {
  const hints = termHints("additive attention or dot product attention\nwithout scaling");
  assert.match(hints, /未缩放的点积注意力/);
  assert.doesNotMatch(hints, /未缩放的加性/);
  assert.doesNotMatch(termHints("scaled dot-product attention"), /未缩放/);
  assert.match(termHints("healthy norms"), /正常的范数/);
});

test("preserve token even after the glossary limit", () => {
  for (const source of ["Token", "tokens per second", "weight decay, learning rate transfer, scaling laws, " +
    "gradient clipping, self-attention, residual connection, token"]) {
    assert.match(termHints(source), /保留英文/);
    assert.doesNotMatch(termHints(source), /词元/);
  }
});

test("check individual citation IDs, percentages and scientific quantities after translation", () => {
  const source = "25B, 12.70%, 10⁻⁵ and 0.08 [17, 54, 70]";
  assert.equal(missingReference(source, "250亿、12.7 ％、1e−5 和 0.08【70，17】[54]"), false);
  assert.equal(missingReference("2e-4 [5–7]", "2 × 10^{-4} [5-7]"), false);
  assert.equal(missingReference("3 layers (Fig. 4)", "三层（图四）"), false);
  for (const missing of ["25B", "12.70%", "10⁻⁵", "0.08", "54, "]) {
    assert.equal(missingReference(source, source.replace(missing, "")), true, missing);
  }
  assert.equal(missingReference("[17]", "17"), true);
  assert.equal(missingReference("3.5%", "3.5"), true);
});

const signal = new AbortController().signal;
function harness() {
  const calls = [];
  const get = createTranslator((text, signal, update, sent) => {
    const job = { ...Promise.withResolvers(), text, signal, update, sent };
    calls.push(job);
    return job.promise;
  });
  return { calls, get };
}

test("simultaneous subscribers share dispatch, stream and replay, with independent cancellation", async () => {
  const { calls, get } = harness();
  const a = new AbortController(), first = [], other = [], late = [], dispatches = [];
  const onRequest = (...args) => dispatches.push(args);
  const p = get("abc", a.signal, s => first.push(s), false, onRequest);
  const q = get("abc", signal, s => other.push(s), false, onRequest);
  calls[0].sent(101);
  calls[0].update("同");
  const r = get("abc", signal, s => late.push(s), false, onRequest);
  a.abort();
  await assert.rejects(p, { name: "AbortError" });
  assert.equal(calls[0].signal.aborted, false);
  calls[0].update("同步");
  calls[0].resolve("同步");
  assert.deepEqual(await Promise.all([q, r]), ["同步", "同步"]);
  assert.deepEqual(first, ["同"]);
  assert.deepEqual(other, ["同", "同步"]);
  assert.deepEqual(late, other);
  assert.deepEqual(dispatches, [[101, false], [101, true], [101, true]]);
  assert.equal(await get("abc", signal), "同步");
  assert.equal(calls.length, 1);
});

test("cancelling the final subscriber aborts fetch and a late response cannot poison the next one", async () => {
  const { calls, get } = harness();
  const a = new AbortController(), b = new AbortController();
  const p = get("x", a.signal), q = get("x", b.signal);
  a.abort();
  assert.equal(calls[0].signal.aborted, false);
  b.abort();
  assert.equal(calls[0].signal.aborted, true);
  const next = get("x", signal);
  calls[0].resolve("旧");
  await Promise.all([assert.rejects(p), assert.rejects(q)]);
  calls[1].resolve("新");
  assert.equal(await next, "新");
  assert.equal(await get("x", signal), "新");
  assert.equal(calls.length, 2);
});

test("latest retry wins, including a join during refresh and out-of-order completions", async () => {
  const { calls, get } = harness();
  const p = get("abc", signal);
  const q = get("abc", signal, null, true);
  const r = get("abc", signal);
  assert.equal(calls.length, 2);
  calls[1].resolve("新");
  assert.equal(await q, "新");
  assert.equal(await r, "新");
  calls[0].resolve("旧");
  assert.equal(await p, "旧");
  assert.equal(await get("abc", signal), "新");
});

test("shared failure releases all listeners and a suspect retry preserves the last good cache", async () => {
  const { calls, get } = harness();
  const text = "Growth of 3.5% [8].";
  const failures = [get(text, signal), get(text, signal)].map(p => assert.rejects(p, /offline/));
  calls[0].reject(new Error("offline"));
  await Promise.all(failures);
  let warnings = 0;
  const attempt = refresh => get(text, signal, null, refresh, null, () => ++warnings);
  const bad = attempt(false);
  calls[1].resolve("增加。");
  assert.equal(await bad, "增加。");
  const good = attempt(false);
  calls[2].resolve("增加 3.5% [8]。");
  await good;
  const retry = attempt(true);
  calls[3].resolve("增加 3.5%。");
  assert.equal(await retry, "增加 3.5%。");
  assert.equal(await attempt(false), "增加 3.5% [8]。");
  assert.equal(warnings, 2);
  assert.equal(calls.length, 4);
});

test("source spelling survives unit conversions, rounding formats and compact exponents", () => {
  for (const [source, answer] of [["25B", "250 亿"], ["128k", "12.8万"], ["15T", "15 万亿"],
    ["12,345.6", "12345.6"], ["12,345", "12345"], ["12.70%", "12.7％"], ["2e-4", "2\\times10^{-4}"]]) {
    assert.equal(missingReference(source, answer), false, source);
    assert.equal(preserveNumbers(source + " tokens", answer + " tokens"), source + " tokens");
  }
  assert.equal(preserveNumbers("1B and 1000M", "10 亿"), "10 亿");
  assert.equal(preserveNumbers("25B", "25000000000"), "25B");
  assert.equal(preserveNumbers("2e-4", "取 \\(2\\times10^{-4}\\)。"), "取 2e-4。");
  const formula = "\\(x=2\\times10^{-4}\\)";
  assert.equal(preserveNumbers("2e-4", formula), formula);
  assert.equal(missingReference("top-1 and GPT-4", "第一和 GPT 4"), false);
  assert.equal(preserveNumbers("25B", "250 亿，与 25B 对比"), "25B，与 25B 对比");
  assert.equal(preserveNumbers("25B", "25 亿"), "25 亿");
  assert.equal(missingReference("0.02–0.05", "0.02-0.05"), false);
  for (const [source, answer] of [["-3.5%", "3.5%"], ["−3.5%", "3.5%"], ["15T tokens", "1.5T"],
    ["128k", "12k"], ["25B", "25M"], ["1.2e-5", "1.2e5"]]) {
    assert.equal(missingReference(source, answer), true, source);
  }
});

test("only trusted numbers enter the selection cache, with source notation", async () => {
  let calls = 0, warnings = 0;
  const get = createTranslator(async () => ++calls === 1 ? "25 亿" : "250 亿");
  for (const expected of ["25 亿", "25B", "25B"]) {
    assert.equal(await get("25B", signal, null, false, null, () => warnings++), expected);
  }
  assert.equal(calls, 2);
  assert.equal(warnings, 1);
});
