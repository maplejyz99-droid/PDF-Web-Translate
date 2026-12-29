import test from "node:test";
import assert from "node:assert/strict";
import { markLineEnds } from "../line-ends.js";

function span(text, left = 10, top = 15) {
  const properties = new Map([["--font-height", "10px"]]);
  return {
    dir: "ltr", textContent: text, dataset: {},
    matches: selector => selector === "span[dir]",
    style: {
      top: top + "%", left: left + "%",
      getPropertyValue: key => properties.get(key) ?? "",
      setProperty: (key, value) => properties.set(key, value),
    },
    nextElementSibling: { tagName: "BR" },
  };
}

function page(spans) {
  return { source: {
    textLayer: { div: { querySelectorAll: () => spans } },
    viewport: { rawDims: { pageWidth: 600, pageHeight: 800 } },
  } };
}

const marked = item => "pdfselEnd" in item.dataset;

test("native line breaks and trailing punctuation work without changing text or inline words", () => {
  const word = span("the"), last = span("end.", 15), next = span("wrapped", 10, 17);
  word.nextElementSibling = last;
  last.nextElementSibling = next; // Some PDFs omit a BR after a caption.
  const final = span("partial", 10, 19);
  final.nextElementSibling = null;
  const items = [word, last, next, final];
  markLineEnds(page(items));
  assert.deepEqual(items.map(marked), [false, true, true, true]);
  assert.equal(last.textContent, "end.");
  assert.equal(last.style.getPropertyValue("--pdfsel-room"), "");
});

test("room ends before the next column regardless of paint order or slight baseline differences", () => {
  const left = span("Left.", 7, 14.7), right = span("Right", 52, 14.9);
  const otherLine = span("Next.", 12, 17);
  markLineEnds(page([right, otherLine, left]));
  assert.equal(left.style.getPropertyValue("--pdfsel-room"), "270px");
  assert.equal(right.style.getPropertyValue("--pdfsel-room"), "");
  assert.ok(marked(right));
});

test("ignore empty, vertical, RTL and unpositioned glyphs", () => {
  const rotated = span("vertical"), rtl = span("RTL"), bad = span("?");
  rotated.style.setProperty("--rotate", "90deg");
  rtl.dir = "rtl";
  bad.style.left = "";
  const items = [rotated, rtl, bad, span(" ")];
  markLineEnds(page(items));
  assert.ok(!items.some(marked));
});

test("wait for text, reuse a layer on zoom, process a replacement layer", () => {
  const items = [], event = page(items);
  markLineEnds(event);
  items.push(span("Once."));
  markLineEnds(event);
  assert.ok(marked(items[0]));
  event.source.textLayer.div.querySelectorAll = () => assert.fail("second traversal");
  markLineEnds(event);
  const other = span("Replacement");
  event.source.textLayer = page([other]).source.textLayer;
  markLineEnds(event);
  assert.ok(marked(other));
});

test("avoid extending through dense overprinted text", () => {
  const pile = Array.from({ length: 200 }, () => span("."));
  markLineEnds(page(pile));
  assert.ok(!marked(pile[0]));
});
