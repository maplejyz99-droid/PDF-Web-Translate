// No accounts, credentials or live servers. Change only the test copy's site
// and grant localhost in the temporary profile so the real DNR engine runs.
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { mkdtemp, cp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pagesPdf } from "./pdf-fixture.mjs";

const puppeteer = createRequire(import.meta.url)("puppeteer-core");
const root = resolve(import.meta.dirname, "..");
const temp = await mkdtemp(join(tmpdir(), "pdfsel-review-"));
const fixture = pagesPdf([1, 2].map(n =>
  "BT /F 15 Tf 40 725 Td (Example section " + n + " for selection and local annotations.) Tj ET\n"));
const slow = Promise.withResolvers();
let slowRequests = 0;
const site = createServer((req, res) => {
  const url = new URL(req.url, "http://localhost");
  const id = url.searchParams.get("id");
  if (url.pathname === "/forum") {
    res.writeHead(200, { "Content-Type": "text/html" });
    res.end('<a href="/pdf?id=sandbox#page=2">PDF</a><a href="/pdf?id=verify">Verify</a>');
  } else if (url.pathname === "/pdf") {
    const headers = { "Content-Type": "application/pdf", "Cache-Control": "no-store" };
    if (id !== "normal") headers["Content-Security-Policy"] = ["sandbox", "default-src 'self'"];
    if (id === "verify") headers["Content-Type"] = "text/html";
    res.writeHead(200, headers);
    if (id === "slow" || id === "switch") {
      res.flushHeaders();
      if (id === "slow") {
        slowRequests++;
        slow.promise.then(() => res.end(fixture));
      }
      return;
    }
    if (id === "verify") res.end("<h1>Sign in</h1>");
    else if (id === "corrupt") res.end("%PDF-1.7\nbroken\n");
    else res.end(fixture);
  } else res.writeHead(404).end();
});
let browser;
try {
  await new Promise(resolve => site.listen(0, "127.0.0.1", resolve));
  const host = "127.0.0.1", base = "http://" + host + ":" + site.address().port;
  const folder = join(temp, "extension");
  for (const name of await readdir(root)) {
    if (name === "vendor" || /^[a-z-]+\.(?:js|html|css|png)$/.test(name)) {
      await cp(join(root, name), join(folder, name), { recursive: true });
    }
  }
  const manifest = JSON.parse(await readFile(join(root, "manifest.json")));
  const source = await readFile(join(root, "pdf-source.js"), "utf8");
  manifest.host_permissions = ["http://" + host + "/*"];
  delete manifest.optional_host_permissions;
  manifest.web_accessible_resources[0].matches = manifest.host_permissions;
  await writeFile(join(folder, "manifest.json"), JSON.stringify(manifest));
  await writeFile(join(folder, "pdf-source.js"), source.replaceAll("https://openreview.net", base)
    .replace("https://openreview[.]net", base.replaceAll(".", "[.]"))
    .replace('"openreview.net"', JSON.stringify(host))
    .replace('REVIEW_ORIGIN + "/*"', JSON.stringify(manifest.host_permissions[0])));
  browser = await puppeteer.launch({
    executablePath: process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    headless: true, pipe: true, enableExtensions: true, userDataDir: join(temp, "profile"),
  });
  const id = await browser.installExtension(folder);
  const extension = "chrome-extension://" + id + "/";
  const page = await browser.newPage();
  await page.setViewport({ width: 1390, height: 832 });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", e => errors.push(e.message));
  await page.goto(extension + "settings.html");
  await page.waitForSelector("#openreview:checked:enabled");
  await page.waitForFunction(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length === 1);
  const reader = id => extension + "vendor/pdfjs/web/viewer.html?source=" + encodeURIComponent(base + "/pdf?id=" + id);
  const localFile = join(temp, "local.pdf");
  await writeFile(localFile, fixture);
  const ready = '.page[data-page-number="1"] .textLayer .endOfContent';
  const hidden = async selector => assert.equal(await page.$eval(selector, el => el.getClientRects().length), 0);
  const waitForPdfWorker = async id => {
    const started = once(page, "workercreated", { signal: AbortSignal.timeout(6000) });
    await page.goto(reader(id), { waitUntil: "domcontentloaded" });
    assert.ok((await started)[0].url().includes("pdf.worker.mjs"));
  };
  await waitForPdfWorker("slow");
  await page.waitForSelector("#pdfsel-loading", { visible: true });
  await page.waitForFunction(() => {
    const style = getComputedStyle(document.querySelector("#pdfsel-loading"), "::before");
    return style.animationName.includes("pdfsel-spin") && Number(style.opacity) > .95;
  });
  await hidden("#pdfsel-empty");
  await hidden("#pdfsel-open-file");
  await page.emulateMediaFeatures([{ name: "prefers-reduced-motion", value: "reduce" }]);
  assert.equal(await page.$eval("#pdfsel-loading", el => getComputedStyle(el, "::before").animationName), "none");
  await page.emulateMediaFeatures([]);
  slow.resolve();
  await page.waitForSelector(ready);
  assert.equal(slowRequests, 1);
  await hidden("#pdfsel-loading");
  await hidden("#pdfsel-empty");
  const workerClosed = once(page, "workerdestroyed", { signal: AbortSignal.timeout(6000) });
  await page.evaluate(() => PDFViewerApplication.close());
  await workerClosed;
  assert.ok(!page.workers().some(w => w.url().includes("pdf.worker.mjs")));
  // HTTP and PDF parse failures offer recovery. Changing files during a
  // fetch must also work, without a stale failure covering the new document.
  for (const id of ["verify", "corrupt", "switch"]) {
    if (id !== "switch") {
      await page.goto(reader(id), { waitUntil: "domcontentloaded" });
      await page.waitForSelector("#pdfsel-open-file", { visible: true });
      await page.waitForSelector("#pdfsel-review-forum", { visible: true });
      await hidden("#pdfsel-loading");
      const [chooser] = await Promise.all([page.waitForFileChooser(), page.click("#pdfsel-open-file")]);
      await chooser.accept([localFile]);
    } else {
      await waitForPdfWorker(id);
      await hidden("#pdfsel-open-file");
      await (await page.waitForSelector("#fileInput")).uploadFile(localFile);
    }
    await page.waitForSelector(ready);
    await hidden("#pdfsel-loading");
    await hidden("#pdfsel-empty");
    await hidden("#pdfsel-copy-source");
  }
  const forum = base + "/forum?id=sandbox";
  await page.goto(forum);
  await page.click("a");
  const text = '.page[data-page-number="2"] .textLayer span[dir]';
  await page.waitForSelector(text);
  assert.equal(await page.evaluate(() => PDFViewerApplication.page), 2);
  assert.ok(page.url().startsWith(extension + "vendor/"));
  await page.waitForFunction(() => !!PDFViewerApplication.pdfDocument.annotationStorage.hasUnsavedLocalChanges);
  await page.click("#editorHighlightButton");
  await page.mouse.move(100, 350);
  await page.waitForSelector('.page[data-page-number="2"] .textLayer.highlighting');
  await page.evaluate(async () => {
    for (let i = 0; i < 6; i++) await new Promise(requestAnimationFrame);
  });
  const box = await (await page.$(text)).boundingBox();
  await page.mouse.move(box.x + 32, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 174, box.y + box.height / 2, { steps: 20 });
  await page.mouse.up();
  await page.waitForFunction(() => document.querySelector("#pdfsel-notice").textContent.includes("保存在本机"));
  // Exercise actual PDF.js commits, including an editor that is initially
  // outside the viewport when we reopen the unmodified bytes on page one.
  const waitSaved = count => page.waitForFunction(n => {
    const storage = PDFViewerApplication.pdfDocument.annotationStorage;
    return storage.size === n && storage.hasUnsavedLocalChanges?.() === false;
  }, {}, count);
  await waitSaved(1);
  await page.click("#editorFreeTextButton");
  await page.mouse.move(100, 350);
  await page.waitForSelector(".annotationEditorLayer.freetextEditing");
  await page.mouse.click(box.x + 76, box.y + 98);
  await page.waitForSelector(".freeTextEditor .internal:focus");
  await page.keyboard.type("Saved note");
  await page.mouse.click(50, 310);
  await waitSaved(2);
  await page.click("#editorInkButton");
  await page.mouse.move(100, 350);
  await page.waitForSelector(".annotationEditorLayer.inkEditing");
  await page.mouse.move(box.x + 84, box.y + 188);
  await page.mouse.down();
  await page.mouse.move(box.x + 136, box.y + 216, { steps: 8 });
  await page.mouse.move(box.x + 162, box.y + 172, { steps: 8 });
  await page.mouse.up();
  await page.click("#editorInkButton");
  await waitSaved(3);
  await page.goBack();
  assert.equal(page.url(), forum);
  await page.click('a[href*="verify"]');
  await page.waitForSelector("h1");
  assert.equal(await page.$eval("h1", el => el.textContent), "Sign in");
  await page.goto(base + "/pdf?id=normal");
  const frame = await page.waitForFrame(f => f.url().startsWith(extension + "vendor/"));
  await frame.waitForSelector(".textLayer .endOfContent");
  await frame.waitForFunction(() => window.PDFViewerApplication?.pdfDocument?.annotationStorage?.size === 3);
  await frame.evaluate(() => { PDFViewerApplication.page = 2; });
  await frame.waitForSelector(".highlightEditor");
  await frame.waitForSelector(".inkEditor");
  await frame.waitForSelector(".freeTextEditor .internal");
  assert.equal(await frame.$eval(".freeTextEditor .internal",
    node => node.innerText.trim().replaceAll("\u00a0", " ")), "Saved note");
  const options = await browser.newPage();
  options.setDefaultTimeout(5000);
  await options.goto(extension + "settings.html");
  await options.waitForSelector("#openreview:checked:enabled");
  await options.click("#handle-pdfs");
  await options.waitForFunction(async () => (await chrome.declarativeNetRequest.getDynamicRules()).length === 0);
  assert.deepEqual(errors, []);
  console.log("OpenReview loading, recovery, routing, anchors, back, verification, annotation restore and disabling passed.");
} finally {
  await browser?.close();
  site.closeAllConnections();
  site.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 2 });
}
