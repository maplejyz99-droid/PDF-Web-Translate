// Real Chromium layout and PDF.js text geometry with a deterministic offline stream.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { singlePagePdf } from "./pdf-fixture.mjs";

const puppeteer = createRequire(import.meta.url)("puppeteer-core");
const root = resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temp = await mkdtemp(join(tmpdir(), "pdfsel-page-"));
let browser;
try {
  const file = join(temp, "reading.pdf");
  const text = Array.from({ length: 12 }, (_, i) => "BT /F 11 Tf 64 " + (725 - i * 56) +
    " Td (Paragraph number " + (i + 1) + " about training models.) Tj ET\n").join("");
  await writeFile(file, singlePagePdf(text));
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
    window.fetch = (url, options) => {
      if (url !== "https://api.deepseek.com/chat/completions") return native(url, options);
      window.requests++;
      const blocks = JSON.parse(JSON.parse(options.body).messages[1].content);
      const body = blocks.map(({ id }) => "@@" + id + "@@" +
        "测试第" + id + "段。" + "原文和译文应当保持对应。".repeat(9) +
        String.raw`\\(1/\sqrt{d_k}\\)`).join("\n");
      const encoder = new TextEncoder();
      return Promise.resolve(new Response(new ReadableStream({
        async start(controller) {
          await new Promise(resolve => { (window.release ??= []).push(resolve); });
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
  await page.evaluate(() => window.release.forEach(fn => fn()));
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
  assert.deepEqual(errors, []);
  console.log("Streaming, math, cached reopening, manual scroll and responsive layout passed.");
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 2 });
}
