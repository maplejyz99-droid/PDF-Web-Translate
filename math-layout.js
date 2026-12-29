// The PDF text layer flattens scripts and often omits the fraction bar.
// Only use runs touched by the selection, in PDF order. These are hints,
// never replacements for the text used by search, copy and source marks.
function symbol(s, font) {
  if (font === "txexs") {
    // Type 1 txexs: parenleftbig, parenrightbig, summationtext/display.
    s = s.replace(/[\x00\x10\x12]/g, "(")
      .replace(/[\x01\x11\x13]/g, ")").replace(/[\xcd\xd5]/g, "∑");
  }
  s = s.replaceAll("ℓ", "\\ell").normalize("NFKC").trim();
  if (font === "txsys" || font?.startsWith("cmsy")) {
    s = s.replace(/[A-Z]/g, c => "\\mathcal{" + c + "}");
  }
  return s;
}

export function recordRun(runs, text, rect, font) {
  const s = symbol(text, font);
  if (!s || !rect.height) return;
  runs.push({ s, x: rect.left, end: rect.right, y: rect.top + rect.height / 2, h: rect.height });
}

function script(base, next) {
  if (next?.s === "′") return "";
  if (base.s === "∑" && next && next.h < base.h * .84 && next.y > base.y &&
      next.y - base.y < base.h * 1.35 && Math.abs(next.x - base.end) < base.h) return "_";
  if (!next || next.h > base.h * .84 || next.x < base.end - .3 * base.h ||
      next.x > base.end + .65 * base.h || Math.abs(next.y - base.y) > .65 * base.h) return "";
  const shift = (next.y - base.y) / base.h;
  return shift > .11 ? "_" : shift < -.11 ? "^" : "";
}

function scripted(runs, i) {
  const base = runs[i], next = runs[i + 1];
  const op = script(base, next);
  let end = i + 1;
  if (!op) return { value: base.s, end };
  let sub = "";
  while (end < runs.length) {
    const r = runs[end];
    if (end > i + 1 && (r.h > base.h * .84 || Math.abs(r.y - next.y) > .32 * base.h ||
        Math.abs(r.x - runs[end - 1].end) > .42 * base.h)) break;
    const part = scripted(runs, end);
    sub += part.value;
    end = part.end;
  }
  return { value: base.s + op + "{" + sub + "}", end };
}

function row(runs) {
  let text = "";
  for (let i = 0; i < runs.length;) {
    const part = scripted(runs, i);
    text += part.value;
    i = part.end;
  }
  return text;
}

// A stacked fraction starts with a raised run. The next line returns
// horizontally into its x-range and continues below the equation baseline.
function equation(runs, tag) {
  const { h, y } = tag;
  const parts = [];
  let from = 0;
  for (let i = 0; i < runs.length; i++) {
    if (runs[i].y > y - .44 * h || /^[()[\]{}]$/.test(runs[i].s)) continue;
    let j = i + 1;
    while (j < runs.length && runs[j].y < y - .30 * h) j++;
    if (j === runs.length || runs[j].x >= runs[j - 1].end ||
        (runs[j].y < y + .38 * h && !/^[√∑∏∫]/.test(runs[j].s))) continue;
    let k = j + 1;
    while (k < runs.length && runs[k].y > y + .37 * h) k++;
    if (k === j + 1 && runs[j].y < y + .38 * h) continue;
    parts.push(row(runs.slice(from, i)), "\\frac{" + row(runs.slice(i, j)) + "}{" + row(runs.slice(j, k)) + "}");
    from = k;
    i = k - 1;
  }
  parts.push(row(runs.slice(from)));
  return parts.join("");
}

export function mathLayout(runs) {
  const hints = new Set(), equations = [];
  let start = 0;
  function inline(end) {
    for (let i = start; i < end; i++) {
      const r = runs[i];
      if (script(r, runs[i + 1])) {
        const { value } = scripted(runs, i);
        const base = r.s.match(/(?:\\ell|[A-Za-z0-9]+|\\mathcal\{[A-Z]\}|[\u0370-\u03ff])$/)?.[0];
        if (base && base.length <= 16) hints.add(base + value.slice(r.s.length));
      }
    }
  }
  for (const [i, tag] of runs.entries()) {
    if (!/^\(\d{1,3}[a-z]?\)$/.test(tag.s) || i === start ||
        tag.x - runs[i - 1].end < tag.h) continue;
    let j = i;
    while (j > start && Math.abs(runs[j - 1].y - tag.y) < 1.21 * tag.h &&
           runs[j - 1].end < tag.x && runs[j - 1].s.length < 48) j--;
    const body = runs.slice(j, i);
    if (!body.some(r => /[=∈∑∏∫≤≥≈]/.test(r.s))) continue;
    inline(j);
    const value = equation(body, tag);
    hints.add(tag.s + " " + value);
    const pad = tag.h * .32;
    equations.push({
      label: tag.s, value,
      left: Math.min(...body.map(r => r.x)) - pad, right: Math.max(...body.map(r => r.end)) + pad,
      top: Math.min(...body.map(r => r.y - r.h / 2)) - pad,
      bottom: Math.max(...body.map(r => r.y + r.h / 2)) + pad,
    });
    start = i + 1;
  }
  inline(runs.length);
  return { hints: [...hints].join("\n"), equations };
}

// Retain only the selected equation pixels, not a reference to the page.
// PDF.js may evict the canvas while the user is reading the translation.
export function captureOriginals(selection, viewer) {
  const originals = [];
  for (const part of selection.pages) {
    if (!part.equations?.length) continue;
    const canvas = viewer.getPageView(part.number - 1)?.div.querySelector(".canvasWrapper canvas");
    if (!canvas?.width || !canvas.height || canvas.style.transform) continue;
    for (const { label, value, left, right, top, bottom } of part.equations) {
      if (originals.length === 6) break;
      const w = (right - left) * canvas.width, h = (bottom - top) * canvas.height;
      if (w < 1 || h < 1) continue;
      const scale = Math.min(1, 1800 / w, 500 / h);
      const copy = document.createElement("canvas");
      copy.width = Math.ceil(w * scale);
      copy.height = Math.ceil(h * scale);
      copy.setAttribute("aria-label", "PDF 原式 " + label);
      const ctx = copy.getContext("2d");
      if (!ctx) continue;
      try {
        ctx.drawImage(canvas, left * canvas.width, top * canvas.height, w, h, 0, 0, copy.width, copy.height);
      } catch {
        continue;
      }
      const sharpen = () => renderCrop(viewer.getPageView(part.number - 1)?.pdfPage, copy, { left, right, top, bottom });
      originals.push({ label, value, copy, sharpen });
    }
  }
  return originals;
}

// The page canvas may be a low-resolution preview. On demand, ask PDF.js
// for a sharper crop without allocating a high-resolution full page.
async function renderCrop(page, copy, { left, right, top, bottom }) {
  if (!page || copy.width >= 1000) return;
  const unit = page.getViewport({ scale: 1 });
  const scale = Math.min(4, 1200 / (unit.width * (right - left)), 440 / (unit.height * (bottom - top)));
  const viewport = page.getViewport({ scale });
  const sharp = document.createElement("canvas");
  sharp.width = Math.ceil(viewport.width * (right - left));
  sharp.height = Math.ceil(viewport.height * (bottom - top));
  if (sharp.width <= copy.width) return;
  await page.render({
    canvas: sharp, viewport, transform: [1, 0, 0, 1, -left * viewport.width, -top * viewport.height],
  }).promise;
  copy.width = sharp.width;
  copy.height = sharp.height;
  copy.getContext("2d").drawImage(sharp, 0, 0);
}
