import test from "node:test";
import assert from "node:assert/strict";
import { pageParagraphs } from "../page-layout.js";
import { batches, extractPage, pageDecoder, translatePage } from "../page-translation.js";

const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
const text = (str, x, y, width = 205, height = 10) => ({
  str, width, height, transform: [height, 0, 0, height, x, 800 - y], fontName: "body",
});
const content = items => ({ items, styles: { body: { ascent: .8 } } });
const blocks = items => pageParagraphs(content(items), viewport);
const signal = new AbortController().signal;
const paragraph = id => ({ id, kind: "body", text: "Paragraph " + id, layout: "" });

test("conference running headers at body size do not become a paragraph", () => {
  const sentence = "Published as a conference paper at ICLR 2026";
  const result = blocks([text(sentence, 60, 76), text("Weight decay is set independently.", 60, 124),
    text(sentence, 60, 177)]);
  assert.equal(result.length, 2);
  assert.match(result[0].text, /^Weight/);
  assert.equal(result[1].text, sentence);
});

test("a small stacked fraction in prose keeps its denominator and trailing words in the same row", () => {
  const result = blocks([text("We define the alignment as", 60, 150, 119),
    text("α", 181, 150, 7), text("W", 188, 152, 6, 7), text(":=", 196, 150, 10),
    text("∥Y∥", 217, 145, 16, 7), text("∥W∥∥X∥", 208, 153, 33, 7),
    text("which relates the magnitudes.", 244, 150, 160)]);
  assert.equal(result.length, 1);
  assert.equal(result[0].lines.length, 1);
  assert.match(result[0].text, /∥Y∥\/\(∥W∥∥X∥\) which/);
});

test("a subscript directly below a transpose is not a denominator", () => {
  const [row] = blocks([text("We compute the logit", 60, 150, 100),
    text("w", 165, 150, 7), text("⊤", 172, 145, 6, 7), text("k", 172, 153, 5, 7),
    text("using the hidden state.", 183, 150, 115)]);
  assert.ok(!row.text.includes("/"));
});
const fakePage = items => ({
  rotate: 90,
  getTextContent: async () => content(items),
  getViewport: params => {
    assert.deepEqual(params, { rotation: 0, scale: 1 });
    return viewport;
  },
});

test("only extract the requested page, even when navigation races getPage", async () => {
  let current = 4;
  const calls = [];
  const pdf = {
    numPages: 12,
    async getPage(n) {
      calls.push(n);
      current++;
      return fakePage([text("Only the fourth page.", 60, 200)]);
    },
  };
  const result = await extractPage(pdf, current, signal);
  assert.deepEqual([result.width, result.height, result.total], [600, 800, 1]);
  assert.equal(current, 5);
  assert.deepEqual(calls, [4]);
  assert.equal(result.number, 4);
  assert.equal(result.rotation, 90);
  assert.equal(result.blocks[0].text, "Only the fourth page.");
  assert.equal(result.blocks[0].bounds.left, .1);
  assert.equal(result.blocks[0].bounds.top, .24);
  for (const invalid of [0, -1, 13, 3.5]) {
    await assert.rejects(extractPage(pdf, invalid, signal), /当前页/);
  }
  assert.deepEqual(calls, [4]);
});

test("no text, oversized pages and aborted extraction cannot start page translation", async () => {
  const pdf = items => ({ numPages: 1, getPage: async () => fakePage(items) });
  await assert.rejects(extractPage(pdf([text("1", 300, 776)]), 1, signal), /没有可翻译/);
  await assert.rejects(extractPage(pdf([text("text".repeat(1000), 20, 100)]), 1, signal), /过多/);
  const stop = new AbortController();
  const pending = extractPage(pdf([text("test", 20, 100)]), 1, stop.signal);
  stop.abort();
  await assert.rejects(pending, { name: "AbortError" });
});

test("two-column paper reads down the left column first and skips a vertical stamp", () => {
  const items = [text("1 Introduction", 80, 75, 410, 14)];
  for (const y of [110, 122, 134, 146]) {
    items.push(text("Left column material " + y, 60, y, 228));
    items.push(text("Right column material " + y, 310, y, 225));
  }
  items.push({ ...text("Arxiv margin stamp", 10, 440), transform: [0, 10, -10, 0, 10, 440] });
  const rows = blocks(items);
  assert.deepEqual(rows.map(r => r.kind), ["heading", "body", "body"]);
  assert.equal(rows[1].lines.length, 4);
  assert.match(rows[1].text, /^Left[\s\S]+146$/);
  assert.match(rows[2].text, /^Right[\s\S]+146$/);
  assert.ok(rows[1].bounds.right < rows[2].bounds.left);
});

test("a numbered equation stays in the PDF, while identifiers, numbers and hyphens stay in prose", () => {
  const rows = blocks([
    text("The self-", 80, 100), text("attention layer uses 3, 5 and 9 tokens.", 80, 112),
    text("a = b", 250, 148, 52), text("(9)", 512, 148, 15),
    text("Table 1: Test errors.", 80, 181), text("model", 91, 220, 32), text("12.3", 210, 220, 25),
    text("Next paragraph.", 80, 262),
  ]);
  assert.deepEqual(rows.map(r => r.kind), ["body", "formula", "caption", "body"]);
  assert.match(rows[0].text, /self-\nattention/);
  assert.equal(rows[1].label, "(9)");
  assert.deepEqual(batches(rows)[0].map(r => r.id), [1, 3, 4]);
});

test("streaming markers split across SSE packets never leak into translated text", () => {
  const data = [1, 3].map(paragraph), final = [], updates = [];
  const decode = pageDecoder(data, (b, value, done) => {
    updates.push(value);
    if (done) final.push([b.id, value]);
  });
  const answer = "@@1@@第一段\r\n@@3@@第二段 \\(x_i\\)";
  for (let n = 1; n <= answer.length; n++) decode(answer.slice(0, n));
  decode(answer, true);
  assert.deepEqual(final, [[1, "第一段"], [3, "第二段 \\(x_i\\)"]]);
  assert(!updates.some(s => s.includes("@")));
});

test("several streamed groups of markers commit each paragraph once, even with gaps and indentation", () => {
  const ids = [1, 2, 4, 6, 9, 10, 11, 16];
  const answer = ids.map(id => "  @@" + id + "@@\t段落" + id).join("\r\n");
  for (const chunk of [1, 7, 30, 61, 120]) {
    const result = [];
    const decode = pageDecoder(ids.map(paragraph), (b, value, done) => {
      assert(!value.includes("@"));
      if (done) result.push([b.id, value]);
    });
    for (let i = chunk; i < answer.length; i += chunk) decode(answer.slice(0, i));
    decode(answer, true);
    assert.deepEqual(result, ids.map(id => [id, "段落" + id]));
  }
});

test("incomplete trailing markers cannot turn an interrupted response into a completed page", () => {
  const finished = [];
  const decode = pageDecoder([1, 3].map(paragraph), (b, v, done) => {
    if (done) finished.push(b.id);
  });
  const text = "@@1@@甲\n@@3@@乙\n@@4@";
  decode(text);
  assert.throws(() => decode(text, true), /编号/);
  assert.deepEqual(finished, [1]);
});

test("reject missing, duplicated, reordered and empty replies before committing the wrong paragraph", () => {
  for (const raw of ["@@1@@甲", "@@1@@甲\n@@1@@乙", "@@2@@乙\n@@1@@甲", "@@1@@甲@@2@@乙", "@@1@@\n@@2@@乙", "甲乙"]) {
    const done = [];
    const decode = pageDecoder([1, 2].map(paragraph), (b, value, final) => { if (final) done.push(b.id); });
    assert.throws(() => decode(raw, true), /编号/);
    assert.deepEqual(done, []);
  }
});

test("send only text and layout, skip completed rows on retry, keep at most two batches in flight", async () => {
  const rows = Array.from({ length: 22 }, (_, i) => paragraph(i + 1));
  rows[0].done = true;
  rows[1].kind = "formula";
  Object.assign(rows[2], { text: "token", layout: "x_{i}", lines: [1], value: "partial" });
  let peak = 0, running = 0;
  const calls = [], results = [];
  const send = async (instructions, body, signal, update) => {
    const data = JSON.parse(body);
    assert.match(instructions, /token/);
    calls.push(...data);
    peak = Math.max(peak, ++running);
    await Promise.resolve();
    running--;
    const answer = data.map(b => "@@" + b.id + "@@译文" + b.id).join("\n");
    update(answer);
    return answer;
  };
  await translatePage(rows, signal, (b, value, done) => {
    if (done) { b.done = true; results.push(b.id); }
  }, send);
  assert.equal(peak, 2);
  assert.equal(calls.length, 20);
  assert.deepEqual(calls[0], { id: 3, text: "token", math: "x_{i}" });
  assert.deepEqual(results.sort((a, b) => a - b), rows.slice(2).map(b => b.id));
  assert.deepEqual(batches(rows), []);
});

test("tell the model the exact markers when numbers skip a PDF original", async () => {
  const rows = [paragraph(1), { id: 2, kind: "formula" }, paragraph(3)];
  const written = [];
  await translatePage(rows, signal, (b, value, done) => {
    if (done) written.push([b.id, value]);
  }, async (system, body) => {
    assert.match(system, /@@1@@ @@3@@/);
    assert.deepEqual(JSON.parse(body).map(b => b.id), [1, 3]);
    return "@@1@@甲\n@@3@@乙";
  });
  assert.deepEqual(written, [[1, "甲"], [3, "乙"]]);
});

test("stopping mid-stream drops late chunks and prevents queued page requests", async () => {
  const stop = new AbortController();
  const rows = Array.from({ length: 18 }, (_, i) => paragraph(i + 1));
  let sent = 0;
  await assert.rejects(translatePage(rows, stop.signal, () => assert.fail("stale update"), async (_, body, s, write) => {
    sent++;
    await Promise.resolve();
    stop.abort();
    write("@@" + JSON.parse(body)[0].id + "@@stale");
  }), { name: "AbortError" });
  assert.equal(sent, 2);
});

test("short second columns and small overruns preserve column order", () => {
  for (const right of [2, 6]) {
    const items = [];
    for (let i = 0; i < 6; i++) {
      items.push(text("The left column material " + i, 60, 120 + 12 * i, i === 3 ? 248 : 228));
      if (i < right) items.push(text("The right column material " + i, 310, 120 + 12 * i, 225));
    }
    const output = blocks(items).map(b => b.text).join(" ");
    assert.ok(output.indexOf("material 5") < output.indexOf("right column"));
    assert.equal(output.match(/right column/g)?.length, right);
  }
});

test("rotated landscape text and drawings share a coordinate system, vertical stamps stay excluded", async () => {
  for (const rotate of [90, 270]) {
    const sign = rotate === 90 ? 1 : -1;
    const item = { ...text("Landscape text the reader should see.", 50, 200),
      transform: [0, sign * 10, -sign * 10, 0, sign > 0 ? 500 : 100, sign > 0 ? 50 : 750] };
    const page = { rotate, getTextContent: async () => content([item, text("Stamp", 100, 300)]),
      getViewport: options => {
        assert.equal(options.rotation, rotate);
        return { width: 800, height: 600,
          transform: sign > 0 ? [0, 1, 1, 0, 0, 0] : [0, -1, -1, 0, 800, 600] };
      } };
    const row = await extractPage({ numPages: 1, getPage: async () => page }, 1, signal);
    assert.equal(row.rotation, 0);
    assert.equal(row.layoutRotation, rotate);
    assert.equal(row.blocks[0].text, item.str);
    assert.equal(row.blocks[0].bounds.left, 50 / 800);
    assert.equal(row.blocks[0].bounds.top, 492 / 600);
  }
});

test("hanging references, wrapped headings, questions and small footnotes", () => {
  const items = [text("The first line of the title", 100, 100, 400, 15),
    text("The second line", 200, 118, 200, 15), text("[12] Example author and title of a paper", 80, 155),
    text("the rest of the reference", 96, 167, 150), text("[13] Another citation.", 80, 179),
    text("C.1 Effect of the number of steps", 80, 230), text("1. Question: How much training", 80, 260),
    text("is required?", 95, 272), text("5", 80, 689, 4, 6), text("We used a constant seed.", 84, 692, 146)];
  const output = blocks(items);
  assert.deepEqual(output.map(b => b.kind), ["heading", "body", "body", "heading", "bullet", "body"]);
  assert.deepEqual(output.map(b => b.lines.length), [2, 2, 1, 1, 2, 1]);
  assert.match(output.at(-1).text, /^5 We/);
});

test("page stream uses original numeric notation at each paragraph boundary", () => {
  const writes = [];
  const decode = pageDecoder([{ id: 1, text: "25B tokens." }, { id: 2, text: "15T tokens." }],
    (block, value, done) => { if (done) writes.push(value); });
  decode("@@1@@250 亿 tokens。");
  decode("@@1@@250 亿 tokens。\n@@2@@15 万亿 tokens。", true);
  assert.deepEqual(writes, ["25B tokens。", "15T tokens。"]);
});
