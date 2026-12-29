// Read PDF.js's inline page coordinates once. No layout reads or extra
// DOM nodes, and no hit testing in pointermove. The text layer's own scale
// and rotation transform the transparent line ends along with the text.
const prepared = new WeakSet();

export function markLineEnds({ source }) {
  const layer = source.textLayer?.div;
  const dims = source.viewport?.rawDims;
  if (!layer || !dims || prepared.has(layer)) return;
  const spans = layer.querySelectorAll("span[dir]");
  if (!spans.length) return;
  prepared.add(layer);
  const rows = new Map();
  for (const span of spans) {
    const { style } = span;
    if (!span.textContent.trim() || style.getPropertyValue("--rotate")) continue;
    const x = parseFloat(style.left) * dims.pageWidth / 100;
    const size = parseFloat(style.getPropertyValue("--font-height"));
    const y = parseFloat(style.top) * dims.pageHeight / 100 + size / 2;
    if (!Number.isFinite(x + y) || !(size > 0)) continue;
    const line = { x, y, size, span };
    const key = Math.floor(y / 12);
    if (!rows.has(key)) rows.set(key, []);
    rows.get(key).push(line);
  }

  for (const [key, group] of rows) {
    // The PDF may paint the right column first, or omit the BR before a
    // figure. Look in both directions in the content stream, in page space.
    const nearby = [...(rows.get(key - 1) ?? []), ...group, ...(rows.get(key + 1) ?? [])]
      .sort((a, b) => a.x - b.x);
    for (let i = 0; i < nearby.length; i++) {
      const { span, x, y, size } = nearby[i];
      if (span.dir !== "ltr" || Math.floor(y / 12) !== key) continue;
      const br = span.nextElementSibling?.tagName === "BR";
      // Skip inline fragments unless a closing mark borders a wide gap.
      if (!br && span.nextElementSibling?.matches("span[dir]") &&
          !/[.!?;:。！？；：”“’"')\]）】]\s*$/u.test(span.textContent)) continue;
      // Bound work on PDFs with thousands of stacked/duplicated glyphs.
      // Treat the first unchecked glyph as a conservative right edge.
      const limit = Math.min(nearby.length, i + 65);
      let room = limit < nearby.length ? nearby[limit].x - x : Infinity;
      for (let j = i + 1; j < limit; j++) {
        const next = nearby[j];
        if (next.x <= x || Math.abs(next.y - y) > .68 * Math.max(size, next.size)) continue;
        room = next.x - x;
        break;
      }
      if (room < size * .5) continue;
      if (Number.isFinite(room)) span.style.setProperty("--pdfsel-room", room + "px");
      span.dataset.pdfselEnd = "";
    }
  }
}
