// Real Chromium layout and PDF.js text geometry with a deterministic offline stream.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pagesPdf } from "./pdf-fixture.mjs";

const puppeteer = createRequire(import.meta.url)("puppeteer-core");
const root = resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temp = await mkdtemp(join(tmpdir(), "pdfsel-page-"));
let browser;
try {
  const file = join(temp, "reading.pdf");
  const text = Array.from({ length: 12 }, (_, i) => "BT /F 11 Tf 64 " + (725 - i * 56) +
    " Td (Paragraph number " + (i + 1) + " about training models.) Tj ET\n").join("");
  const equation = "BT /F 11 Tf 64 720 Td (Another description about learning.) Tj ET\n" +
    "BT /F 11 Tf 230 664 Td (x = y + z) Tj ET\n" +
    "BT /F 11 Tf 64 610 Td (Second complete paragraph about learning.) Tj ET\n";
  await writeFile(file, pagesPdf([text, equation, text, ""]));
  browser = await puppeteer.launch({
    executablePath: chrome, enableExtensions: true, headless: true, pipe: true,
    userDataDir: join(temp, "profile"),
  });
  const id = await browser.installExtension(root);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(8000);
  await page.setViewport({ width: 1190, height: 552 });
  await page.setRequestInterception(true);
  page.on("request", r => /^https?:/.test(r.url()) ? r.abort() : r.continue());
  await page.goto("chrome-extension://" + id + "/vendor/pdfjs/web/viewer.html");
  await page.evaluate(async () => {
    const native = window.fetch.bind(window);
    window.requests = 0;
    window.aborts = 0;
    window.fetch = (url, options) => {
      if (url !== "https://api.deepseek.com/chat/completions") return native(url, options);
      window.requests++;
      options.signal.addEventListener("abort", () => window.aborts++, { once: true });
      const content = JSON.parse(options.body).messages[1].content;
      const blocks = content.startsWith("[") && JSON.parse(content);
      const body = !blocks ? "学习\n通过训练改进模型表现。" : blocks.map(({ id }) => "@@" + id + "@@" +
        "测试第" + id + "段。" + "原文和译文应当保持对应。".repeat(9) +
        String.raw`\\(1/\sqrt{d_k}\\)`).join("\n");
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        async start(controller) {
          if (blocks) await new Promise(resolve => { (window.release ??= []).push(resolve); });
          for (let i = 0; i < body.length; i += 3) {
            const packet = { choices: [{ delta: { content: body.slice(i, i + 3) } }] };
            controller.enqueue(encoder.encode("data: " + JSON.stringify(packet) + "\n\n"));
          }
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      })));
    };
    await chrome.storage.local.set({ deepseekApiKey: "offline-test" });
  });
  await (await page.waitForSelector("#fileInput")).uploadFile(file);
  await page.waitForSelector(".textLayer .endOfContent");
  const settle = () => page.evaluate(async () => {
    for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
  });
  const state = () => page.evaluate(() => {
    const active = document.querySelector(".pdfsel-paragraph[aria-current]");
    const visible = (a, b) => {
      const box = a.getBoundingClientRect(), area = document.querySelector(b).getBoundingClientRect();
      return box.top < area.bottom && box.bottom > area.top;
    };
    return {
      id: Number(active.dataset.seq), calls: window.requests,
      right: visible(active, "#pdfsel-page-list"),
      left: visible(document.querySelector(".pdfsel-page-mark path"), "#viewerContainer"),
    };
  });
  const toggle = () => page.click("#pdfsel-page-toggle");
  await page.evaluate(() => {
    const viewer = PDFViewerApplication.pdfViewer;
    viewer.currentScale = 1.5;
    viewer.container.scrollTop = 810;
  });
  await settle();
  await toggle();
  await page.waitForFunction(() => window.release?.length === 2);
  await settle();
  const before = await state();
  assert.ok(before.id >= 5);
  await page.click("#pdfsel-page-title");
  await page.waitForSelector("#pdfsel-page-menu:popover-open");
  await page.evaluate(() => window.release[0]());
  await page.waitForFunction(() => document.querySelector("#pdfsel-page-menu small")?.textContent === "8/12");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.page), "1");
  await page.keyboard.press("Escape");
  await page.evaluate(() => window.release[1]());
  await page.waitForSelector('#pdfsel-page-list[aria-busy="false"]');
  await settle();
  assert.deepEqual(await state(), { id: before.id, left: true, right: true, calls: 2 });
  assert.equal(await page.$$eval(".pdfsel-paragraph .katex", items => items.length), 12);
  const ninth = '.pdfsel-paragraph[data-seq="09"]';
  await page.$eval(ninth, el => el.scrollIntoView({ block: "center" }));
  await settle();
  await page.click(ninth);
  await settle();
  const expected = { id: 9, calls: 2, left: true, right: true };
  assert.deepEqual(await state(), expected);
  await page.click("#pdfsel-page-close");
  await settle();
  await page.setViewport({ width: 792, height: 500 });
  await settle();
  await toggle();
  await settle();
  assert.deepEqual(await state(), expected);
  await page.$eval("#pdfsel-page-list", list => { list.scrollTop = 0; });
  await settle();
  await page.setViewport({ width: 621, height: 760 });
  await settle();
  assert.equal(await page.$eval("#pdfsel-page-list", list => list.scrollTop), 0);
  assert.ok(await page.$("#mainContainer.pdfsel-stacked"));
  assert.equal((await state()).calls, 2);
  await page.setViewport({ width: 1200, height: 720 });
  await settle();
  const go = async number => {
    await page.evaluate(n => {
      const viewer = PDFViewerApplication.pdfViewer;
      viewer.currentScaleValue = "auto";
      viewer.currentPageNumber = n;
    }, number);
    await settle();
  };
  // Revisit the completed page while the second page is still streaming.
  const pending = "#pdfsel-page-pending:not([hidden])";
  const revisit = '.page[data-page-number="1"] .pdfsel-page-badge';
  await go(2);
  await toggle();
  await page.waitForFunction(() => window.release.length === 3);
  const menu = "#pdfsel-page-menu:popover-open";
  const jump = async (n, trigger = "#pdfsel-page-title") => {
    await page.click(trigger);
    await page.waitForSelector(menu);
    await page.click(menu + ' [data-page="' + n + '"]');
    await settle();
  };
  const back = async () => { await page.click("#pdfsel-page-back"); await settle(); };
  await jump(1);
  assert.equal((await state()).id, 9);
  assert.equal(await page.evaluate(() => window.aborts), 0);
  await back();
  assert.equal(await page.evaluate(() => PDFViewerApplication.page), 2);
  await go(1);
  await page.click(revisit);
  await page.waitForSelector(pending);
  assert.match(await page.$eval(pending, el => el.textContent), /第 2 页/);
  await page.click(pending);
  await settle();
  assert.equal(await page.$eval("#pdfsel-page-title", el => el.textContent), "第 2 页译文");
  await go(1);
  await page.click(revisit);
  await page.waitForSelector(pending);
  const contents = () => page.$eval("#pdfsel-page-list", el => el.textContent);
  const cached = await contents();
  await page.evaluate(() => window.release[2]());
  await page.waitForSelector('.page[data-page-number="2"] .pdfsel-page-badge');
  assert.equal(await contents(), cached);
  assert.equal(await page.$(pending), null);
  assert.equal(await page.evaluate(() => window.aborts), 0);
  await go(2);
  await toggle();
  await settle();
  await page.click(".pdfsel-preview");
  await settle();
  const selected = await state();
  assert.deepEqual(selected, { id: 2, calls: 3, left: true, right: true });
  await jump(1);
  await page.$eval(ninth, el => el.scrollIntoView({ block: "center" }));
  await page.click(ninth);
  await settle();
  const offsets = () => page.evaluate(() => {
    const list = document.querySelector("#pdfsel-page-list");
    const row = list.querySelector("[aria-current]");
    return [document.querySelector("#viewerContainer").scrollTop, list.scrollTop,
      row && (row.getBoundingClientRect().top - list.getBoundingClientRect().top) / list.clientHeight];
  });
  const saved = await offsets();
  await jump(2);
  assert.deepEqual(await state(), selected);
  await back();
  assert.deepEqual(await state(), { ...expected, calls: 3 });
  // The one-step return button disappears, changing the height of the list.
  const restored = await offsets();
  assert.ok(Math.abs(restored[0] - saved[0]) <= 1);
  assert.ok(Math.abs(restored[2] - saved[2]) < .005);
  await page.$eval("#pdfsel-page-list", el => { el.scrollTop = 0; });
  await page.waitForSelector("#pdfsel-page-sync:not([hidden])");
  await jump(2);
  await jump(1);
  assert.equal((await offsets())[1], 0);
  await page.click("#pdfsel-page-sync");
  await settle();
  assert.deepEqual(await state(), { ...expected, calls: 3 });
  await page.click("#pdfsel-page-close");
  await settle();
  await go(3);
  const third = await offsets();
  // A return to the closed pane must not overwrite a newer reading position.
  await jump(1, "#pdfsel-page-history");
  const first = '.pdfsel-paragraph[data-seq="01"]';
  await page.$eval(first, el => el.scrollIntoView({ block: "center" }));
  await page.click(first);
  await settle();
  assert.equal((await state()).id, 1);
  await back();
  await jump(1, "#pdfsel-page-history");
  assert.deepEqual(await state(), { id: 1, left: true, right: true, calls: 3 });
  await page.$eval(ninth, el => el.scrollIntoView({ block: "center" }));
  await page.click(ninth);
  await settle();
  await back();
  await jump(1, "#pdfsel-page-history");
  assert.deepEqual(await state(), { ...expected, calls: 3 });
  await back();
  await jump(2, "#pdfsel-page-history");
  assert.deepEqual(await state(), selected);
  await back();
  assert.equal(await page.evaluate(() => PDFViewerApplication.page), 3);
  assert.ok(await page.$("#pdfsel-page[hidden]"));
  assert.ok(Math.abs((await offsets())[0] - third[0]) <= 1);
  await jump(2, "#pdfsel-page-history");
  await page.click("#pdfsel-page-title");
  await page.waitForSelector(menu);
  await page.keyboard.press("Home");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.page), "1");
  await page.keyboard.press("ArrowUp");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.page), "2");
  await page.click("#pdfsel-page-title");
  assert.equal(await page.$(menu), null);
  await page.click("#pdfsel-page-title");
  await page.keyboard.press("Escape");
  assert.equal(await page.$(menu), null);
  assert.equal(await page.evaluate(() => document.activeElement.id), "pdfsel-page-title");
  assert.deepEqual(await state(), selected);
  const zoom = await page.waitForSelector(".pdfsel-page-original button:enabled");
  assert.deepEqual(await page.$$eval(".pdfsel-paragraph", rows =>
    rows.map(el => el.getAttribute("data-index"))), ["01", null, "02"]);
  await zoom.hover();
  await page.mouse.down();
  await page.waitForSelector(".pdfsel-equation-peek");
  await page.mouse.up();
  await settle();
  assert.equal(await page.$(".pdfsel-equation-peek, .pdfsel-preview.enlarged"), null);
  await zoom.click();
  await page.waitForSelector(".pdfsel-preview.enlarged");
  await page.keyboard.press("Escape");
  assert.equal(await page.$(".pdfsel-preview.enlarged"), null);
  assert.ok(await page.$("#pdfsel-page:not([hidden])"));
  await zoom.focus();
  await page.keyboard.down("Space");
  await page.waitForSelector(".pdfsel-equation-peek");
  await page.keyboard.up("Space");
  assert.equal(await page.$(".pdfsel-equation-peek, .pdfsel-preview.enlarged"), null);
  await page.setViewport({ width: 630, height: 450 });
  await settle();
  await zoom.click();
  await page.waitForSelector(".pdfsel-detail[open] canvas");
  await page.keyboard.press("Escape");
  await page.waitForSelector(".pdfsel-detail", { hidden: true });
  assert.ok(await page.$("#pdfsel-page:not([hidden])"));
  assert.equal(await page.evaluate(() => window.requests), 3);
  // Place a real pinned card over a different row via the drag handle.
  await page.setViewport({ width: 1350, height: 790 });
  await settle();
  await go(2);
  await page.click('.pdfsel-paragraph[data-seq="01"]');
  await settle();
  await page.evaluate(() => {
    const el = document.querySelector('.page[data-page-number="2"] .textLayer span[dir]');
    const range = document.createRange();
    range.selectNodeContents(el);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  await page.waitForSelector("#pdfsel-trigger:not([hidden])");
  await page.click("#pdfsel-trigger");
  await page.waitForSelector('.pdfsel-result[aria-busy="false"]');
  await page.click('.pdfsel-panel [data-action="pin"]');
  await settle();
  const header = await page.$(".pdfsel-panel header");
  const start = await header.boundingBox();
  const mark = await (await page.$(".pdfsel-page-mark path")).boundingBox();
  await page.mouse.move(start.x + 20, start.y + 15);
  await page.mouse.down();
  await page.mouse.move(mark.x + 25, mark.y + 1, { steps: 5 });
  await page.mouse.up();
  const note = ".pdfsel-pin-note:not([hidden])";
  await page.waitForSelector(note);
  await page.click(note);
  await settle();
  assert.equal(await page.$(note), null);
  assert.equal(await page.$eval(".pdfsel-panel", el => el.style.visibility), "visible");
  await page.click('.pdfsel-paragraph[data-seq="01"]');
  await page.waitForSelector(note);
  await page.click("#pdfsel-page-close");
  await settle();
  assert.equal(await page.$(note), null);
  assert.equal(await page.evaluate(() => window.requests), 4);
  // Force two pinned cards into the same place, then clip the header by
  // just a few pixels. The switch must remain usable and the back card hidden.
  const dragTo = async panel => {
    const rect = await (await panel.$("header")).boundingBox();
    await page.mouse.move(rect.x + 92, rect.y + 16);
    await page.mouse.down();
    await page.mouse.move(470, 200, { steps: 10 });
    await page.mouse.up();
    await settle();
  };
  await dragTo(await page.$(".pdfsel-panel"));
  await page.evaluate(() => {
    const spans = document.querySelectorAll('.page[data-page-number="2"] .textLayer span[dir]');
    const r = document.createRange();
    r.selectNodeContents(spans[spans.length - 1]);
    getSelection().removeAllRanges();
    getSelection().addRange(r);
  });
  await page.waitForSelector("#pdfsel-trigger:not([hidden])");
  await page.click("#pdfsel-trigger");
  const second = ".pdfsel-panel:not(.is-pinned)";
  await page.waitForSelector(second + ' .pdfsel-result[aria-busy="false"]');
  const other = await page.$(second);
  await page.click(second + ' [data-action="pin"]');
  await settle();
  await dragTo(other);
  const topCard = () => page.evaluate(() => {
    const visible = [...document.querySelectorAll(".pdfsel-panel")].filter(e => e.style.visibility === "visible");
    if (visible.length !== 1) return "";
    const button = visible[0].querySelector(".pdfsel-switch:not([hidden])");
    return button?.textContent || "";
  });
  const front = await topCard();
  assert.match(front, /^[12]\/2$/);
  await page.evaluate(() => {
    const view = PDFViewerApplication.pdfViewer.container;
    const top = Math.max(view.getBoundingClientRect().top, document.querySelector("#toolbarContainer").getBoundingClientRect().bottom);
    view.scrollTop += document.querySelector(".pdfsel-panel").getBoundingClientRect().top - top;
  });
  await settle();
  assert.equal(await topCard(), front);
  const button = await page.evaluate(() => {
    const rect = [...document.querySelectorAll(".pdfsel-switch")].find(e =>
      getComputedStyle(e).visibility === "visible").getBoundingClientRect();
    return [rect.x + rect.width / 2, rect.y + rect.height / 2];
  });
  await page.mouse.click(...button);
  await settle();
  assert.notEqual(await topCard(), front);
  assert.match(await topCard(), /^[12]\/2$/);

  // An empty page cannot be translated and should not create a history entry.
  const calls = await page.evaluate(() => window.requests);
  await go(4);
  await toggle();
  await page.waitForSelector("#pdfsel-page-note:not([hidden])");
  await page.click("#pdfsel-page-close");
  await page.click("#pdfsel-page-history");
  await page.waitForSelector(menu);
  assert.deepEqual(await page.$$eval(menu + " [data-page]", buttons => buttons.map(b => b.dataset.page)), ["1", "2"]);
  assert.equal(await page.evaluate(() => window.requests), calls);
  assert.deepEqual(errors, []);
  console.log("Streaming, cache switching, scrolling, responsive layout, numbering, previews and pinned cards passed.");
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 2 });
}
