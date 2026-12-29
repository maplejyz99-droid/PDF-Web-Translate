import { API_KEY_SETTING } from "./deepseek.js";
import { missingReference } from "./academic.js";
import { createRenderer } from "./math.js";
import { absolute, pageBox } from "./placement.js";
import { makeSourceMark } from "./translations.js";
import { extractPage, translatePage } from "./page-translation.js";
import { isOriginal } from "./page-layout.js";
import { originalRow, renderOriginals } from "./page-originals.js";

const control = id => document.getElementById("pdfsel-page" + (id ? "-" + id : ""));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

// Resize the scroll port, leaving the PDF.js toolbar and annotation layers intact.
// PDF.js refits the current zoom preset on resize, preserving manual zoom.
function splitView(panel, { eventBus, pdfViewer, viewsManager }) {
  const root = panel.parentElement;
  const divider = control("divider");
  const narrow = matchMedia("(max-width: 1050px)");
  let preferred, start, frame, settle, restoreOutline = false, resizing = false;
  function fitOutline() {
    if (!panel.hidden && narrow.matches) {
      if (viewsManager?.isOpen) {
        viewsManager.close();
        restoreOutline = true;
      }
    } else if (restoreOutline) {
      restoreOutline = false;
      viewsManager.open();
    }
  }
  viewsManager?.toggleButton.addEventListener("click", () => { restoreOutline = false; });
  function resize() {
    if (panel.hidden) return;
    const sidebar = viewsManager?.isOpen && root.clientWidth > 840 ? viewsManager.width || 0 : 0;
    const room = root.clientWidth - sidebar;
    const max = Math.max(250, room - 320), min = Math.min(280, max);
    const width = clamp(preferred ?? Math.min(460, Math.round(room * .34)), min, max);
    root.style.setProperty("--pdfsel-width", width + "px");
    for (const [name, value] of Object.entries({ min, max, now: width })) {
      divider.setAttribute("aria-value" + name, value);
    }
  }
  // A sidebar animation and PDF zoom can each cause a second scroll even
  // when the reader hasn't moved. Follow only genuine reading scrolls.
  function settling() {
    if (panel.hidden) return;
    resizing = true;
    cancelAnimationFrame(settle);
    settle = requestAnimationFrame(() => {
      settle = requestAnimationFrame(() => { resizing = false; });
    });
  }
  eventBus.on("scalechanging", settling);
  function refit() {
    const number = pdfViewer.currentPageNumber;
    settling();
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(() => {
      const keepPage = pdfViewer.currentPageNumber === number;
      eventBus.dispatch("resize", { source: window });
      // When a whole page fits after shrinking, PDF.js can nominate the
      // next page even though the user hasn't scrolled.
      if (keepPage && number && number !== pdfViewer.currentPageNumber && pdfViewer.getPageView(number - 1)) {
        pdfViewer.currentPageNumber = number;
      }
    });
  }
  divider.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    event.preventDefault();
    start = { x: event.clientX, width: panel.offsetWidth };
    divider.setPointerCapture(event.pointerId);
  });
  divider.addEventListener("pointermove", event => {
    if (!start || !divider.hasPointerCapture(event.pointerId)) return;
    preferred = Math.round(start.width + start.x - event.clientX);
    resize();
  });
  divider.addEventListener("lostpointercapture", () => {
    start = null;
    preferred = panel.offsetWidth;
    refit();
  });
  divider.addEventListener("keydown", event => {
    if (event.key === "Enter") preferred = undefined;
    else if (event.key === "ArrowLeft") preferred = panel.offsetWidth + 24;
    else if (event.key === "ArrowRight") preferred = panel.offsetWidth - 24;
    else return;
    event.preventDefault();
    resize();
    refit();
  });
  function onResize() {
    if (panel.hidden) return;
    fitOutline();
    resize();
    refit();
  }
  eventBus.on("sidebarviewchanged", () => {
    if (!panel.hidden) { resize(); refit(); }
  });
  function show(open) {
    if (open === !panel.hidden) return;
    panel.hidden = !open;
    root.classList.toggle("pdfsel-reading", open);
    fitOutline();
    resize();
    refit();
  }
  return { onResize, show, get resizing() { return resizing; } };
}

function createRow(block, page) {
  const row = document.createElement("div"), body = document.createElement("div");
  row.className = "pdfsel-paragraph";
  row.dataset.seq = String(block.id).padStart(2, "0");
  row.dataset.kind = block.kind;
  row.append(body);
  if (isOriginal(block)) return originalRow(block, row, body, page);
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  const render = createRenderer(body);
  function update() {
    if (block.value) {
      const { broken } = render(block.value, block.done);
      if (block.done && (broken || missingReference(block.text, block.value))) {
        const note = document.createElement("small");
        note.textContent = broken ? "公式排版可能不完整，点击核对原文" : "数值或引用可能不完整，点击核对原文";
        row.append(note);
      }
    }
  }
  update();
  return { row, update };
}

export async function enablePageReader(application) {
  // Register before PDF.js fits the page to the old sidebar width on resize.
  let split;
  window.addEventListener("resize", () => split?.onResize());
  await application.initializedPromise;
  const { eventBus, pdfViewer } = application;
  const container = document.getElementById("viewerContainer");
  const panel = control(), toggle = control("toggle"), list = control("list");
  const title = control("title"), status = control("status"), back = control("return");
  const action = control("action"), note = control("note");
  split = splitView(panel, application);
  const cache = new Map();
  let entry, controller, rows = [], mark, followFrame, ignoreScroll = false, cancelPaint;

  // PDF.js clears foreign children on page reset. Reuse the same button
  // when the page is painted again, including while the pane is closed.
  function mountBadge(job) {
    if (!job?.complete) return;
    const paper = pdfViewer.getPageView(job.number - 1)?.div;
    if (!paper || job.badge?.parentNode === paper) return;
    if (!job.badge) {
      const badge = document.createElement("button");
      badge.type = "button";
      badge.className = "pdfsel-page-badge";
      badge.textContent = "已译";
      badge.title = "查看第 " + job.number + " 页译文";
      badge.setAttribute("aria-label", badge.title);
      badge.addEventListener("click", event => {
        event.stopPropagation();
        if (cache.get(job.number) !== job) return;
        if (pdfViewer.currentPageNumber !== job.number) pdfViewer.currentPageNumber = job.number;
        if (entry !== job || panel.hidden) openPage(job.number);
        else if (job.active) activate(job.active, true);
      });
      job.badge = badge;
    }
    paper.append(job.badge);
  }

  function header() {
    const number = pdfViewer.currentPageNumber;
    const same = !panel.hidden && number === entry?.number;
    const cached = cache.get(number);
    const label = same ? "收起译文" : !cached ? "翻译此页" : cached.complete ? "查看译文" :
      cached.error ? "查看进度" : cached === entry && controller ? "翻译中" : "查看原文";
    toggle.querySelector("span").textContent = label;
    toggle.title = label + "（第 " + number + " 页）";
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("aria-expanded", !panel.hidden);
    if (!entry) {
      title.textContent = status.textContent = note.textContent = back.textContent = "";
      return;
    }
    title.textContent = "第 " + entry.number + " 页译文";
    back.hidden = same;
    back.textContent = "原文已到第 " + number + " 页 · 返回第 " + entry.number + " 页";
    list.setAttribute("aria-busy", !!controller);
    progress();
    action.hidden = !controller && (!same || !entry.error);
    action.textContent = controller ? "停止" : "重试";
    note.hidden = !entry.error;
    note.textContent = entry.error || "";
  }

  function progress() {
    status.textContent = entry.total ? entry.finished + " / " + entry.total + " 段" :
      controller ? "提取中" : entry.blocks.length ? "原文" : "";
  }

  function page() {
    return pdfViewer.getPageView(entry.number - 1)?.div;
  }

  function rotation() {
    return pdfViewer.pagesRotation + entry.rotation;
  }

  function mount() {
    if (!mark || panel.hidden) return;
    const wrapper = page()?.querySelector(".canvasWrapper");
    mark.path.setAttribute("transform", "rotate(" + rotation() + " .5 .5)");
    if (wrapper && mark.svg.parentNode !== wrapper) wrapper.append(mark.svg);
  }

  function activate(block, reveal) {
    if (!block || panel.hidden) return;
    const row = rows[block.id - 1].row;
    if (entry.active !== block || !mark) {
      if (entry.active) rows[entry.active.id - 1].row.removeAttribute("aria-current");
      mark?.svg.remove();
      entry.active = block;
      row.setAttribute("aria-current", "true");
      mark = makeSourceMark({ number: entry.number, lines: block.lines }, "#14a579");
      mark.svg.classList.add("pdfsel-page-mark");
      mount();
    }
    if (reveal) {
      const item = row.getBoundingClientRect(), bounds = list.getBoundingClientRect();
      if (item.top < bounds.top || item.bottom > bounds.bottom) {
        list.scrollTop += item.top - bounds.top - Math.min(40, list.clientHeight * .12);
      }
    }
  }

  function locate(block) {
    if (!block) return;
    // Keep the requested paragraph selected across this programmatic scroll.
    ignoreScroll = true;
    if (pdfViewer.currentPageNumber !== entry.number || !page()?.isConnected) {
      pdfViewer.currentPageNumber = entry.number;
    }
    activate(block, false);
    const box = pageBox(page()), rect = absolute(block.bounds, box, rotation());
    const port = container.getBoundingClientRect();
    const top = Math.max(box.top, Math.min(rect.top - container.clientHeight * .22,
      box.bottom - container.clientHeight));
    container.scrollTop += top - port.top;
    if (rect.left < port.left || rect.right > port.right) {
      container.scrollLeft += rect.left - port.left - Math.max(12, (container.clientWidth - rect.right + rect.left) / 2);
    }
    requestAnimationFrame(() => requestAnimationFrame(() => { ignoreScroll = false; }));
  }

  function follow(initial = false) {
    followFrame = 0;
    if (!entry?.blocks.length || panel.hidden || ignoreScroll || !initial && split.resizing ||
        entry.number !== pdfViewer.currentPageNumber || !page()?.isConnected) return;
    const box = pageBox(page()), port = container.getBoundingClientRect();
    const y = port.top + port.height * (initial ? .06 : .32);
    let best, distance = Infinity;
    for (const block of entry.blocks) {
      const rect = absolute(block.bounds, box, rotation());
      if (rect.bottom < port.top || rect.top > port.bottom || rect.right < port.left || rect.left > port.right) continue;
      const gap = Math.max(0, rect.top - y, y - rect.bottom);
      // Two columns may cover the same height. Keep the column just clicked.
      const otherColumn = entry.active &&
        (entry.active.bounds.right < block.bounds.left || block.bounds.right < entry.active.bounds.left);
      const score = gap + (otherColumn ? 55 : 0);
      if (score < distance - 1) { best = block; distance = score; }
    }
    if (best && best !== entry.active) activate(best, true);
  }

  container.addEventListener("scroll", () => {
    if (!panel.hidden && !ignoreScroll && !split.resizing && !followFrame) {
      followFrame = requestAnimationFrame(() => follow());
    }
  }, { passive: true });

  container.addEventListener("click", event => {
    if (panel.hidden || !entry?.blocks.length || pdfViewer.annotationEditorMode > 0 ||
        event.button !== 0 || event.detail > 1 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
        !document.getSelection()?.isCollapsed || event.target.closest("a, button, .annotationEditorLayer, .editToolbar, .grab-to-pan-grab") ||
        event.target.closest(".page") !== page()) return;
    const box = pageBox(page());
    const block = entry.blocks.find(b => b.lines.some(line => {
      const r = absolute(line, box, rotation());
      return event.clientX >= r.left && event.clientX <= r.right &&
        event.clientY >= r.top - 1 && event.clientY <= r.bottom + 1;
    }));
    activate(block, true);
  });
  function selectRow(event) {
    if (event.target.closest("button")) return;
    const row = event.target.closest(".pdfsel-paragraph");
    if (!row || !document.getSelection()?.isCollapsed) return;
    locate(entry.blocks[Number(row.dataset.seq) - 1]);
  }
  list.addEventListener("click", selectRow);
  panel.addEventListener("keydown", event => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    event.stopPropagation();
    if (event.key === "Escape") close();
    if (!event.target.closest("button") && event.target.closest(".pdfsel-paragraph") && ["Enter", " "].includes(event.key)) {
      event.preventDefault();
      selectRow(event);
    }
  });
  back.addEventListener("click", () => {
    if (entry.active) locate(entry.active);
    else pdfViewer.currentPageNumber = entry.number;
  });
  for (const type of ["pagerender", "pagerendered", "rotationchanging"]) {
    eventBus.on(type, ({ pageNumber }) => {
      if (mark && (!pageNumber || pageNumber === entry.number)) mount();
      if (pageNumber) mountBadge(cache.get(pageNumber));
      else for (const job of cache.values()) mountBadge(job);
    });
  }

  function releaseRows() {
    cancelAnimationFrame(followFrame);
    followFrame = 0;
    cancelPaint?.();
    cancelPaint = null;
    mark?.svg.remove();
    mark = null;
    rows = [];
    list.replaceChildren();
  }

  function draw() {
    releaseRows();
    header();
    if (panel.hidden || !entry.blocks.length) return;
    rows = entry.blocks.map(block => createRow(block, entry));
    list.replaceChildren(...rows.map(({ row }) => row));
    cancelPaint = renderOriginals(pdfViewer.pdfDocument, entry.number, rows);
    list.scrollTop = entry.offset ?? 0;
    if (entry.active) activate(entry.active, false);
    else follow(true);
  }

  function clearPartial() {
    for (const block of entry.blocks) {
      if (!block.done && block.value) {
        block.value = "";
        rows[block.id - 1]?.row.querySelector("div").replaceChildren();
      }
    }
  }

  function stop() {
    if (!controller) return;
    controller.abort();
    controller = null;
    clearPartial();
    entry.error = "翻译已停止。重试只会发送未完成的段落。";
    header();
  }

  async function run(pdf) {
    controller = new AbortController();
    const { signal } = controller;
    const job = entry;
    entry.error = "";
    header();
    try {
      if (!job.blocks.length) {
        const result = await extractPage(pdf, job.number, signal);
        signal.throwIfAborted();
        Object.assign(job, result);
      }
      draw();
      await translatePage(job.blocks, signal, (block, value, done) => {
        block.value = value;
        block.done = done;
        rows[block.id - 1]?.update();
        if (done) {
          job.finished++;
          progress();
        }
      });
      signal.throwIfAborted();
      job.complete = job.total > 0 && job.finished === job.total;
      mountBadge(job);
    } catch (error) {
      if (signal.aborted) return;
      controller.abort();
      job.error = error.message || "翻译失败，请重试。";
      // Do not leave malformed or incomplete output looking like a translation.
      clearPartial();
    }
    if (controller?.signal === signal) {
      controller = null;
      header();
    }
  }

  function close() {
    entry.offset = list.scrollTop;
    releaseRows();
    split.show(false);
    header();
    toggle.focus({ preventScroll: true });
  }
  control("close").addEventListener("click", close);
  action.addEventListener("click", () => {
    if (controller) stop();
    else if (entry?.error && entry.number === pdfViewer.currentPageNumber) {
      entry.offset = list.scrollTop;
      void run(pdfViewer.pdfDocument);
    }
  });
  // Only this explicit command chooses a new page. Navigation only changes
  // the button and the return link; it must never start another request.
  function openPage(number) {
    const pdf = pdfViewer.pdfDocument;
    if (!pdf) return;
    if (entry && !panel.hidden) entry.offset = list.scrollTop;
    if (entry?.number !== number) stop();
    const cached = cache.get(number);
    entry = cached ?? { number, blocks: [], finished: 0 };
    cache.set(number, entry);
    split.show(true);
    if (cached) draw();
    else {
      releaseRows();
      void run(pdf);
    }
  }
  toggle.addEventListener("click", () => {
    const number = pdfViewer.currentPageNumber;
    if (!panel.hidden && entry?.number === number) close();
    else openPage(number);
  });
  eventBus.on("pagesinit", () => {
    toggle.disabled = false;
    header();
  });
  eventBus.on("pagechanging", header);
  function reset() {
    stop();
    releaseRows();
    for (const job of cache.values()) job.badge?.remove();
    cache.clear();
    entry = null;
    split.show(false);
    header();
  }
  eventBus.on("pagesdestroy", () => {
    toggle.disabled = true;
    reset();
  });
  eventBus.on("pagesedited", ({ type }) => {
    if (!["copy", "cancelCopy", "cleanSavedData"].includes(type)) reset();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && API_KEY_SETTING in changes) reset();
  });
}
