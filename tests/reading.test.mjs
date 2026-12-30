import test from "node:test";
import assert from "node:assert/strict";
import { streamPaint } from "../stream-paint.js";
import { splitSize } from "../page-split.js";
import { readingPosition, restoredTop } from "../page-position.js";
import { peekBox } from "../page-originals.js";
import { readTranslation, translationIssue } from "../deepseek.js";

test("preview fits the visible paper and avoids the source when one side is free", () => {
  for (const width of [320, 880]) {
    const port = { left: 10, top: 32, width, height: 440 };
    for (const top of [45, 394]) {
      const source = { top, bottom: top + 40 };
      const box = peekBox(port, source, 1040, 123);
      const bottom = box.top + 26 + (box.width - 32) * 123 / 1040;
      assert.ok(box.left >= port.left && box.left + box.width <= port.left + width);
      assert.ok(box.top >= port.top && bottom <= port.top + port.height);
      assert.ok(bottom < top || box.top > source.bottom);
    }
  }
});

test("a browser scroll clamp during a divider drag never replaces a chosen row or a manual offset", t => {
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  t.after(() => delete globalThis.ResizeObserver);
  let dragging = false, scroll;
  const list = { clientHeight: 300, scrollHeight: 1800, scrollTop: 0,
    getBoundingClientRect: () => ({ top: 0 }),
    addEventListener(type, fn) { if (type === "scroll") scroll = fn; } };
  const rows = Array.from({ length: 9 }, (_, i) => ({ row: { getBoundingClientRect() {
    const height = list.scrollHeight / 9;
    const top = i * height - list.scrollTop;
    return { top, height, bottom: top + height };
  } } }));
  const pos = readingPosition(list, () => dragging);
  pos.attach(rows);
  pos.select(9);
  for (const manual of [false, true]) {
    if (manual) { list.scrollTop = 770; scroll(); }
    const initial = list.scrollTop;
    dragging = true;
    list.scrollHeight = 720;
    list.scrollTop = 420;
    scroll();
    pos.restore();
    list.scrollHeight = 1800;
    dragging = false;
    pos.restore();
    assert.equal(list.scrollTop, initial);
  }
  pos.detach();
});

test("deliver the first chunk synchronously, coalesce subsequent updates, flush and cancel", t => {
  const frames = new Map(), calls = [];
  let count = 0;
  globalThis.requestAnimationFrame = callback => { frames.set(++count, callback); return count; };
  globalThis.cancelAnimationFrame = id => frames.delete(id);
  t.after(() => {
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  });
  const paint = streamPaint((value, final) => { calls.push([value, final]); return "painted"; });
  paint.update("甲");
  assert.deepEqual(calls, [["甲", false]]);
  paint.update("甲乙");
  paint.update("甲乙丙");
  assert.equal(frames.size, 1);
  frames.get(1)();
  frames.clear();
  paint.update("甲乙丙丁");
  assert.equal(paint.update("甲乙丙丁。", true), "painted");
  assert.equal(frames.size, 0);
  assert.deepEqual(calls.slice(1), [["甲乙丙", false], ["甲乙丙丁。", true]]);
  const cancelled = streamPaint(value => calls.push(value));
  cancelled.update("初");
  cancelled.update("初稿");
  cancelled.cancel();
  assert.equal(frames.size, 0);
  assert.equal(calls.at(-1), "初");
});

test("keep the original legible when an outline or resize takes space", () => {
  for (const width of [360, 620, 621, 725]) assert.ok(splitSize(width).stacked);
  for (const room of [792, 850, 1050, 1051, 1440]) {
    for (const preferred of [180, undefined, 650]) {
      const result = splitSize(room, preferred);
      assert.equal(result.stacked, false);
      assert.ok(room - result.width >= 512);
      assert.ok(result.width >= 272);
    }
  }
});

test("restore a paragraph across wrapping and preserve a manual position inside a long paragraph", () => {
  const active = { id: 9, fraction: 0, at: .5 };
  assert.equal(restoredTop(active, 900, 70, 400), 700);
  assert.equal(restoredTop(active, 1200, 70, 400), 1000);
  assert.equal(restoredTop(active, 1200, 600, 400), 1200);
  const manual = { id: 7, fraction: .6, at: 0, manual: true };
  assert.equal(restoredTop(manual, 400, 800, 300), 880);
});

test("settings actions only appear on authentication errors and length hints follow the mode", async () => {
  assert.equal(translationIssue({ code: "missing-key" }).settings, "打开设置");
  assert.equal(translationIssue({ code: 401 }, true).settings, "检查密钥");
  assert.equal(translationIssue({ code: 429 }).settings, "");
  await assert.rejects(readTranslation(Response.json({ choices: [{ finish_reason: "length" }] })), err => {
    assert.match(translationIssue(err, true).message, /划词/);
    assert.match(translationIssue(err).message, /选区/);
    return true;
  });
});
