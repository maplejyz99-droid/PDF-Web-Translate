// Use the same layout viewport as the text layer. Never inspect neighbouring
// pages, rasterize text for OCR or include drawings in a translation request.
export async function pageDrawings(page) {
  const ops = globalThis.pdfjsLib?.OPS;
  if (!ops || !page.getOperatorList) return [];
  const list = await page.getOperatorList({ annotationMode: 0 });
  return geometryOps(list, ops);
}

function* geometryOps({ fnArray, argsArray }, ops) {
  const names = new Map(["save", "restore", "transform", "beginGroup", "endGroup",
    "paintFormXObjectBegin", "paintFormXObjectEnd", "paintImageXObject",
    "paintInlineImageXObject", "constructPath"].map(name => [ops[name], name]));
  for (let i = 0; i < fnArray.length; i++) {
    const op = names.get(fnArray[i]);
    if (op) yield [op, op === "constructPath" ? argsArray[i][2] : argsArray[i]];
  }
}

function multiply([a, b, c, d, e, f], m) {
  return [a*m[0]+c*m[1], b*m[0]+d*m[1], a*m[2]+c*m[3], b*m[2]+d*m[3],
    a*m[4]+c*m[5]+e, b*m[4]+d*m[5]+f];
}

function transformBox([a, b, c, d, e, f], rect) {
  const x = (rect[0] + rect[2]) / 2, y = (rect[1] + rect[3]) / 2;
  const u = Math.abs(rect[2] - rect[0]) / 2, v = Math.abs(rect[3] - rect[1]) / 2;
  const cx = a*x+c*y+e, cy = b*x+d*y+f;
  const dx = Math.abs(a)*u + Math.abs(c)*v, dy = Math.abs(b)*u + Math.abs(d)*v;
  return { left: cx-dx, right: cx+dx, top: cy-dy, bottom: cy+dy };
}

function geometry({ width, height, transform }, ops) {
  const stack = [], forms = [], rules = [];
  let matrix = transform;
  for (const [name, args] of ops) {
    let rect;
    switch (name) {
      case "save": case "beginGroup":
        stack.push(matrix);
        continue;
      case "restore": case "endGroup": case "paintFormXObjectEnd":
        matrix = stack.pop() ?? transform;
        continue;
      case "transform":
        matrix = multiply(matrix, args);
        continue;
      case "paintFormXObjectBegin":
        stack.push(matrix);
        if (args[0]) matrix = multiply(matrix, args[0]);
        rect = args[1];
        break;
      case "paintImageXObject": case "paintInlineImageXObject":
        rect = [0, 0, 1, 1];
        break;
      case "constructPath":
        rect = args;
        break;
      default: continue;
    }
    if (!rect) continue;
    const box = transformBox(matrix, rect);
    const w = box.right - box.left, h = box.bottom - box.top;
    if (box.right < 0 || box.left > width || box.bottom < 0 || box.top > height) continue;
    if (name === "constructPath") {
      if (h <= 2 && w > width * .15 && rules.length < 1000) rules.push(box);
    } else if (w > width * .12 && h > height * .04 && h < height * .86 && forms.length < 128) {
      forms.push(box);
    }
  }
  return { rules: rules.sort((a, b) => a.top - b.top), forms };
}

const table = /^(?:table|表)\s*(?:[A-Z]?\d+[a-z]?|[IVX]+)\s*(?:[.:：．|]|$)/i;
const figure = /^(?:fig(?:ure)?\.?|图)\s*[A-Z]?\d+[a-z]?\s*(?:[.:：．|]|$)/i;
const mid = r => (r.left + r.right) / 2;
const inside = (r, box) => mid(r) >= box.left - 1 && mid(r) <= box.right + 1 &&
  (r.top + r.bottom) / 2 >= box.top - 1 && (r.top + r.bottom) / 2 <= box.bottom + 1;
const longProse = r => r.text.length > 48 && /\p{L}{3}\s+\p{L}{3}/u.test(r.text);

function marginRules(rules, runs, { width, height }) {
  return rules.filter(rule => {
    if (rule.right - rule.left < .55 * width) return false;
    const top = rule.top < .1 * height;
    if (!top && rule.bottom < .9 * height) return false;
    const margin = runs.filter(r => top ? r.base < rule.top : r.top > rule.bottom);
    // A rule above a table or below a title is not itself a running head.
    if (!margin.length) return !top && !runs.some(r => r.base < rule.top && r.base > rule.top - 18);
    return margin.length <= 12 && margin.every(r => r.h <= height * .0125 &&
      (top ? rule.top - r.base : r.top - rule.bottom) < 28 && !table.test(r.text) && !figure.test(r.text));
  });
}

// A table can have tall, wrapped cells and no vertical lines. Pair horizontal
// rules by their two ends and stop at intervening captions, not at blank rows.
function ruledTables(runs, rules, captions, { width, height }) {
  const groups = [], result = [];
  for (const line of rules) {
    const group = groups.find(g => Math.abs(g.left - line.left) < 4 && Math.abs(g.right - line.right) < 4 &&
      line.top - g.bottom < height * .36 && !captions.some(c => c.base > g.bottom && c.base < line.top &&
        c.left < line.right && c.right > line.left));
    if (group) {
      group.bottom = Math.max(group.bottom, line.bottom);
      group.left = Math.min(group.left, line.left);
      group.right = Math.max(group.right, line.right);
    } else {
      groups.push({ ...line });
    }
  }
  for (const box of groups) {
    if (box.bottom - box.top < 14 || result.length >= 24) continue;
    const near = captions.filter(r => r.left < box.right && r.right > box.left - .15 * width &&
      (Math.abs(r.base - box.top) < 76 || Math.abs(r.base - box.bottom) < 48));
    if (!near.some(r => table.test(r.text)) && near.some(r => figure.test(r.text))) continue;
    const cells = runs.filter(r => inside(r, box));
    const w = box.right - box.left;
    if (cells.length < 4 || cells.some(r => longProse(r) && r.right - r.left > w * .85)) continue;
    const left = cells.filter(r => mid(r) < box.left + w * .4);
    const right = cells.filter(r => mid(r) > box.left + w * .6);
    if (left.length < 2 || right.length < 2) continue;
    if (!near.length && right.filter(r => /^[-+−]?\d/.test(r.text)).length < 3) continue;
    if (!result.some(b => inside(box, b))) result.push(box);
  }
  return result;
}

// A borderless table needs repeated aligned cells, not merely a wide gap
// on a single baseline (which could be two columns of ordinary text).
function alignedTables(runs, captions, tables, width) {
  for (const cap of captions.filter(r => table.test(r.text)).slice(0, 16)) {
    const near = b => cap.left < b.right && cap.right > b.left - width * .15 &&
      (Math.abs(cap.base - b.top) < 76 || Math.abs(cap.base - b.bottom) < 48);
    if (tables.some(near)) continue;
    const rows = [];
    for (const r of runs.filter(r => r.h <= cap.h * 1.2 && Math.abs(r.base - cap.base) > cap.h * .55 &&
        Math.abs(r.base - cap.base) < cap.h * 38).sort((a, b) => a.base - b.base)) {
      if (!rows.length || r.base - rows.at(-1)[0].base > .32 * cap.h) rows.push([]);
      rows.at(-1).push(r);
    }
    let previous = [];
    function finish() {
      if (previous.length < 3) return;
      const all = previous.flat();
      const box = { left: Math.min(...all.map(r => r.left)), right: Math.max(...all.map(r => r.right)),
        top: Math.min(...all.map(r => r.top)), bottom: Math.max(...all.map(r => r.bottom)) };
      if (!near(box) || tables.some(b => inside(box, b)) ||
          !previous.some(row => row.length >= 3) && all.filter(r => /^[-+−]?\d/.test(r.text)).length < 2) return;
      tables.push(box);
    }
    for (const row of rows) {
      row.sort((a, b) => a.left - b.left);
      const parts = row.filter((r, i) => !i || r.left - row[i - 1].right > cap.h);
      const cells = parts.length >= 2 && parts.length <= 40 &&
        !row.some(r => r.text.length > 36 || captions.includes(r)) &&
        (parts.length > 2 || row.every(r => r.text.length < 24));
      const last = previous.at(-1);
      if (last && (!cells || row[0].base - last[0].base > 2.1 * cap.h ||
          parts.filter(r => last.some(p => Math.min(Math.abs(p.left - r.left), Math.abs(p.right - r.right),
            Math.abs(mid(p) - mid(r))) < cap.h * .65)).length < 2)) {
        finish();
        previous = [];
      }
      if (cells) previous.push(row);
    }
    finish();
  }
}

// Fallback for diagrams drawn directly with paths and tiny text (no enclosing
// Form XObject). Walk up from the caption only within its column. Body prose,
// a second caption or a large vertical gap terminates the search.
function diagramLabels(runs, captions, { width, height }, excluded) {
  for (const cap of captions.filter(r => figure.test(r.text)).slice(0, 24)) {
    const rightColumn = cap.left >= width * .5;
    const across = runs.some(r => r.left < width * .47 && r.right > width * .53 &&
      r.base >= cap.base - 1 && r.base < cap.base + cap.h * 1.65);
    const candidates = runs.filter(r => r.base < cap.base - .65 * cap.h && r.base > cap.base - height * .45 &&
      (across || rightColumn === (mid(r) >= width / 2))).sort((a, b) => b.base - a.base);
    const band = [];
    let y = cap.base;
    for (const r of candidates) {
      if (y - r.base > Math.max(40, 5 * cap.h) || table.test(r.text) || figure.test(r.text) ||
          longProse(r) || r.h > 1.38 * cap.h || (r.h >= cap.h * .9 && r.text.length > 26)) break;
      band.push(r);
      y = r.base;
    }
    if (band.length >= 6 && band.filter(r => r.h < .82 * cap.h).length >= band.length / 2 &&
        cap.base - y > 3 * cap.h) {
      for (const r of band) excluded.add(r);
    }
  }
}

export function pageRegions(runs, viewport, ops) {
  const { forms, rules } = geometry(viewport, ops);
  const margins = marginRules(rules, runs, viewport);
  const captions = runs.filter(r => table.test(r.text) || figure.test(r.text)).slice(0, 100);
  const figures = forms.filter(form => captions.some(r => figure.test(r.text) &&
    r.left < form.right && r.right > form.left - viewport.width * .2 &&
    r.base > form.bottom && r.base < form.bottom + 42));
  const tables = ruledTables(runs, rules.filter(r => !margins.includes(r) &&
    !figures.some(form => inside(r, form))), captions, viewport);
  alignedTables(runs, captions, tables, viewport.width);
  const excluded = new Set();
  for (const r of runs) {
    if (margins.some(m => m.top < viewport.height / 2 ? r.base < m.top : r.top > m.bottom) ||
        tables.some(b => inside(r, b))) excluded.add(r);
  }
  for (const form of forms) {
    const content = runs.filter(r => inside(r, form));
    // A form may hold an entire typeset column, not just an illustration.
    if (content.some(r => captions.includes(r)) ||
        !figures.includes(form) && content.filter(r => r.h >= viewport.height * .01 && longProse(r)).length >= 2) continue;
    for (const r of content) excluded.add(r);
  }
  diagramLabels(runs, captions, viewport, excluded);
  return { textRuns: runs.filter(r => !excluded.has(r)), tables };
}
