// An anchor describes a point inside a paragraph and where it was in the
// reading pane. It survives line wrapping, preview zoom and partial streams.
const clamp = (n, max) => Math.max(0, Math.min(n, max));

export function restoredTop(anchor, top, height, viewport) {
  const target = top + anchor.fraction * height - anchor.at * viewport;
  if (anchor.manual) return target;
  // Keep the selected paragraph fully visible when it fits, otherwise show
  // its beginning. A short placeholder can become taller than the viewport.
  const margin = Math.min(14, Math.max(0, (viewport - height) / 2));
  return Math.min(top - margin, Math.max(target, top + height + margin - viewport));
}

export function readingPosition(list, resizing = () => false) {
  let rows = [], anchor, written = 0;
  const layout = new ResizeObserver(restore);
  function coordinates(row) {
    const box = row.getBoundingClientRect();
    return { top: box.top - list.getBoundingClientRect().top + list.scrollTop, height: box.height };
  }

  function restore() {
    const item = rows[anchor?.id - 1];
    if (!item || !list.clientHeight) return;
    const { top, height } = coordinates(item.row);
    const y = anchor.start ? 0 : restoredTop(anchor, top, height, list.clientHeight);
    const next = clamp(y, list.scrollHeight - list.clientHeight);
    if (Math.abs(list.scrollTop - next) > .5) list.scrollTop = next;
    written = list.scrollTop;
  }

  function select(id, clicked = false) {
    const { top, height } = coordinates(rows[id - 1].row);
    const offset = top - list.scrollTop;
    const visible = offset >= 0 && offset + height <= list.clientHeight;
    anchor = { id, fraction: 0, at: visible ? offset / list.clientHeight : .12 };
    if (clicked && !visible && height > list.clientHeight) remember();
    else restore();
  }

  // When the user scrolls just the translation, track the first visible
  // row instead of pulling them back to the selected English paragraph.
  function remember() {
    if (!rows.length || !list.clientHeight) return;
    const y = list.getBoundingClientRect().top;
    let low = 0, high = rows.length - 1;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (rows[mid].row.getBoundingClientRect().bottom <= y) low = mid + 1;
      else high = mid;
    }
    const box = rows[low].row.getBoundingClientRect();
    const fraction = clamp((y - box.top) / box.height, 1);
    anchor = { id: low + 1, manual: true, start: list.scrollTop === 0,
      fraction, at: Math.max(0, box.top - y) / list.clientHeight };
    written = list.scrollTop;
  }
  function save() {
    // Chromium clamps scrollTop when a wider column becomes shorter, even
    // with overflow-anchor disabled. Don't treat this as a new reading point.
    if (!resizing() && Math.abs(written - list.scrollTop) > .5) remember();
    return anchor;
  }
  list.addEventListener("scroll", save, { passive: true });
  return {
    select, save, restore,
    attach(items, saved) {
      rows = items;
      anchor = saved;
      layout.observe(list);
      for (const { row } of rows) layout.observe(row);
      if (anchor) restore();
      else written = list.scrollTop = 0;
    },
    detach() {
      layout.disconnect();
      rows = [];
      anchor = null;
    },
  };
}
