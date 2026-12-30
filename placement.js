import { mathLayout, recordRun } from "./math-layout.js";

const GAP = 10;
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function readingArea(container, toolbar) {
  const rect = container.getBoundingClientRect();
  const viewport = window.visualViewport;
  const x = viewport?.offsetLeft ?? 0;
  const y = viewport?.offsetTop ?? 0;
  let left = Math.max(rect.left, x);
  let right = Math.min(rect.left + container.clientWidth, x + (viewport?.width ?? innerWidth));
  const top = Math.max(rect.top, toolbar.getBoundingClientRect().bottom, y);
  const bottom = Math.min(rect.top + container.clientHeight, y + (viewport?.height ?? innerHeight));
  for (const sidebar of document.querySelectorAll(".sidebar:not([hidden])")) {
    const box = sidebar.getBoundingClientRect();
    if (!box.width || box.width + 230 > right - left) continue;
    if (box.left <= left + 16) left = Math.max(left, box.right);
    if (box.right >= right - 16) right = Math.min(right, box.left);
  }
  const dx = clamp((right - left) / 8, 0, 8);
  const dy = clamp((bottom - top) / 8, 0, 8);
  return { left: left + dx, right: right - dx, top: top + dy, bottom: bottom - dy };
}

function union(a, b) {
  if (!a) return b;
  return {
    left: Math.min(a.left, b.left), top: Math.min(a.top, b.top),
    right: Math.max(a.right, b.right), bottom: Math.max(a.bottom, b.bottom),
  };
}

export function pageBox(page) {
  const box = page.getBoundingClientRect();
  const left = box.left + page.clientLeft;
  const top = box.top + page.clientTop;
  return { left, top, right: left + page.clientWidth, bottom: top + page.clientHeight };
}

function relative(rect, box) {
  return {
    left: (rect.left - box.left) / (box.right - box.left),
    right: (rect.right - box.left) / (box.right - box.left),
    top: (rect.top - box.top) / (box.bottom - box.top),
    bottom: (rect.bottom - box.top) / (box.bottom - box.top),
  };
}

export function absolute(rect, box, rotation) {
  for (let i = (rotation + 360) % 360; i > 0; i -= 90) {
    rect = { left: 1 - rect.bottom, right: 1 - rect.top, top: rect.left, bottom: rect.right };
  }
  return {
    left: box.left + rect.left * (box.right - box.left),
    right: box.left + rect.right * (box.right - box.left),
    top: box.top + rect.top * (box.bottom - box.top),
    bottom: box.top + rect.bottom * (box.bottom - box.top),
  };
}

export function intersection(a, b) {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  const right = Math.min(a.right, b.right), bottom = Math.min(a.bottom, b.bottom);
  return right > left && bottom > top ? { left, right, top, bottom } : null;
}

// A cross-page range includes canvases and links. Measure just the text runs.
// Chromium's glyph rectangles can extend into the previous/next line, so clip
// partial words to the same PDF.js line box used for full runs.
function* selectedSpans(range, layer) {
  // A double click normally touches one span. Start there, even on pages
  // with thousands of math glyphs nested inside markedContent elements.
  const spanOf = node => (node instanceof Element ? node : node.parentElement)?.closest("span[dir]");
  const first = spanOf(range.startContainer);
  const last = spanOf(range.endContainer);
  if (!first || !layer.contains(first)) {
    for (const span of layer.querySelectorAll("span[dir]")) {
      if (range.intersectsNode(span)) yield span;
    }
    return;
  }
  yield first;
  if (first === last) return;
  const walker = document.createTreeWalker(layer, NodeFilter.SHOW_ELEMENT);
  walker.currentNode = first;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.matches("span[dir]")) continue;
    if (!range.intersectsNode(node)) break;
    yield node;
    if (node === last) break;
  }
}

function* selectedRuns(range, layer, runs) {
  for (const span of selectedSpans(range, layer)) {
    const box = span.getBoundingClientRect();
    const first = span.contains(range.startContainer);
    const last = span.contains(range.endContainer);
    if (!first && !last) {
      if (runs) recordRun(runs, span.textContent, box, span.dataset.texFont);
      yield box;
      continue;
    }
    const part = range.cloneRange();
    if (!first) part.setStart(span, 0);
    if (!last) part.setEnd(span, span.childNodes.length);
    if (runs) recordRun(runs, part.toString(), box, span.dataset.texFont);
    for (const rect of part.getClientRects()) {
      const clipped = intersection(rect, box);
      if (clipped) yield clipped;
    }
  }
}

export function measurePassage(rects, box, backward) {
  let bounds, edge;
  const lines = [];
  for (const rect of rects) {
    const line = intersection(rect, box);
    if (!line) continue;
    if (!edge || !backward) edge = line;
    bounds = union(bounds, line);
    lines.push(relative(line, box));
  }
  if (!bounds) return null;
  return { bounds: relative(bounds, box), edge: relative(edge, box), lines };
}

// Store only page-relative geometry. PDF.js discards text layers on zoom and eviction.
export function readSelection(pdfViewer, viewer) {
  const selection = document.getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return null;
  const range = selection.getRangeAt(0);
  const pageNumber = node => {
    const layer = (node instanceof Element ? node : node?.parentElement)?.closest(".textLayer");
    return layer && viewer.contains(layer) ? Number(layer.closest(".page")?.dataset.pageNumber) : 0;
  };
  const start = pageNumber(range.startContainer);
  const end = pageNumber(range.endContainer);
  if (!start || !end) return null;
  const text = selection.toString().trim();
  if (!text) return null;
  const backward = selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
  const pages = [];
  const hints = [];
  // Capture geometry once per selection. Never re-scan text on scroll.
  for (let number = start; number <= end; number++) {
    const page = pdfViewer.getPageView(number - 1)?.div;
    if (!page?.isConnected || !page.clientWidth || !page.clientHeight) continue;
    const layer = page.querySelector(".textLayer");
    if (!layer) continue;
    const box = pageBox(page);
    const runs = text.length <= 4000 && !pdfViewer.pagesRotation ? [] : null;
    const passage = measurePassage(selectedRuns(range, layer, runs), box, backward);
    if (!passage) continue;
    const math = runs && mathLayout(runs);
    if (math?.hints) hints.push(math.hints);
    const equations = math?.equations.map(eq => ({ label: eq.label, value: eq.value, ...relative(eq, box) }));
    pages.push({ number, ...passage, column: passage.bounds, equations });
  }
  if (!pages.length) return null;
  if (backward) pages.reverse();
  return { text, pages, backward, rotation: pdfViewer.pagesRotation, layout: hints.join("\n").slice(0, 1800) };
}

// Only a full card needs the page margins. Cache normalized bounds for the
// lifetime of this text layer and discard them when PDF.js rebuilds it.
const columns = new WeakMap();
export function measureColumns(selection, pdfViewer) {
  for (const part of selection.pages) {
    const page = pdfViewer.getPageView(part.number - 1)?.div;
    const layer = page?.querySelector(".textLayer");
    if (!layer || !page.clientWidth || !page.clientHeight) continue;
    let entry = columns.get(layer);
    if (!entry || entry.rotation !== pdfViewer.pagesRotation || entry.first !== layer.firstChild) {
      const spans = layer.querySelectorAll("span[dir]");
      const stride = Math.max(1, Math.ceil(spans.length / 200));
      const box = pageBox(page);
      let column;
      for (let i = 0; i < spans.length; i += stride) {
        const line = spans[i].getBoundingClientRect();
        if (line.width > 0 && line.height > 0) column = union(column, relative(line, box));
      }
      entry = { column, rotation: pdfViewer.pagesRotation, first: layer.firstChild };
      columns.set(layer, entry);
    }
    if (entry.column) part.column = union(part.bounds, entry.column);
  }
}

// Equal strings share the translation cache, but each occurrence owns its mark.
export function samePassage(a, b) {
  return a.text === b.text && a.pages.length === b.pages.length && a.pages.every(part => {
    const other = b.pages.find(page => page.number === part.number);
    if (!other) return false;
    const unit = { left: 0, top: 0, right: 1, bottom: 1 };
    const bounds = absolute(other.bounds, unit, a.rotation - b.rotation);
    return ["left", "top", "right", "bottom"].every(key => Math.abs(part.bounds[key] - bounds[key]) < 0.001);
  });
}

export function locate(selection, pdfViewer, area, atFocus = false) {
  let bounds, edge, offscreen, column, pageNumber;
  for (const part of atFocus ? selection.pages.toReversed() : selection.pages) {
    const page = pdfViewer.getPageView(part.number - 1)?.div;
    if (!page?.isConnected || !page.clientWidth) continue;
    const box = pageBox(page);
    const rotation = pdfViewer.pagesRotation - selection.rotation;
    const rect = absolute(part.bounds, box, rotation);
    offscreen ??= rect;
    const visible = intersection(rect, area);
    if (!visible) continue;
    pageNumber ??= part.number;
    bounds = union(bounds, visible);
    column = union(column, absolute(part.column, box, rotation));
    edge ??= intersection(absolute(part.edge, box, rotation), area) ?? visible;
  }
  const anchor = bounds ?? offscreen ?? area;
  return { bounds: anchor, edge: edge ?? anchor, column, pageNumber, visible: !!bounds, backward: selection.backward };
}

// Pin the edge closest to the paper. A card in the left gutter should expand
// away from the text, just like a card in the right gutter. Positions use the
// page box, which survives recycling of the text layer at other zoom levels.
export function capturePin(pdfViewer, number, rect) {
  const page = pdfViewer.getPageView(number - 1)?.div;
  if (!page?.isConnected || !page.clientWidth || !page.clientHeight) return null;
  const box = pageBox(page);
  const fromRight = rect.left + rect.right < box.left + box.right;
  const x = fromRight ? rect.right : rect.left;
  const point = { left: x, right: x, top: rect.top, bottom: rect.top };
  return { number, point: relative(point, box), fromRight, rotation: pdfViewer.pagesRotation };
}

export function pinAnchor(pdfViewer, pin, width, area, container) {
  const page = pdfViewer.getPageView(pin.number - 1)?.div;
  if (!page?.isConnected || !page.clientWidth || !page.clientHeight) return null;
  const point = absolute(pin.point, pageBox(page), pdfViewer.pagesRotation - pin.rotation);
  // Constrain pins to reachable document coordinates, never to the current
  // screen. Otherwise a pin would stick to the toolbar as its page scrolls out.
  const maxX = Math.max(0, container.scrollWidth - container.clientWidth);
  const maxY = Math.max(0, container.scrollHeight - container.clientHeight);
  const dx = container.scrollLeft, dy = container.scrollTop;
  const left = clamp(point.left - (pin.fromRight ? width : 0), area.left - dx, area.right + maxX - dx - width);
  return { left, top: Math.max(point.top, area.top - dy), limit: area.bottom + maxY - dy };
}

export function pinRect(anchor, width, height) {
  const { left, limit } = anchor;
  const top = Math.min(anchor.top, limit - height);
  return { left, top, right: left + width, bottom: top + height };
}

// Prefer the margin nearest the marked text. Use a pin alone in a narrow
// gutter. Try both sides before moving a second pin away from its source.
export function marginNote(area, target, column, y, occupied) {
  const left = Math.min(target.left, column?.left ?? target.left) - 7;
  const right = Math.max(target.right, column?.right ?? target.right) + 7;
  const sides = [
    { room: left - area.left, x: w => left - w },
    { room: area.right - right, x: () => right },
  ].sort((a, b) => b.room - a.room);
  const height = 28, top = clamp(y, area.top, area.bottom - height);
  function free(x, t, w) {
    const rect = { left: x, right: x + w, top: t, bottom: t + height };
    return t >= area.top && rect.bottom <= area.bottom && x >= area.left && rect.right <= area.right &&
      !intersection(target, rect) && !occupied.some(r => intersection(r, rect)) ? rect : null;
  }
  let fallback = null;
  const steps = Math.ceil((area.bottom - area.top) / 32);
  for (let i = 0; i < steps; i++) {
    for (const t of i ? [top + 32 * i, top - 32 * i] : [top]) {
      if (t < area.top || t + height > area.bottom) continue;
      for (const side of sides) {
        const w = Math.min(136, side.room);
        if (w < 88) continue;
        const rect = free(side.x(w), t, w);
        if (rect) return rect;
      }
      // A neighbouring label is more useful than several tiny pins on
      // the same line. Keep the closest available icon as a last resort.
      fallback ??= free(area.left, t, 28) ?? free(area.right - 28, t, 28);
      if (fallback && (sides[0].room < 88 || i >= 2)) return fallback;
    }
  }
  return fallback;
}

export function projectPin(pdfViewer, pin, width, height, area, container) {
  const anchor = pinAnchor(pdfViewer, pin, width, area, container);
  return anchor && pinRect(anchor, width, height);
}

// Resize from the chosen edges, keeping their opposites stationary. Partially
// scrolled pins may already extend past the reading area.
export function resizeRect(start, edges, dx, dy, area) {
  const rect = { left: start.left, right: start.right, top: start.top, bottom: start.bottom };
  const maxWidth = area.right - area.left, maxHeight = area.bottom - area.top;
  const minWidth = Math.min(232, maxWidth), minHeight = Math.min(94, maxHeight);
  if (edges.includes("e")) {
    rect.right = clamp(start.right + dx, start.left + minWidth, Math.min(area.right, start.left + maxWidth));
  } else if (edges.includes("w")) {
    rect.left = clamp(start.left + dx, Math.max(area.left, start.right - maxWidth), start.right - minWidth);
  }
  if (edges.includes("s")) {
    rect.bottom = clamp(start.bottom + dy, start.top + minHeight, Math.min(area.bottom, start.top + maxHeight));
  } else if (edges.includes("n")) {
    rect.top = clamp(start.top + dy, Math.max(area.top, start.bottom - maxHeight), start.bottom - minHeight);
  }
  return rect;
}

function overlap(rect, other) {
  const clipped = intersection(rect, other);
  return clipped ? (clipped.right - clipped.left) * (clipped.bottom - clipped.top) : 0;
}

// Rank only positions that fit the current viewport. Try a shorter scrollable
// result before overlapping the selection, even if the document continues below.
export function choosePosition(area, anchor, width, height, occupied = [], fixed = null, trigger = false) {
  const { left, right, top, bottom } = area;
  const { bounds: box, edge, column } = anchor;
  width = Math.min(width, right - left);
  height = Math.min(height, bottom - top);
  let best;
  let score = Infinity;
  function test(x, y, h = height, priority = 0) {
    x = clamp(x, left, right - width);
    y = clamp(y, top, bottom - h);
    const rect = { left: x, top: y, right: x + width, bottom: y + h };
    const distance = fixed ? Math.abs(x - fixed.x) + Math.abs(y - fixed.y) : 0;
    const covered = occupied.reduce((sum, item) => sum + overlap(rect, item), 0);
    const cost = (fixed ? 0 : overlap(rect, box) * 5) + covered * 3 +
      (height - h) * 6 + priority + distance;
    if (cost < score) {
      best = rect;
      score = cost;
    }
  }
  if (fixed) {
    test(fixed.x, fixed.y);
  } else if (trigger) {
    // Keep the action near the end of a long drag, in either direction.
    const x = anchor.backward ? edge.left : Math.max(edge.left, edge.right - width);
    test(x, edge.bottom + 6);
    test(x, edge.top - height - 6, height, 1);
    test(edge.right + GAP, edge.top, height, 2);
    test(edge.left - width - GAP, edge.top, height, 3);
  } else {
    const sideY = clamp(box.top, top, bottom - height);
    // A short phrase may end in the middle of a line. Prefer a clear margin.
    if (column) {
      for (const x of [column.right + GAP, column.left - GAP - width]) {
        if (x < left || x + width > right) continue;
        test(x, sideY);
        for (const other of occupied) {
          test(x, other.bottom + GAP);
          test(x, other.top - height - GAP);
        }
        if (score === 0) return best;
      }
    }
    test(box.right + GAP, sideY);
    test(box.left - width - GAP, sideY, height, 1);
    const below = Math.min(height, bottom - box.bottom - GAP);
    const above = Math.min(height, box.top - top - GAP);
    const minimum = Math.min(height, 108);
    if (below >= minimum) test(box.left, box.bottom + GAP, below, 2);
    if (above >= minimum) test(box.left, box.top - GAP - above, above, 3);
    // For nearly full-screen selections, leave as much of the page legible as possible.
    if (score > 1000) {
      for (const x of [right - width, left]) {
        for (const y of [top, bottom - height]) test(x, y, height, 50);
      }
    }
  }
  if (occupied.length && score > 0) {
    const start = best;
    for (const other of occupied) {
      for (const y of [other.bottom + GAP, other.top - GAP - height]) {
        for (const x of [start.left, other.left, right - width, left]) test(x, y, height, 12);
      }
      for (const x of [other.right + GAP, other.left - GAP - width]) {
        for (const y of [start.top, top, bottom - height]) test(x, y, height, 15);
      }
    }
    // Prefer a smaller scrollable card to covering another card's controls.
    if (!trigger && score >= 1000) {
      for (const other of occupied) {
        const below = Math.min(height, bottom - other.bottom - GAP);
        const above = Math.min(height, other.top - top - GAP);
        if (below >= 104) test(start.left, other.bottom + GAP, below, 20);
        if (above >= 104) test(start.left, other.top - GAP - above, above, 20);
      }
    }
  }
  return best;
}
