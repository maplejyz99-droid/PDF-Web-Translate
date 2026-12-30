import test from "node:test";
import assert from "node:assert/strict";
import {
  capturePin, choosePosition, intersection, locate, measureColumns, measurePassage, pinAnchor, pinRect,
  projectPin, resizeRect, samePassage, marginNote,
} from "../placement.js";

const area = { left: 8, right: 1352, top: 40, bottom: 812 };
const bounds = { left: 341, right: 944, top: 468, bottom: 621 };
const edge = { ...bounds, top: 595 };
const anchor = { bounds, edge };

test("margin pins stay clear of text and other pins, even at either viewport edge", () => {
  const occupied = [];
  for (const y of [468, 468, 468, -40, 1100]) {
    const note = marginNote(area, bounds, bounds, y, occupied);
    inside(area, note);
    assert.equal(intersection(note, bounds), null);
    assert.ok(!occupied.some(r => intersection(note, r)));
    assert.equal(note.right - note.left, 136);
    occupied.push(note);
  }
  const wide = { ...bounds, left: 50, right: 1314 };
  const icon = marginNote(area, wide, wide, 480, []);
  assert.equal(icon.right - icon.left, 28);
  assert.equal(intersection(icon, wide), null);
  assert.equal(marginNote(area, area, area, 20, []), null);
});

function inside(view, rect) {
  assert.ok(rect.left >= view.left && rect.right <= view.right);
  assert.ok(rect.top >= view.top && rect.bottom <= view.bottom);
}

test("mark only selected fragments, keeping gaps and partial first and last lines", () => {
  const page = { left: 10, top: 30, right: 210, bottom: 430 };
  const rects = [
    { left: 90, top: 70, right: 190, bottom: 90 },
    { left: 30, top: 90, right: 95, bottom: 110 },
    { left: 120, top: 90, right: 190, bottom: 110 },
    { left: 30, top: 110, right: 70, bottom: 130 },
  ];
  const passage = measurePassage(rects, page, false);
  assert.deepEqual(passage.lines, [
    { left: 0.4, top: 0.1, right: 0.9, bottom: 0.15 },
    { left: 0.1, top: 0.15, right: 0.425, bottom: 0.2 },
    { left: 0.55, top: 0.15, right: 0.9, bottom: 0.2 },
    { left: 0.1, top: 0.2, right: 0.3, bottom: 0.25 },
  ]);
  assert.deepEqual(passage.bounds, { left: 0.1, top: 0.1, right: 0.9, bottom: 0.25 });
  assert.deepEqual(passage.edge, passage.lines.at(-1));
  const reversed = measurePassage(rects, page, true);
  assert.deepEqual(reversed.lines, passage.lines);
  assert.deepEqual(reversed.edge, passage.lines[0]);
});

test("source marks clip to the paper and ignore zero-width and missing fragments", () => {
  const page = { left: 0, top: 0, right: 100, bottom: 100 };
  const outside = [
    { left: 5, top: 30, right: 5, bottom: 45 },
    { left: 10, top: 112, right: 90, bottom: 145 },
  ];
  assert.equal(measurePassage(outside, page), null);
  const clipped = measurePassage([...outside, { left: -2, top: 90, right: 54, bottom: 102 }], page);
  assert.deepEqual(clipped.lines, [{ left: 0, top: 0.9, right: 0.54, bottom: 1 }]);
});

test("identical words belong to distinct places even when their translation is cached", () => {
  const bounds = { left: 0.3, top: 0.1, right: 0.5, bottom: 0.14 };
  const a = { text: "Muon", rotation: 0, pages: [{ number: 1, bounds }] };
  assert.ok(samePassage(a, a));
  assert.equal(samePassage(a, { ...a, pages: [{ number: 2, bounds }] }), false);
  assert.equal(samePassage(a, { ...a, pages: [{ number: 1, bounds: { ...bounds, top: 0.2, bottom: 0.24 } }] }), false);
  const rotated = { ...a, rotation: 90, pages: [
    { number: 1, bounds: { left: 0.86, top: 0.3, right: 0.9, bottom: 0.5 } },
  ] };
  assert.ok(samePassage(a, rotated));
  const b = { ...a, pages: [...a.pages, { number: 2, bounds }] };
  assert.ok(samePassage(b, { ...b, pages: b.pages.toReversed() }));
  assert.equal(samePassage(a, b), false);
});

test("align with the side margin on wide screens and clear the entire paragraph on narrow screens", () => {
  const right = choosePosition(area, anchor, 352, 277);
  assert.ok(right.left > bounds.right);
  const small = { ...area, right: 932 };
  const block = { ...bounds, left: 131, right: 732 };
  const above = choosePosition(small, { bounds: block, edge }, 352, 277);
  inside(small, above);
  assert.ok(above.bottom < bounds.top);
});

test("a second translation uses the remaining margin", () => {
  const a = { ...anchor, column: bounds };
  const first = choosePosition(area, a, 352, 126);
  const second = choosePosition(area, a, 352, 126, [first]);
  inside(area, second);
  assert.equal(first.left, second.left);
  assert.ok(second.top > first.bottom || second.bottom < first.top);
});

test("the translation button stays by the end of a drag in both directions", () => {
  const forward = choosePosition(area, anchor, 66, 34, [], null, true);
  const reverse = choosePosition(area, { ...anchor, backward: true }, 66, 34, [], null, true);
  assert.equal(forward.right, edge.right);
  assert.equal(reverse.left, edge.left);
  for (const rect of [forward, reverse]) {
    inside(area, rect);
    assert.equal(intersection(rect, bounds), null);
  }
});

test("cross-page button tracks the focus page while a new card stays with the start page", () => {
  const box = { left: 0.3, top: 0.35, right: 0.7, bottom: 0.42 };
  const pages = [1, 2].map(number => ({ number, bounds: box, edge: box, column: box }));
  const viewer = {
    pagesRotation: 0,
    getPageView: index => ({ div: {
      isConnected: true, clientLeft: 0, clientTop: 0, clientWidth: 450, clientHeight: 310,
      getBoundingClientRect: () => ({ left: 180, top: 50 + index * 322 }),
    } }),
  };
  for (const backward of [true, false]) {
    const selection = { rotation: 0, pages: backward ? pages.toReversed() : pages, backward };
    assert.equal(locate(selection, viewer, area, true).pageNumber, backward ? 1 : 2);
    assert.equal(locate(selection, viewer, area).pageNumber, backward ? 2 : 1);
  }
});

test("card margins are sampled once per text layer and invalidate on rotation or replacement", () => {
  const { viewer, page } = paper();
  let reads = 0;
  const span = { getBoundingClientRect() {
    reads++;
    return { left: 360, top: 150, right: 760, bottom: 190, width: 400, height: 40 };
  } };
  const layer = { firstChild: span, querySelectorAll: () => Array(800).fill(span) };
  page.querySelector = () => layer;
  const part = { number: 1, bounds: { left: 0.35, top: 0.4, right: 0.8, bottom: 0.45 } };
  const read = () => measureColumns({ pages: [part] }, viewer);
  read();
  assert.deepEqual(part.column, { left: 0.2, top: 0.1, right: 0.8, bottom: 0.45 });
  read();
  assert.equal(reads, 200);
  viewer.pagesRotation = 90;
  read();
  assert.equal(reads, 400);
  layer.firstChild = {};
  read();
  assert.equal(reads, 600);
});

test("never use off-screen space below a PDF, even when dragged or adjacent to a pinned card", () => {
  for (const w of [230, 360, 795, 1312]) {
    for (const h of [106, 308, 510, 736]) {
      const view = { left: 10, top: 50, right: 10 + w, bottom: 50 + h };
      for (const y of [-2300, 80, 190, 570, 9200]) {
        const line = { ...edge, top: y, bottom: y + 23 };
        const a = { bounds: line, edge: line };
        const fixed = choosePosition(view, a, 352, 380, [], { x: 910, y });
        inside(view, fixed);
        inside(view, choosePosition(view, a, 352, 380, [fixed]));
        inside(view, choosePosition(view, a, 66, 34, [fixed], null, true));
      }
    }
  }
});

test("reproject saved page coordinates on rotation, scroll and zoom without text nodes", () => {
  const box = { left: 0.25, right: 0.75, top: 0.1, bottom: 0.2 };
  const selection = { rotation: 0, pages: [{ number: 1, bounds: box, edge: box, column: box }] };
  let y = 50;
  const div = { isConnected: true, clientLeft: 0, clientTop: 0, clientWidth: 400, clientHeight: 600,
    getBoundingClientRect: () => ({ left: 100, top: y }) };
  const viewer = { pagesRotation: 0, getPageView: () => ({ div }) };
  assert.equal(locate(selection, viewer, area).bounds.top, 110);
  y = -900;
  assert.equal(locate(selection, viewer, area).visible, false);
  y = 50;
  div.clientHeight = 1200;
  assert.equal(locate(selection, viewer, area).bounds.top, 170);
  viewer.pagesRotation = 90;
  assert.equal(locate(selection, viewer, area).bounds.left, 420);
});

function paper() {
  const port = {
    scrollLeft: 0, scrollTop: 0, clientWidth: 1360, clientHeight: 780,
    scrollWidth: 2000, scrollHeight: 40000,
  };
  const page = {
    isConnected: true, clientLeft: 0, clientTop: 0, clientWidth: 800, clientHeight: 1000,
    getBoundingClientRect: () => ({ left: 200 - port.scrollLeft, top: 50 - port.scrollTop }),
  };
  const viewer = { pagesRotation: 0, getPageView: index => index === 0 ? { div: page } : null };
  return { viewer, port, page };
}

test("a pin follows the paper in both directions and returns after scrolling far away", () => {
  const { viewer, port, page } = paper();
  const rect = { left: 740, top: 250, right: 1092, bottom: 550 };
  const point = capturePin(viewer, 1, rect);
  const read = () => projectPin(viewer, point, 352, 300, area, port);
  assert.deepEqual(read(), rect);
  port.scrollTop = 85;
  port.scrollLeft = 112;
  assert.equal(read().top, 165);
  assert.equal(read().left, 628);
  port.scrollTop = 300;
  assert.equal(read().top, -50);
  assert.equal(intersection(read(), area).top, area.top);
  port.scrollTop = 12300;
  assert.equal(intersection(read(), area), null);
  page.isConnected = false;
  assert.equal(read(), null);
  port.scrollLeft = port.scrollTop = 0;
  page.isConnected = true;
  assert.deepEqual(read(), rect);
});

test("pinned left and right margins keep their inner edge on zoom", () => {
  const { viewer, port, page } = paper();
  const left = capturePin(viewer, 1, { left: 40, right: 400, top: 300 });
  const right = capturePin(viewer, 1, { left: 800, right: 1160, top: 300 });
  page.clientWidth = 1200;
  page.clientHeight = 1500;
  const a = projectPin(viewer, left, 360, 200, area, port);
  const b = projectPin(viewer, right, 360, 200, area, port);
  assert.equal(a.top, 425);
  assert.equal(a.right, 500);
  assert.equal(b.left, 1100);
  viewer.pagesRotation = 90;
  assert.equal(projectPin(viewer, left, 360, 200, area, port).right, 1100);
});

test("a maximum-height pin bounds all visible results, including dragged pins near the last page", () => {
  const { viewer, port } = paper();
  const end = port.scrollHeight - port.clientHeight;
  for (const top of [90, 850, 5000, end + 850]) {
    const pin = capturePin(viewer, 1, { left: 100, right: 452, top });
    for (port.scrollTop of [0, 200, 5000, end - 75, end]) {
      const anchor = pinAnchor(viewer, pin, 352, area, port);
      const large = pinRect(anchor, 352, 380);
      for (const h of [90, 158, 300, 380]) {
        const small = pinRect(anchor, 352, h);
        assert.ok(large.top <= small.top && large.bottom >= small.bottom);
        if (intersection(small, area)) assert.ok(intersection(large, area));
      }
    }
    port.scrollTop = 0;
  }
});

test("resize from each edge and corner keeps the opposite edge stable", () => {
  const rect = { left: 300, top: 200, right: 652, bottom: 480 };
  for (const edge of ["n", "s", "e", "w", "nw", "ne", "sw", "se"]) {
    const actual = resizeRect(rect, edge, 40, 60, area);
    assert.equal(actual.left, edge.includes("w") ? 340 : 300);
    assert.equal(actual.right, edge.includes("e") ? 692 : 652);
    assert.equal(actual.top, edge.includes("n") ? 260 : 200);
    assert.equal(actual.bottom, edge.includes("s") ? 540 : 480);
  }
  assert.deepEqual(resizeRect(rect, "nw", -800, -900, area), { ...rect, left: 8, top: 40 });
  assert.deepEqual(resizeRect(rect, "se", 2000, 2100, area), { ...rect, right: 1352, bottom: 812 });
  const small = resizeRect(rect, "se", -1000, -1000, area);
  assert.ok(small.right - small.left >= 220);
  assert.ok(small.bottom - small.top >= 90);
});

test("resizing and dragging update only one pin and do not redefine its original page", () => {
  const { viewer, port } = paper();
  const rect = { left: 400, top: 310, right: 752, bottom: 615 };
  const a = capturePin(viewer, 1, rect);
  const enlarged = resizeRect(rect, "se", 90, 110, area);
  const b = capturePin(viewer, 1, enlarged);
  port.scrollTop = 80;
  const old = projectPin(viewer, a, 352, 305, area, port);
  const updated = projectPin(viewer, b, 442, 415, area, port);
  assert.equal(old.left, updated.left);
  assert.equal(old.top, updated.top);
  assert.equal(updated.bottom - old.bottom, 110);
  assert.equal(updated.right - old.right, 90);
  assert.equal(capturePin(viewer, 2, rect), null);
});
