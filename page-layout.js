// Geometry comes from one PDFPageProxy, independent of which pages happen to
// be mounted in PDF.js. Coordinates are fractions of the chosen layout viewport.
import { mathLayout, recordRun } from "./math-layout.js";
import { pageRegions } from "./page-regions.js";

export const isOriginal = block => block.kind === "formula" || block.kind === "table";

const caption = /^(?:Fig(?:ure)?\.?|Table|Algorithm|表|图)\s*[A-Z]?\d+[a-z]?\s*[.:：．|]/i;
const section = /^(?:\d{1,2}(?:\.\d+)*\.?\s+[A-Z\p{Script=Han}])/u;
const bullet = /^(?:[•●▪◦]|[-–]\s|\d{1,2}\)\s)/;
const letters = s => s.match(/\p{L}/gu)?.length ?? 0;
const median = values => values.sort((a, b) => a - b)[Math.floor(values.length / 2)];
const clamp = x => Math.max(0, Math.min(1, x));

function box(items) {
  return {
    left: Math.min(...items.map(x => x.left)), right: Math.max(...items.map(x => x.right)),
    top: Math.min(...items.map(x => x.top)), bottom: Math.max(...items.map(x => x.bottom)),
  };
}

function runsForPage(content, viewport) {
  const { width, height, transform: [a, b, c, d, e, f] } = viewport;
  const scale = Math.hypot(a, b);
  const runs = [];
  for (const item of content.items) {
    if (!item.str?.trim() || !item.width || !item.height) continue;
    const [xx, xy, , , x, y] = item.transform;
    if (Math.abs(b * xx + d * xy) > Math.abs(a * xx + c * xy)) continue;
    const h = item.height * scale, base = b * x + d * y + f, left = a * x + c * y + e;
    const style = content.styles[item.fontName] ?? {};
    const top = base - h * (style.ascent || .8);
    const right = left + scale * item.width;
    if (top > height || top + h < 0 || right < 0 || left > width) continue;
    const text = item.str.trim();
    if ((base < height * .065 || base > height * .915) && /^(?:page\s*)?[-–]?\s*\d{1,5}\s*[-–]?$/i.test(text)) continue;
    runs.push({ left, right, top, bottom: top + h, base, h, text, font: style.texFont,
      space: /^\s/.test(item.str) || /\s$/.test(runs.at(-1)?.raw ?? ""), raw: item.str });
  }
  return runs;
}

function math(runs) {
  const glyphs = [];
  for (const run of runs) recordRun(glyphs, run.text, { ...run, height: run.h }, run.font);
  return mathLayout(glyphs);
}

function lineFrom(runs) {
  const main = runs.reduce((a, b) => letters(a.text) >= letters(b.text) ? a : b);
  let text = "", prev;
  for (const run of runs) {
    const gap = prev && run.left - prev.right;
    const needsSpace = prev && (run.space || gap > .13 * Math.min(run.h, prev.h) ||
      (prev.h < .78 * run.h && /^\d+$/.test(prev.text) && /^[A-Za-z]{2}/.test(run.text))) &&
      !/^[,.:;!?%\])}，。；]/.test(run.text) && !/[(\[{]$/.test(prev.text) &&
      !/[\p{Script=Han}]$/u.test(prev.text);
    // The root drawn below a raised numerator belongs to a fraction.
    const fraction = run.text === "√" && prev?.text === "1" && run.left < prev.left &&
      run.base > prev.base + run.h * .22;
    if (run.denominator) text += "/(";
    else if (fraction) text += "/";
    else if (needsSpace) text += " ";
    text += run.text;
    if (run.endDenominator) text += ")";
    prev = run;
  }
  return { ...box(runs), runs, base: main.base, h: main.h, text: text.trim() };
}

// Group numbered equations before sorting by baseline. In PDF
// content streams a fraction can span several EOL markers and text runs.
function physicalLines(runs, width, size) {
  const lines = [];
  const marks = new Set();
  for (const [i, tag] of runs.entries()) {
    if (!/^\(\d{1,3}[a-z]?\)$/.test(tag.text) || !i || tag.left - runs[i - 1].right < .7 * tag.h) continue;
    const extended = Math.abs(tag.base - runs[i - 1].base) > 2 * tag.h;
    const reach = extended ? 7 * tag.h : 2 * tag.h;
    let j = i;
    while (j > 0 && i - j < 250) {
      const r = runs[j - 1];
      if (Math.abs(r.base - tag.base) > reach || r.right >= tag.left || r.text.length > 40 ||
          marks.has(r) || r.base < tag.base - tag.h && /[a-z]{2,}/.test(r.text) && r.h >= .9 * size) break;
      j--;
    }
    // Don't take a short continuation of the preceding sentence (e.g. "w_k
    // is") into the display. A numerator, in contrast, may start above the tag.
    while (j > 0 && j < i && runs[j].base < tag.base - .9 * tag.h &&
           (Math.abs(runs[j].base - runs[j - 1].base) < .56 * tag.h ||
            runs[j].left < width * .15 && runs[j + 1].left < width * .15)) j++;
    const body = runs.slice(j, i);
    if (!body.some(r => /[=∈∑∏∫≤≥≈]/.test(r.text) && Math.abs(r.base - tag.base) < (extended ? reach : tag.h))) continue;
    if (extended && !(body.some(r => r.base < tag.base - tag.h) && body.some(r => r.base > tag.base + tag.h))) continue;
    for (const r of body) marks.add(r);
    marks.add(tag);
    lines.push({ ...box(body), tag, label: tag.text, text: tag.text, h: tag.h,
      base: tag.base, kind: "formula", runs: [] });
  }
  let row = [];
  const flush = () => {
    if (row.length) lines.push(lineFrom(row));
    row = [];
  };
  for (const [index, run] of runs.entries()) {
    if (marks.has(run)) { flush(); continue; }
    if (row.length) {
      const start = row[0], last = row.at(-1);
      const move = run.left - last.right;
      const dy = Math.abs(run.base - start.base);
      const ornament = run.h < size * .88 || start.h < size * .88 || /√|∑/.test(run.text + start.text) ||
        move > -size && /^[A-Z]$/.test(run.text) && /[=≈]$/.test(last.text);
      const wideGap = move > Math.max(2.3 * size, width * .05) ||
        (move >= size * 1.28 && last.right <= width * .51 && run.left > width * .49 && row.length > 0);
      const returnBelow = /[√∑]/.test(run.text) && move > -3 * size && dy < size * .65;
      // A fraction of norms after an equals sign (e.g. ‖Y‖ over ‖W‖‖X‖).
      // A backwards step alone can also be a paired superscript/subscript.
      if (move < -1.6 * size && move > -6 * size && start.h > size * .87 &&
          run.h < .84 * size && last.h < .84 * size && last.base < start.base - .32 * size &&
          run.base > start.base + .24 * size && dy < size * .65 &&
          /[∥‖]$/.test(last.text) && /^[∥‖]/.test(run.text)) {
        let k = row.length - 1;
        while (k > 0 && Math.abs(row[k - 1].base - last.base) < size * .15) k--;
        if (k > 0 && /=$/.test(row[k - 1].text) && /^[∥‖]/.test(row[k].text) && row[k].left < run.left + size) {
          let j = index;
          while (j + 1 < runs.length && Math.abs(runs[j + 1].base - run.base) < size * .15 &&
              runs[j + 1].left - runs[j].right < size * .4 && runs[j + 1].left >= runs[j].left) j++;
          if (/[∥‖]$/.test(runs[j].text)) run.denominator = runs[j].endDenominator = true;
        }
      }
      if (dy > size * (ornament ? .96 : .47) || move < -1.6 * size && !returnBelow && !run.denominator || wideGap) flush();
    }
    row.push(run);
  }
  flush();
  lines.sort((a, b) => a.base - b.base || a.left - b.left);
  // An unnumbered fraction can be emitted as several separate lines around
  // an isolated equals sign. Retain numerator, bars and denominator together.
  for (const [index, op] of lines.entries()) {
    if (op.kind || !/^(?:=|≈|≤|≥)$/.test(op.text)) continue;
    const parts = lines.slice(Math.max(0, index - 12), index + 13).filter(l =>
      !l.kind && Math.abs(l.base - op.base) < size * 1.15 &&
      l.left < op.right + 12 * size && l.right > op.left - 12 * size);
    if (parts.some(l => l.text.length > 36 || /\p{L}{4,}\s+\p{L}{3,}/u.test(l.text)) ||
        !parts.some(l => l.base < op.base - size * .35) || !parts.some(l => l.base > op.base + size * .35)) continue;
    for (const l of parts) l.kind = "skip";
    Object.assign(op, box(parts), { kind: "formula" });
  }
  return lines;
}

function readingOrder(lines, width, size) {
  // Look for a consistent gutter with several prose lines on both sides.
  const prose = lines.filter(l => l.right - l.left > width * .23 && letters(l.text) >= 12 && l.h > size * .78);
  let split = null, best = 0;
  for (let step = 42; step <= 58; step++) {
    const x = width * step / 100;
    const left = prose.filter(l => l.right <= x && l.right > x - width * .085);
    const right = prose.filter(l => l.left > x && l.left < x + width * .085);
    const score = Math.min(left.length, right.length);
    // The last column may contain just two lines. Require a well-supported
    // opposite column and overlapping vertical extents for this case.
    const short = score === 2 && Math.max(left.length, right.length) >= 4 &&
      left.some(l => right.some(r => Math.abs(l.base - r.base) < size * 1.6));
    if ((score >= 3 || short) && score > best) {
      best = score;
      split = (Math.max(...left.map(l => l.right)) + Math.min(...right.map(l => l.left))) / 2;
    }
  }
  if (!split) return lines;
  // At a narrow gutter, physicalLines can have joined both columns. Only
  // split prose at a run aligned with the established right margin.
  const rightStarts = prose.filter(l => l.left > split && l.left < split + width * .085);
  const edge = median(rightStarts.map(l => l.left));
  const splitRows = lines.flatMap(line => {
    if (line.kind !== "body" || line.left > split - width * .17 ||
        line.right < split + width * .17 || line.runs.length < 2) return line;
    const at = line.runs.findIndex((r, i) => i && Math.abs(r.left - edge) < size * .45 &&
      line.runs[i - 1].right <= r.left + size * .12 && r.h > .78 * size);
    if (at < 1) return line;
    const parts = [lineFrom(line.runs.slice(0, at)), lineFrom(line.runs.slice(at))];
    if (parts.some(l => letters(l.text) < 8)) return line;
    return parts.map(l => ({ ...l, kind: "body" }));
  });
  // Full-width headings and captions delimit bands of two-column text.
  const ordered = [], left = [], right = [];
  const flush = () => {
    ordered.push(...left, ...right);
    left.length = right.length = 0;
  };
  for (const l of splitRows) {
    // Small overruns into the gutter are not full-width section boundaries.
    const slack = l.kind === "body" || l.kind === "bullet" ? 1.6 * size : .4 * size;
    if (l.right < split + slack && l.left < split - slack) {
      l.column = 1;
      left.push(l);
    } else if (l.left > split - slack && l.right > split + slack) {
      l.column = 2;
      right.push(l);
    } else {
      flush();
      ordered.push(l);
    }
  }
  flush();
  return ordered;
}

// Short cells next to aligned numbers are very easy to misread as prose,
// especially when the text layer serializes a table column by column.
function excludeCells(lines, size) {
  const cell = /^(?:[-–—]|\d+(?:[.,]\d+)?[%†*]?(?:\s+\d+(?:[.,]\d+)?[%†*]?)*|O\s*\(.+\))$/;
  let previous;
  for (let i = 0; i < lines.length;) {
    const first = lines[i], row = [];
    while (i < lines.length && lines[i].base - first.base < .24 * size) row.push(lines[i++]);
    const parts = row.filter(l => !l.kind && l.text.length < 60 && !caption.test(l.text));
    if (parts.length < 2) {
      if (previous && parts.length === 1 && parts[0].text.length < 16 &&
          first.base - previous.base < 1.25 * size && first.left > previous.left && first.right < previous.right) {
        first.kind = "skip";
      }
      continue;
    }
    parts.sort((a, b) => a.left - b.left);
    const spaced = parts.some((part, j) => j && part.left - parts[j - 1].right > 2 * size);
    if (!spaced || !parts.some(l => cell.test(l.text)) &&
        !/^(?:model|method|layer type)$/i.test(parts[0].text)) continue;
    for (const l of parts) {
      if (l.text.length < 30 && !/[.!?]$/.test(l.text) ||
          l.runs.some((r, j, a) => j && r.left - a[j - 1].right > size)) l.kind = "skip";
    }
    previous = { ...box(parts), base: first.base };
  }
}

function classify(line, size, height) {
  if (line.kind) return line.kind;
  const { text, h, base } = line;
  if (base < height * .115 && /^(?:published as a conference paper at|under review as a conference paper at)\s+[A-Z]+\s+\d{4}$/i.test(text)) return "skip";
  if (base < height * .08 && h < size * .87 || base > height * .94 && h < size * .91) return "skip";
  if (caption.test(text)) return "caption";
  const first = line.runs[0];
  if (first && first.h < .78 * h && /^\d+$/.test(first.text) && /^\d+\s/.test(text)) return "body";
  if (/^\d{1,2}\.\s+\w+[:：]/.test(text)) return "bullet";
  const appendix = /^[A-Z](?:\.\d+)*\s+[A-Z]/.test(text) &&
    !/[.,;:?!]$/.test(text) && (h > size * 1.02 || /^[A-Z]\.\d/.test(text));
  if ((section.test(text) || appendix || /^(abstract|references|acknowledg(e)?ments|摘要|参考文献)$/i.test(text)) &&
      text.length < 96 || h > size * 1.12 && letters(text) >= 3) return "heading";
  if (bullet.test(text)) return "bullet";
  if (!line.inProse && /[=∈∑∏∫≈]/.test(text) && !/[a-zA-Z]{4,}\s+[a-zA-Z]{3,}/.test(text.replace(/^where /i, "")) &&
      !/\p{Script=Han}/u.test(text) && !/\p{L}{10,}/u.test(text)) return "formula";
  if (h < size * .72 || /^[\d\s.,%×+−–=()\-]+$/.test(text)) return "skip";
  if (text.length < 48 && (letters(text) < 8 && text.match(/\d+(?:\.\d+)?/g)?.length >= 3 ||
      (line.right - line.left > h * text.length && line.runs.length > 1))) return "skip";
  if (h < size * .9 && (letters(text) < 8 || !/[ .]/.test(text))) return "skip";
  if (letters(text) < 4 && text.length < 15 && !/[\p{Script=Han}]/u.test(text)) return "fragment";
  return "body";
}

export function pageParagraphs(content, viewport, ops = []) {
  const { width, height } = viewport;
  const raw = runsForPage(content, viewport);
  if (!raw.length) return [];
  if (raw.length > 25000) throw new Error("此页文字层过于复杂，请改用划词翻译。");
  const { textRuns: runs, tables } = pageRegions(raw, viewport, ops);
  const body = runs.filter(r => letters(r.text) >= 12 && r.h < height / 45);
  const size = median((body.length ? body : runs).map(r => r.h)) || 10;
  const lines = physicalLines(runs, width, size);
  excludeCells(lines, size);
  for (const table of tables) {
    lines.push({ ...table, kind: "table", text: "", runs: [], base: table.top, h: size });
  }
  if (tables.length) lines.sort((a, b) => a.base - b.base || a.left - b.left);
  const ordered = readingOrder(lines.filter((line, i) => {
    if (!line.kind && /[=∈∑∏∫≈]/.test(line.text)) {
      line.inProse = lines.slice(Math.max(i - 5, 0), i + 6).some(l => l !== line &&
        !isOriginal(l) && Math.abs(l.base - line.base) < size * 1.45 && letters(l.text) > 12 &&
        Math.abs(l.left - line.left) < size * 1.5);
    }
    line.kind = classify(line, size, height);
    if (line.kind === "body" && line.text.length < 34) {
      const next = lines[i + 1], prev = lines[i - 1];
      if (line.runs.some((r, j, a) => j && r.left - a[j - 1].right > 2 * size)) return false;
      if (next && Math.abs(next.base - line.base) < .3 * size &&
          lines[i + 2]?.base - line.base > 6 * size) return false;
      if (prev && Math.abs(prev.base - line.base) < .3 * size &&
          next?.base - line.base > 6 * size) return false;
    }
    return line.kind !== "skip";
  }), width, size);
  // Repeated, flush first lines followed by a small hanging indent are
  // common in unnumbered bibliographies. Infer them within each column.
  const hanging = new Map();
  for (const [i, line] of ordered.entries()) {
    const next = ordered[i + 1];
    if (line.kind !== "body" || next?.kind !== "body" || line.column !== next.column ||
        next.base - line.base > 1.4 * line.h || next.base - line.base < .8 * line.h ||
        line.right < next.right - size || next.left - line.left < .65 * size ||
        next.left - line.left > 3.5 * size || Math.abs(next.h - line.h) > .15 * size) continue;
    const key = [line.column, Math.round(line.left / (size * .5)), Math.round(next.left / (size * .5))].join("/");
    if (!hanging.has(key)) hanging.set(key, []);
    hanging.get(key).push(line);
  }
  for (const starts of hanging.values()) {
    if (starts.length >= 3 && starts.some(l => !/[.!?]$/.test(l.text))) {
      for (const start of starts) start.reference = true;
    }
  }
  const groups = [];
  for (const line of ordered) {
    const group = groups.at(-1), last = group?.lines.at(-1);
    const step = last && (line.base - last.base) / Math.max(last.h, line.h);
    const inline = last && step >= -.2 && step < .55 && line.left >= last.right - size;
    const reference = /^\[\d+\]\s/.test(line.text) || line.reference;
    const hangingBody = group?.reference && line.left > group.lines[0].left + .5 * size;
    const indented = last && line.left > last.left + .65 * size && group.kind !== "bullet" && !hangingBody;
    const wrappedTitle = group?.kind === "heading" && line.kind === "heading" &&
      last.column === line.column && last.h > 1.13 * size && Math.abs(last.h - line.h) < .08 * size &&
      Math.abs(last.left + last.right - line.left - line.right) < 2 * size &&
      step > .75 && step < 1.36 && !section.test(line.text);
    const continuation = group?.kind === "caption" && step >= .5 && step < 1.4 &&
      Math.abs(last.left - line.left) < size && line.h < last.h * 1.1;
    const separated = !last || reference || last.column !== line.column && !continuation || step < -.2 || step > 1.46 ||
      (!inline && (indented || last.right < line.right - 2.8 * size && /[.!?。]$/.test(last.text))) ||
      !["body", "fragment"].includes(line.kind) && !(line.kind === "caption" && step < 1.33 && last.column === line.column) ||
      group.kind === "heading" || isOriginal(group) ||
      group.length + line.text.length > 1600;
    if (separated && !wrappedTitle) groups.push({ kind: line.kind, lines: [line], length: line.text.length, reference });
    else {
      group.lines.push(line);
      group.length += line.text.length + 1;
    }
  }
  const blocks = [];
  for (const { kind, lines: rows } of groups) {
    const text = rows.map(l => l.text).join("\n").trim();
    if (kind === "fragment" && rows.length === 1 && (groups.length > 1 || !letters(text))) continue;
    const rect = (l, pad = 0) => ({
      left: clamp((l.left - pad) / width), top: clamp((l.top - pad) / height),
      right: clamp((l.right + pad) / width), bottom: clamp((l.bottom + pad) / height),
    });
    const rects = rows.map(l => rect(l));
    const label = rows[0].label;
    const crop = isOriginal({ kind }) ? rect(rows[0], kind === "table" ? 3 : 2) : undefined;
    if (kind === "formula") {
      // A tall radical's reported ascent may include the previous baseline.
      // Only trim the padding on the side where that prose overlaps in x.
      const before = blocks.at(-1)?.lines.at(-1);
      if (before && before.left < crop.right && before.right > crop.left &&
          before.bottom < rows[0].base / height) {
        crop.top = Math.max(crop.top, Math.min(before.bottom, (rows[0].top + 1) / height));
      }
    }
    if (rows[0].tag) rects.push(rect(rows[0].tag));
    const layout = crop ? "" : math(rows.flatMap(l => l.runs)).hints
      .split("\n").filter(hint => !/^[A-Za-z]{4,}\^\{\d+\}$/.test(hint)).join("\n").slice(0, 450);
    blocks.push({ id: blocks.length + 1, kind, text, label, layout, crop, lines: rects, bounds: box(rects) });
  }
  return blocks;
}
