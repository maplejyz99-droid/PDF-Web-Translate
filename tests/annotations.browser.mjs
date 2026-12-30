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
  // Watch every paint during a real pointer sweep. Waiting only for the final
  // open panel misses two or three overlapping popups during the transition.
  const menu = name => "#editor" + name + "ParamsToolbar";
  const button = name => "#editor" + name + "Button";
  const preview = async name => {
    await page.hover(button(name));
    await page.waitForSelector(menu(name), { visible: true });
  };
  const displayed = () => page.evaluate(() =>
    [...document.querySelectorAll("#editorModeButtons .editorParamsToolbar")]
      .filter(el => el.checkVisibility()).map(el => el.id));
  const activate = async name => {
    await page.click(button(name));
    await page.waitForSelector(button(name) + '[aria-pressed="true"]');
  };
  await page.evaluate(() => {
    window.overlap = [];
    function sample() {
      const panels = document.querySelectorAll("#editorModeButtons .editorParamsToolbar:not(.hidden)");
      if (panels.length > 1) window.overlap.push([...panels].map(p => p.id));
      window.sampleMenus = requestAnimationFrame(sample);
    }
    sample();
  });
  await activate("Highlight");
  for (const name of ["FreeText", "Ink", "FreeText", "Highlight", "Ink"]) {
    await page.hover(button(name));
  }
  await page.waitForSelector(menu("Ink"), { visible: true });
  await settle();
  assert.deepEqual(await displayed(), ["editorInkParamsToolbar"]);
  assert.equal(await page.$eval(button("Highlight"), el => el.ariaPressed), "true");
  assert.equal(await page.$eval(button("Ink"), el => el.ariaPressed), "false");
  assert.deepEqual(await page.evaluate(() => {
    cancelAnimationFrame(window.sampleMenus);
    return window.overlap;
  }), []);

  // The gap below the icon is part of the menu, even for a slow pointer.
  const panel = await (await page.$(menu("Ink"))).boundingBox();
  await page.mouse.move(panel.x + 40, panel.y - 3);
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  assert.deepEqual(await displayed(), ["editorInkParamsToolbar"]);
  const thickness = await (await page.$("#editorInkThickness")).boundingBox();
  await page.mouse.click(thickness.x + thickness.width / 2, thickness.y + thickness.height / 2);
  assert.equal(await page.$eval("#editorInkThickness", el =>
    el.valueAsNumber > 1 && el.value === el.nextElementSibling.textContent), true);
  await page.hover("#printButton");
  assert.deepEqual(await displayed(), []);
  await preview("FreeText");
  await page.hover("#downloadButton");
  assert.deepEqual(await displayed(), []);
  await page.click("#secondaryToolbarToggleButton");
  await page.hover(button("Highlight"));
  await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 200)));
  assert.deepEqual(await displayed(), []);
  await activate("Ink");
  assert.deepEqual(await displayed(), ["editorInkParamsToolbar"]);
  await page.click(button("Ink"));
  await page.waitForSelector(button("Ink") + '[aria-pressed="false"]');
  assert.deepEqual(await displayed(), []);
  await page.hover(button("Stamp"));
  assert.deepEqual(await displayed(), []);
  await activate("Stamp");
  assert.deepEqual(await displayed(), ["editorStampParamsToolbar"]);
  await page.click(button("Stamp"));
  await page.waitForSelector(button("Stamp") + '[aria-pressed="false"]');
  await page.mouse.move(80, 310);
  await page.keyboard.down("Shift");
  await page.keyboard.press("Tab");
  await page.keyboard.up("Shift");
  await page.waitForSelector("#editorInkButton:focus-visible");
  await page.keyboard.press("Tab");
  await page.waitForSelector("#editorInkColor:focus");
  await page.keyboard.press("Escape");
  assert.deepEqual(await displayed(), []);
  assert.equal(await page.evaluate(() => document.activeElement.id), "editorInkButton");
  // Switch from keyboard to mouse without leaving the focused tool first.
  await page.keyboard.down("Shift");
  await page.keyboard.press("Tab");
  await page.keyboard.up("Shift");
  await page.waitForSelector("#editorFreeTextButton:focus-visible");
  await page.click("#editorFreeTextFontSize");
  await page.mouse.move(80, 310);
  await page.waitForSelector(menu("FreeText"), { hidden: true });
  // Drive Chromium's real native popup. Assigning input.value bypasses the
  // pointerleave that used to destroy it as soon as the pointer moved.
  for (const name of ["FreeText", "Ink"]) {
    await activate(name);
    const color = "#editor" + name + "Color";
    const value = () => page.$eval(color, el => el.value);
    for (const key of ["Enter", "Escape"]) {
      const initial = await value();
      await preview(name);
      await page.click(color);
      await page.waitForSelector(color + ":open");
      await page.mouse.move(760, 280);
      await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 300)));
      assert.ok(await page.$eval(color, el => el.matches(":open") && el.checkVisibility()));
      // With a pending change Chromium uses the first Escape to reset
      // the color. Test direct cancellation without a pending change.
      if (key === "Enter") await page.keyboard.press("ArrowUp");
      await page.keyboard.press(key);
      await page.waitForSelector(menu(name), { hidden: true });
      assert.equal(await page.$eval(button(name), el => el.ariaPressed), "true");
      if (key === "Enter") assert.notEqual(await value(), initial);
      else assert.equal(await value(), initial);
    }
    await page.click(button(name));
    await page.waitForSelector(button(name) + '[aria-pressed="false"]');
  }
  console.log("Exclusive annotation previews, native color pickers, sliders and keyboard navigation passed.");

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
