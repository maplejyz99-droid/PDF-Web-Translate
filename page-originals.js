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
  if (!isTable) {
    zoom.title = "单击放大，按住临时看完整原式";
    zoom.setAttribute("aria-description", "按住鼠标或空格键临时看完整原式，松开恢复");
  }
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
  return { row, canvas, zoom, fallback, width, height, left, top, rotation: page.layoutRotation ?? 0 };
}

// Keep the whole equation in the reading area. Prefer a clear band below
// or above its source; a tall formula can use the whole available area.
export function peekBox(port, source, width, height) {
  const usable = Math.max(1, port.width - 24);
  const w = Math.min(usable, Math.max(160, width * .67 + 32),
    Math.max(1, port.height - 54) * width / height + 32);
  const h = Math.min(port.height, (w - 32) * height / width + 26);
  const bottom = port.top + port.height;
  let top = bottom - h - 8;
  if (source && top < source.bottom + 8 && source.top > port.top + h + 16) top = port.top + 8;
  return { left: port.left + (port.width - w) / 2, top: Math.max(port.top, top), width: w };
}

function copyCanvas(canvas) {
  const copy = document.createElement("canvas");
  copy.width = canvas.width;
  copy.height = canvas.height;
  copy.getContext("2d").drawImage(canvas, 0, 0);
  return copy;
}

export function originalControls(list, container, position) {
  let hold, overlay, expanded, suppress, detail;
  function stopHold() {
    if (!hold) return;
    clearTimeout(hold.timer);
    if (overlay) {
      overlay.remove();
      overlay = null;
      hold.button.classList.remove("peeking");
      suppress = hold.button;
    }
    hold = null;
  }
  function peek(button) {
    const canvas = button.parentNode.querySelector("canvas");
    if (!canvas?.width || !canvas.height) return;
    const rect = container.getBoundingClientRect();
    const source = container.querySelector(".pdfsel-page-mark path")?.getBoundingClientRect();
    const box = peekBox(rect, source, canvas.width, canvas.height);
    overlay = document.createElement("div");
    overlay.className = "pdfsel-equation-peek";
    overlay.setAttribute("aria-hidden", "true");
    for (const [key, value] of Object.entries(box)) overlay.style[key] = value + "px";
    overlay.append(copyCanvas(canvas));
    document.body.append(overlay);
    button.classList.add("peeking");
  }
  function begin(event, pointerId) {
    suppress = null;
    const button = event.target.closest(".pdfsel-paragraph[data-kind=formula] button:enabled");
    if (!button || hold) return;
    if (pointerId != null) button.setPointerCapture(pointerId);
    hold = { button, pointerId, timer: setTimeout(() => peek(button), 240) };
  }
  list.addEventListener("pointerdown", event => {
    if (event.button === 0 && event.isPrimary) begin(event, event.pointerId);
  });
  for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) {
    list.addEventListener(type, event => {
      if (hold?.pointerId === event.pointerId) stopHold();
    });
  }
  list.addEventListener("keydown", event => {
    if (event.key === " " && !event.repeat && !event.ctrlKey && !event.altKey && !event.metaKey) begin(event);
    if (event.key === "Enter") suppress = null;
  });
  list.addEventListener("keyup", event => {
    if (event.key === " " && hold && hold.pointerId == null) stopHold();
  });
  list.addEventListener("focusout", event => {
    if (hold?.button === event.target) stopHold();
  });
  list.addEventListener("contextmenu", event => {
    if (hold?.button === event.target) event.preventDefault();
  });
  window.addEventListener("blur", stopHold);
  window.addEventListener("resize", stopHold);

  // In a short stacked layout the inline scroller can be smaller than the
  // table header. Leave the row untouched and use the available window.
  function showDetail(button) {
    const dialog = document.createElement("dialog");
    const title = document.createElement("strong");
    const close = document.createElement("button");
    const scroll = document.createElement("div");
    const canvas = button.parentElement.querySelector("canvas");
    title.textContent = button.parentElement.querySelector("span").textContent;
    dialog.className = "pdfsel-ui pdfsel-detail";
    dialog.setAttribute("aria-label", title.textContent);
    close.type = "button";
    close.textContent = "缩小";
    close.addEventListener("click", () => dialog.close());
    scroll.tabIndex = 0;
    const copy = copyCanvas(canvas);
    copy.style.width = canvas.style.getPropertyValue("--enlarged-width");
    scroll.append(copy);
    dialog.append(title, close, scroll);
    dialog.addEventListener("keydown", event => event.stopPropagation());
    dialog.addEventListener("close", () => {
      if (detail === dialog) detail = null;
      dialog.remove();
    });
    document.body.append(dialog);
    detail = dialog;
    dialog.showModal();
  }

  function zoom(button, on) {
    const preview = button.parentElement.querySelector(".pdfsel-preview");
    preview.classList.toggle("enlarged", on);
    preview.scrollTop = preview.scrollLeft = 0;
    button.setAttribute("aria-pressed", String(on));
    button.textContent = on ? "缩小" : "放大";
    expanded = on ? button : null;
  }
  function toggle(button) {
    const wasOpen = expanded === button;
    if (expanded) zoom(expanded, false);
    if (!wasOpen && list.clientHeight < 200) return showDetail(button);
    if (!wasOpen) zoom(button, true);
    position.select(Number(button.closest(".pdfsel-paragraph").dataset.seq));
  }
  list.addEventListener("click", event => {
    const button = event.target.closest(".pdfsel-page-original button");
    if (!button) return;
    if (suppress !== button) toggle(button);
    suppress = null;
  });
  return {
    dismiss() {
      if (hold) {
        suppress = hold.button;
        stopHold();
        return true;
      }
      if (!expanded) return false;
      toggle(expanded);
      return true;
    },
    reset() {
      stopHold();
      detail?.close();
      expanded = suppress = null;
    },
  };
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
        const viewport = page.getViewport({ scale, rotation: item.rotation });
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
