// Optional integration check. Node's simulated DOM cannot reproduce native
// Chromium drag selection, and synthetic Selection.addRange would bypass it.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const puppeteer = createRequire(import.meta.url)("puppeteer-core");
const root = resolve(import.meta.dirname, "..");
const chrome = process.env.CHROME_PATH || "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

// Deliberately paint the right column first. A hitbox based on just the
// following text node would cover its opening word with the end of the left.
function fixture() {
  const text = [
    [64, 675, "Select the complete paragraph"],
    [64, 659, "including its final punctuation."],
    [310, 592, "Right column first."],
    [100, 592, "A column of text that ends near the gap."],
  ].map(([x, y, s]) => "BT /F 11 Tf " + x + " " + y + " Td (" + s + ") Tj ET\n").join("");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F 5 0 R >> >> >>",
    "<< /Length " + text.length + " >>\nstream\n" + text + "endstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Times-Roman >>",
  ];
  let pdf = "%PDF-1.4\n", table = "0000000000 65535 f \n";
  for (const [i, body] of objects.entries()) {
    table += String(pdf.length).padStart(10, "0") + " 00000 n \n";
    pdf += (i + 1) + " 0 obj\n" + body + "\nendobj\n";
  }
  return pdf + "xref\n0 6\n" + table + "trailer\n<< /Root 1 0 R /Size 6 >>\nstartxref\n" + pdf.length + "\n%%EOF\n";
}

const temp = await mkdtemp(join(tmpdir(), "pdfsel-native-"));
let browser;
try {
  const pdf = join(temp, "selection.pdf");
  await writeFile(pdf, fixture());
  browser = await puppeteer.launch({
    executablePath: chrome, enableExtensions: true, headless: true, pipe: true,
    userDataDir: join(temp, "profile"),
  });
  const id = await browser.installExtension(root);
  const page = await browser.newPage();
  await page.setViewport({ width: 1410, height: 920 });
  await page.setRequestInterception(true);
  page.on("request", r => /^https?:/.test(r.url()) ? r.abort() : r.continue());
  await page.goto("chrome-extension://" + id + "/vendor/pdfjs/web/viewer.html");
  await (await page.waitForSelector("#fileInput")).uploadFile(pdf);
  await page.waitForSelector(".textLayer .endOfContent");
  const selected = () => page.evaluate(() => getSelection().toString().replace(/\s+/g, " ").trim());
  for (const scale of [1, 1.25, 1.5]) {
    await page.evaluate(s => { PDFViewerApplication.pdfViewer.currentScale = s; }, scale);
    await page.waitForFunction(() => document.querySelectorAll(".textLayer span[dir]").length === 4);
    const [first, last, right, left] = await page.evaluate(async () => {
      await document.fonts.ready;
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      return Array.from(document.querySelectorAll(".textLayer span[dir]"), el => {
        const rect = el.getBoundingClientRect();
        return { x: rect.left + 1, end: rect.right, y: rect.top + rect.height / 2 };
      });
    });
    for (const dx of [2, 8, 24, 200]) {
      for (const reverse of dx > 24 ? [false] : [false, true]) {
        const end = { x: last.end + dx, y: last.y };
        const [from, to] = reverse ? [end, first] : [first, end];
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 3 });
        const expected = "Select the complete paragraph including its final punctuation.";
        assert.equal(await selected(), expected, JSON.stringify({ scale, dx, reverse }));
        await page.mouse.up();
        assert.equal(await selected(), expected);
        assert.ok(await page.$("#pdfsel-trigger:not([hidden])"));
      }
    }
    await page.mouse.move(left.x, left.y);
    await page.mouse.down();
    await page.mouse.move(right.x + 7, right.y, { steps: 3 });
    assert.equal(await page.evaluate(({ x, y }) =>
      document.elementFromPoint(x + 7, y).textContent, right), "Right column first.");
    await page.mouse.up();
    await page.mouse.click(right.x + 7, right.y, { count: 2 });
    assert.equal(await selected(), "Right");
  }
  console.log("Native selection, translation trigger and adjacent column passed at 3 zoom levels.");
} finally {
  await browser?.close();
  await rm(temp, { recursive: true, force: true, maxRetries: 2 });
}
