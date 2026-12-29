import { test } from "node:test";
import assert from "node:assert/strict";
import { pageParagraphs } from "../page-layout.js";
import { batches, extractPage, translatePage } from "../page-translation.js";

const viewport = { width: 600, height: 800, transform: [1, 0, 0, -1, 0, 800] };
const content = items => ({ items, styles: { f: { ascent: .8 } } });
const text = (str, x, y, width, height = 10) => ({
  str, width, height, transform: [height, 0, 0, height, x, 800 - y], fontName: "f",
});
const rule = (y, left = 60, right = 540) => ["constructPath", [left, 800 - y, right, 800 - y]];
const blocks = (items, ops) => pageParagraphs(content(items), viewport, ops);
const signal = new AbortController().signal;

test("a transformed figure and running head are removed before measuring the body font", () => {
  const items = [
    text("Long running title on every page", 140, 55, 320, 8),
    ...Array.from({ length: 45 }, (_, i) => text("A small label inside the chart", 85, 95 + i * 4, 120, 5)),
    text("Figure 14 | Overview of our process.", 60, 305, 425),
    text("Including its final stage.", 60, 317, 120),
    text("6.1.2. Multi-Domain Coverage", 60, 350, 250),
    text("Our language models were trained on text.", 60, 370, 400),
    text("Report footer", 90, 764, 110, 8),
  ];
  const ops = [rule(60), ["save"], ["transform", [1, 0, 0, 1, 60, 510]],
    ["paintFormXObjectBegin", [[2, 0, 0, 2, 0, 0], [0, 0, 240, 105]]],
    ["paintFormXObjectEnd"], ["restore"], rule(750)];
  const rows = blocks(items, ops);
  assert.deepEqual(rows.map(b => b.kind), ["caption", "heading", "body"]);
  assert.match(rows[0].text, /Figure 14[\s\S]*final stage/);
  assert.doesNotMatch(JSON.stringify(rows), /running title|small label|footer/);
});

test("a first-page title and a full-page background image do not erase prose", () => {
  const items = [text("Research paper title", 100, 52, 320, 20), text("Introductory text.", 60, 110, 200)];
  const rows = blocks(items, [rule(64), ["save"], ["transform", [600, 0, 0, 800, 0, 0]],
    ["paintImageXObject"], ["restore"]]);
  assert.deepEqual(rows.map(b => b.kind), ["heading", "body"]);
});

test("dense axis labels above a caption stay out of the request, even without an image object", () => {
  const labels = Array.from({ length: 12 }, (_, i) => text("Axis " + i, 120, 121 + i * 9, 60, 6));
  const rows = blocks([text("Body above the chart is retained without modification.", 60, 90, 468),
    ...labels, text("Figure 5: Performance results.", 60, 251, 440),
    text("Interpretation of the results.", 60, 280, 220)]);
  assert.deepEqual(rows.map(b => b.kind), ["body", "caption", "body"]);
  assert.doesNotMatch(JSON.stringify(rows), /Axis/);
});

const sample = [
  text("Table 1 | Overview of experts.", 60, 85, 310),
  text("Domain", 66, 115, 55), text("Expert Families", 180, 115, 135), text("Count", 487, 115, 43),
  text("Coding", 66, 142, 60), text("Performance engineering and training.", 180, 142, 266),
  text("Data curation and code generation.", 180, 154, 238), text("9", 502, 142, 7),
  text("Total", 66, 352, 40), text("28", 502, 352, 16),
  text("Optimization and training stability", 60, 396, 200),
  text("are discussed below with the optimized training recipe.", 60, 408, 480),
];
const lines = [rule(102), rule(125), rule(339), rule(361), rule(740)];

test("one original crop preserves multiline cells, leaves notes and skips cells in the API body", async () => {
  const rows = blocks(sample, lines);
  assert.deepEqual(rows.map(b => b.kind), ["caption", "table", "body"]);
  const original = rows[1];
  assert.equal(original.text, "");
  assert.ok(original.crop.top < 102 / 800 && original.crop.bottom > 361 / 800 && original.crop.bottom < .48);
  const requests = [];
  await translatePage(rows, signal, () => {}, async (_system, body) => {
    requests.push(JSON.parse(body));
    return "@@1@@标题\n@@3@@正文";
  });
  assert.deepEqual(requests[0].map(b => b.id), [1, 3]);
  assert.doesNotMatch(JSON.stringify(requests), /Coding|curation|Count|crop/);
});

test("aligned borderless rows stay together but aligned double columns of prose are preserved", () => {
  const cap = text("Table 2: Test.", 60, 100, 120);
  const cells = [120, 133, 146, 159].flatMap((y, i) =>
    [text("Layer " + i, 60, y, 75), text("Group " + i, 183, y, 74), text(String(i * 2), 320, y, 32)]);
  const rows = blocks([cap, ...cells, text("The next paragraph remains.", 60, 192, 210)]);
  assert.deepEqual(rows.map(b => b.kind), ["caption", "table", "body"]);
  const columns = [121, 134, 147, 160].flatMap(y => [text("This text starts on the left and continues down.", 60, y, 228),
    text("The next column contains several more sentences.", 310, y, 225)]);
  assert.ok(!blocks([cap, ...columns]).some(b => b.kind === "table"));
});

test("a display crop excludes the equation tag and preceding words, but both sides locate the formula", () => {
  const rows = blocks([text("The derivative with respect to", 60, 132, 170), text("w", 233, 132, 7),
    text("k", 240, 134, 4, 7), text("is", 247, 132, 8), text("g = A", 284, 146, 52),
    text("x", 343, 134, 8, 7), text("v", 343, 158, 8, 7), text("(23)", 515, 146, 22),
    text("where the definition holds.", 60, 181, 210)]);
  assert.match(rows[0].text, /is$/);
  assert.equal(rows[1].label, "(23)");
  assert.equal(rows[1].lines.length, 2);
  assert.ok(rows[1].crop.right < .65 && rows[1].crop.left > .45 && rows[1].bounds.right > .88);
  assert.ok(rows[1].crop.top < .163 && rows[1].crop.bottom > .2);
  assert.deepEqual(batches(rows)[0].map(b => b.id), [1, 3]);
});

test("one multiline equation with a centred tag stays local even when there is no prose", async () => {
  const items = [text("A = B", 193, 212, 111), text("+ C", 227, 251, 101),
    text("+ D", 227, 294, 101), text("(14)", 514, 252, 20)];
  const pdf = { numPages: 1, getPage: async () => ({ getViewport: () => viewport,
    getTextContent: async () => content(items), rotate: 0 }) };
  const { blocks: rows } = await extractPage(pdf, 1, signal);
  assert.deepEqual(rows.map(b => b.kind), ["formula"]);
  assert.ok(rows[0].crop.top < 212 / 800 && rows[0].crop.bottom > 294 / 800);
  await translatePage(rows, signal, assert.fail, assert.fail);
});

test("a wrapped parameter list is ordinary prose, not a display formula", () => {
  const rows = blocks([text("We use the small model with (H=768, Total Param-", 306, 131, 222),
    text("eters=110M) and Large (L=24, H=1024,", 306, 144, 222),
    text("A=16, Total Parameters=340M).", 306, 157, 168)]);
  assert.equal(rows.length, 1);
  assert.match(batches(rows)[0][0].text, /110M/);
});
