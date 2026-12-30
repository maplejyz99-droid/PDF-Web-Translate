// No network, saved browser profile or API key is used here.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pagesPdf } from "./pdf-fixture.mjs";

const puppeteer = createRequire(import.meta.url)("puppeteer-core");
const root = resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
const temp = await mkdtemp(join(tmpdir(), "pdfsel-annotations-"));
let browser;
try {
  const file = join(temp, "marks.pdf");
  await writeFile(file, pagesPdf(Array.from({ length: 5 }, (_, i) =>
    "BT /F 13 Tf 60 706 Td (Local annotation test on page " + (i + 1) + ".) Tj ET\n")));
  browser = await puppeteer.launch({
    executablePath: chrome, enableExtensions: true, headless: true, pipe: true,
    userDataDir: join(temp, "profile"),
  });
  const id = await browser.installExtension(root);
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  page.setDefaultTimeout(6000);
  await page.setViewport({ width: 1200, height: 710 });
  await page.setRequestInterception(true);
  page.on("request", r => /^https?:/.test(r.url()) ? r.abort() : r.continue());
  const settle = () => page.evaluate(async () => {
    for (let i = 0; i < 8; i++) await new Promise(requestAnimationFrame);
  });
  const go = async n => {
    await page.evaluate(n => { PDFViewerApplication.page = n; }, n);
    await page.waitForSelector('.page[data-page-number="' + n + '"] .textLayer .endOfContent');
    await settle();
  };
  const saved = n => page.waitForFunction(count => {
    const s = PDFViewerApplication.pdfDocument?.annotationStorage;
    return s?.size === count && s.hasUnsavedLocalChanges?.() === false;
  }, {}, n);
  const open = async n => {
    await page.goto("chrome-extension://" + id + "/vendor/pdfjs/web/viewer.html");
    await page.evaluate(() => {
      const native = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function (name, ...args) {
        const request = native.call(this, name, ...args);
        if (name === "pdfsel-annotations") {
          request.addEventListener("success", () => { window.annotationConnection ??= request.result; });
        }
        return request;
      };
    });
    await (await page.waitForSelector("#fileInput")).uploadFile(file);
    await page.waitForSelector(".textLayer .endOfContent");
    await go(1);
    await saved(n);
  };
  const count = () => page.evaluate(async () => new Promise((resolve, reject) => {
    const req = indexedDB.open("pdfsel-annotations");
    req.onsuccess = () => {
      const db = req.result;
      const q = db.transaction("marks").objectStore("marks").count();
      q.onsuccess = () => { resolve(q.result); db.close(); };
      q.onerror = () => { db.close(); reject(q.error); };
    };
    req.onerror = () => reject(req.error);
  }));
  await open(0);
  await go(5);
  await page.click("#editorFreeTextButton");
  await page.mouse.move(80, 310);
  await page.waitForSelector('.page[data-page-number="5"] .freetextEditing');
  const box = await (await page.$('.page[data-page-number="5"] .textLayer span[dir]')).boundingBox();
  for (const [i, label] of ["First", "Second"].entries()) {
    await page.mouse.click(box.x + 75, box.y + 92 + i * 95);
    await page.waitForSelector(".freeTextEditor .internal:focus");
    await page.keyboard.type(label);
    await page.waitForFunction(value => document.activeElement.innerText.trim() === value, {}, label);
    if (i === 0) {
      await page.mouse.click(50, 310);
    } else {
      // Reproduce a blur in the very same task as a DOM order update.
      await page.evaluate(() => {
        const manager = PDFViewerApplication.pdfViewer._layerProperties.annotationEditorUIManager;
        const editor = manager.getActive();
        manager.getLayer(4).moveEditorInDOM(editor);
        document.querySelector("#viewerContainer").focus();
      });
    }
    await page.waitForSelector(".freeTextEditor .internal:focus", { hidden: true });
    await settle();
    await saved(i + 1);
  }
  assert.equal(await count(), 2);
  await go(1);

  // Make a pending or failing second editor deterministic. Trigger a save
  // while the first editor is live and the other is still a placeholder.
  for (const mode of ["pause", "null", "reject"]) {
    await open(2);
    await page.evaluate(mode => {
      const manager = PDFViewerApplication.pdfViewer._layerProperties.annotationEditorUIManager;
      const proto = Object.getPrototypeOf(manager.getLayer(0));
      const original = proto.deserialize;
      window.failures = 0;
      manager._eventBus.on("pdfselannotationrestorefailed", () => window.failures++);
      proto.deserialize = async function (data) {
        if (data.localAnnotationId && data.value === "Second") {
          window.blocked = true;
          if (mode === "pause") return new Promise(() => {});
          if (mode === "null") return null;
          throw new Error("Test failure");
        }
        return original.call(this, data);
      };
    }, mode);
    await go(5);
    await page.waitForFunction(() => window.blocked && !!document.querySelector(".freeTextEditor .internal"));
    await page.evaluate(() => {
      const manager = PDFViewerApplication.pdfViewer._layerProperties.annotationEditorUIManager;
      manager._eventBus.dispatch("pdfselannotationschanged", { source: manager });
    });
    await settle();
    assert.equal(await count(), 2, mode);
    assert.equal(await page.evaluate(() => window.failures), mode === "pause" ? 0 : 1);
    await saved(2);
    await go(1);
  }
  await open(2);
  await go(5);
  const notes = ".freeTextEditor .internal";
  await page.waitForFunction(s => document.querySelectorAll(s).length === 2, {}, notes);
  assert.deepEqual(await page.$$eval(notes, els => els.map(e => e.innerText.trim()).sort()), ["First", "Second"]);
  assert.equal((await page.title()).startsWith("* "), false);
  // Reuse the same module after a lost connection and a one-shot open
  // failure. Rejected opens must not poison the next document in this tab.
  await page.evaluate(async () => {
    const app = PDFViewerApplication;
    const bytes = await app.pdfDocument.getData();
    window.reopen = () => app.open({ data: bytes.slice() });
    const native = IDBFactory.prototype.open;
    window.attempts = 0;
    IDBFactory.prototype.open = function (name, ...args) {
      if (name === "pdfsel-annotations" && ++window.attempts === 1) {
        throw new DOMException("Transient error", "InvalidStateError");
      }
      return native.call(this, name, ...args);
    };
    window.annotationConnection.dispatchEvent(new Event("versionchange"));
    await window.reopen();
  });
  await page.waitForFunction(() => document.querySelector("#pdfsel-notice").textContent.includes("无法读取"));
  await page.evaluate(() => window.reopen());
  await saved(2);
  assert.equal(await page.evaluate(() => window.attempts), 2);
  await go(5);
  await page.waitForFunction(s => document.querySelectorAll(s).length === 2, {}, notes);
  assert.equal(await count(), 2);
  assert.deepEqual(errors, []);
  console.log("Deferred, interrupted, rejected and retried local annotation restores passed.");
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 2 });
}
