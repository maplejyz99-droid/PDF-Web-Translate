// Only the open pane owns canvases. Rebuild them from the same page on a
// cache hit, independent of the main viewer's zoom, rotation and annotations.
export function originalRow(block, row, body, page) {
  const isTable = block.kind === "table";
  const title = isTable ? "原表" : "原式" + (block.label ? " " + block.label : "");
  const preview = document.createElement("div");
  const label = document.createElement("span");
  const zoom = document.createElement("button");
  row.setAttribute("role", "group");
  body.className = "pdfsel-page-original";
  preview.className = "pdfsel-preview";
  preview.tabIndex = 0;
  preview.setAttribute("role", "button");
  preview.setAttribute("aria-label", "定位到 PDF " + title);
  preview.title = "在左侧定位" + title;
  label.textContent = isTable ? "原表" : block.label || "原式";
  zoom.type = "button";
  zoom.textContent = "放大";
  zoom.disabled = true;
  zoom.setAttribute("aria-pressed", "false");
  zoom.addEventListener("click", () => {
    const enlarged = preview.classList.toggle("enlarged");
    zoom.setAttribute("aria-pressed", String(enlarged));
    zoom.textContent = enlarged ? "缩小" : "放大";
    if (!enlarged) preview.scrollLeft = 0;
  });
  // Reserve the final aspect ratio before restoring the scroll position.
  // Otherwise the list is initially too short to scroll back to its end.
  const { left, right, top, bottom } = block.crop;
  const width = page.width * (right - left), height = page.height * (bottom - top);
  const canvas = document.createElement("canvas");
  canvas.style.aspectRatio = width + " / " + height;
  canvas.style.setProperty("--original-width", Math.ceil(width * 1.65) + "px");
  canvas.style.setProperty("--enlarged-width", Math.ceil(width * 2.5) + "px");
  preview.append(canvas);
  body.append(preview, label, zoom);
  function fallback() {
    preview.replaceChildren("在左侧查看" + title + " ↗");
    zoom.hidden = label.hidden = true;
  }
  return { row, canvas, zoom, fallback, width, height, left, top };
}

export function renderOriginals(pdf, number, rows, list) {
  const originals = rows.filter(r => r.canvas);
  if (!originals.length) return;
  const pending = new Map(originals.map(item => [item.row, item]));
  const queue = new Set();
  let cancelled = false, painting = false, task, page;
  const observer = new IntersectionObserver(entries => {
    for (const { target, isIntersecting } of entries) {
      const item = pending.get(target);
      if (isIntersecting && item) queue.add(item);
      else queue.delete(item);
    }
    if (!painting && !cancelled && queue.size) void paint();
  }, { root: list, rootMargin: "64px 0px" });
  for (const row of pending.keys()) observer.observe(row);

  // Keep the memory budget for the whole pane, even when opening in the middle.
  const area = originals.reduce((sum, item) => sum + item.width * item.height, 0);
  const maxScale = Math.min(4, Math.sqrt(6000000 / area));
  async function paint() {
    painting = true;
    for (const item of queue) {
      if (cancelled) break;
      queue.delete(item);
      pending.delete(item.row);
      observer.unobserve(item.row);
      const { canvas, width, height, left, top } = item;
      const scale = Math.min(maxScale, 2100 / width, 1600 / height);
      if (width <= 0 || height <= 0 || !(scale > 0)) { item.fallback(); continue; }
      try {
        page ??= await pdf.getPage(number);
        if (cancelled) break;
        const viewport = page.getViewport({ scale, rotation: 0 });
        canvas.width = Math.ceil(width * scale);
        canvas.height = Math.ceil(height * scale);
        task = page.render({ canvas, viewport, annotationMode: 0,
          transform: [1, 0, 0, 1, -left * viewport.width, -top * viewport.height] });
        await task.promise;
        if (cancelled) return;
        item.zoom.disabled = false;
      } catch {
        if (!cancelled) item.fallback();
      } finally {
        task = null;
      }
    }
    painting = false;
  }
  return () => {
    cancelled = true;
    observer.disconnect();
    queue.clear();
    task?.cancel();
    for (const { canvas } of originals) canvas.width = 0;
  };
}
