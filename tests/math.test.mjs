import test from "node:test";
import assert from "node:assert/strict";
import katex from "../vendor/katex/katex.mjs";
import { nextPart, displayParts, typeset } from "../math.js";
import { mathLayout, recordRun } from "../math-layout.js";
import { createTranslator } from "../deepseek.js";
import { missingReference } from "../academic.js";

test("streaming emits prose immediately and buffers only incomplete math", () => {
  assert.deepEqual(nextPart("首字\\"), { text: "首字" });
  assert.equal(nextPart("\\"), null);
  assert.equal(nextPart("\\(x_"), null);
  assert.deepEqual(nextPart("\\(x_1\\)后文"), { text: "\\(x_1\\)", tex: "x_1", display: false });
  assert.equal(nextPart("$$a=b$$").display, true);
  assert.equal(nextPart("价格为 $12.50。").text, "价格为 $12.50。");
  assert.equal(nextPart("\\[x+y", true).broken, true);
  assert.equal(nextPart("\\(x=y\\tag{1}\\)").display, true);
});

test("streaming accepts paired extra escapes and repeated math wrappers without consuming prose", () => {
  for (const [left, right] of [["\\(", "\\)"], ["\\\\(", "\\\\)"], ["\\(\\(", "\\)\\)"],
    ["\\\\[", "\\\\]"], ["\\[\\[", "\\]\\]"]]) {
    const tex = "1/\\sqrt{d_k}", formula = left + tex + right;
    for (let i = 1; i < formula.length; i++) assert.equal(nextPart(formula.slice(0, i)), null);
    assert.deepEqual(nextPart(formula + "之后"), { text: formula, tex, display: left.endsWith("[") });
    assert.equal(nextPart("之前" + left).text, "之前");
    assert.equal(nextPart(left + tex, true).broken, true);
  }
  assert.equal(nextPart("前文\\\\").text, "前文");
  assert.equal(nextPart("\\(a\\)\\(b\\)").tex, "a");
  assert.equal(nextPart("\\\\(\\\\frac{1}{\\\\sqrt{d_k}}\\\\)").tex, "\\frac{1}{\\sqrt{d_k}}");
  const matrix = "\\begin{matrix}a&b\\\\c&d\\end{matrix}";
  assert.equal(nextPart("\\\\[" + matrix + "\\\\]").tex, matrix);
  assert.equal(nextPart("\\\\(x\\)", true).broken, true);
});

test("narrow panel wraps only at top-level boundaries, retaining number and nested math", () => {
  const a = "\\mathcal E_i=\\operatorname{TopK}_e\\left(s_{i,e}+b_e,k\\right),";
  const b = "g_{i,e}=\\gamma\\frac{s_{i,e}}{\\sum_{e'\\in\\mathcal E_i}s_{i,e'}},";
  const c = "e\\in\\mathcal E_i.";
  const { parts, label } = displayParts(a + "\\quad " + b + "\\qquad " + c + "\\tag{9}");
  assert.equal(label, "(9)");
  assert.deepEqual(parts, [a, b, c]);
  for (const s of parts) assert.match(katex.renderToString(s, { throwOnError: true }), /class="katex"/);
  assert.equal(displayParts("\\begin{aligned}x&=y, &z&=a\\end{aligned}").parts.length, 1);
  assert.equal(displayParts("f(1, 2)=1,000\\,x").parts.length, 1);
});

test("malformed formula and external, HTML or unbounded commands cannot be rendered as trusted markup", () => {
  for (const s of ["", "x".repeat(4100), "\\href{https://example.org}{x}", "\\includegraphics{x}",
    "\\htmlClass{test}{x}", "\\def\\a{\\a}"]) {
    assert.throws(() => typeset(s, true, null), /Unsupported/);
  }
  assert.throws(() => katex.renderToString("\\frac{x}", { throwOnError: true }));
});

function layout(data) {
  const runs = [];
  for (const [s, x, y, w, h, font] of data) {
    recordRun(runs, s, { left: x, right: x + w, top: y, height: h }, font);
  }
  return mathLayout(runs);
}

test("restore transpose above a square-root denominator using only PDF run geometry", () => {
  const data = [
    ["x=", 0, 10, 14, 12], ["QK", 16, 2, 15, 12], ["T", 31, 0, 6, 9],
    ["√", 16, 10, 10, 12], ["d", 26, 20, 5, 12], ["k", 31, 24, 4, 9],
    ["(1)", 72, 10, 14, 12],
  ];
  const a = layout(data);
  assert.equal(a.hints, "(1) x=\\frac{QK^{T}}{√d_{k}}");
  assert.equal(a.equations.length, 1);
  assert.ok(a.equations[0].right < 72);
  assert.equal(layout(data.map(([s, ...args]) => [s, ...args.map(n => n * 1.72)])).hints, a.hints);
});

test("font-specific remapping is isolated to math fonts, never plain accented text", () => {
  const runs = [];
  for (const [s, font] of [["Í", ""], ["Í", "txexs"], ["E", "txsys"], ["E"], ["ℓ"], ["\x00", "txexs"], ["\x01", "txexs"]]) {
    recordRun(runs, s, { left: 0, right: 12, top: 10, height: 12 }, font);
  }
  assert.deepEqual(runs.map(r => r.s), ["Í", "∑", "\\mathcal{E}", "E", "\\ell", "(", ")"]);
  assert.equal(layout([["See Figure", 0, 0, 55, 12], ["(1)", 80, 0, 10, 12]]).equations.length, 0);
});

test("a summation lower limit stays inside the denominator and retains primes", () => {
  const m = layout([
    ["g", 0, 10, 6, 13], ["i,e", 6, 15, 10, 9], ["=γ", 20, 10, 15, 14],
    ["s", 57, 0, 5, 13], ["i,e", 62, 5, 10, 9], ["Í", 37, 9, 3, 14, "txexs"],
    ["e", 48, 25, 4, 9], ["′", 52, 23, 2, 8], ["∈ E", 56, 25, 13, 10, "txsys"],
    ["i", 69, 28, 2, 7], ["s", 75, 19, 5, 13], ["i,e", 80, 24, 10, 9],
    ["′", 90, 22, 2, 8], ["(3)", 122, 10, 16, 14],
  ]);
  assert.equal(m.hints, "(3) g_{i,e}=γ\\frac{s_{i,e}}{∑_{e′∈ \\mathcal{E}_{i}}s_{i,e′}}");
});

test("different scripts with identical flat text use independent cache entries", async () => {
  let calls = 0;
  const get = createTranslator(async (text, signal, update, sent, hints) => { calls++; return hints; });
  const ask = hints => get("x2", new AbortController().signal, null, false, null, null, hints);
  assert.deepEqual(await Promise.all([ask("x_2"), ask("x^2"), ask("x_2")]), ["x_2", "x^2", "x_2"]);
  assert.equal(await ask("x_2"), "x_2");
  assert.equal(calls, 2);
});

test("numeric checks account for TeX units, percent signs and scientific notation", () => {
  assert.equal(missingReference("110M, 3.5%, 2e-4", "110\\text{M}，3.5\\%，2\\times 10^{-4}"), false);
  assert.equal(missingReference("110M, 3.5%", "110\\text{M}，3.6\\%"), true);
});

test("double escaping a norm, set or spacing command does not create line breaks", () => {
  for (const expected of ["\\|W\\|_F", "\\{1,2\\}", "\\frac{1}{2}\\,x", "\\{a\\;b\\}"]) {
    const source = "\\\\(" + expected.replaceAll("\\", "\\\\") + "\\\\)";
    const { tex } = nextPart(source, true);
    assert.equal(tex, expected);
    assert.doesNotMatch(katex.renderToString(tex, { throwOnError: true }), /class="[^"]*newline/);
  }
  for (const expected of ["\\begin{aligned}a&=b\\\\c&=d\\end{aligned}", "a\\\\ b", "a\\\\[3pt] b"]) {
    assert.equal(nextPart("\\\\(" + expected + "\\\\)", true).tex, expected);
  }
});
