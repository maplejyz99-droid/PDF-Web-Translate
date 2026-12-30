import { API_KEY_SETTING, translationIssue } from "./deepseek.js";
import { missingReference } from "./academic.js";
import { createRenderer } from "./math.js";
import { absolute, pageBox } from "./placement.js";
import { makeSourceMark, mountSourceMark } from "./source-mark.js";
import { streamPaint } from "./stream-paint.js";
import { splitView } from "./page-split.js";
import { readingPosition } from "./page-position.js";
import { pageMenu, paperPosition, restorePaper } from "./page-navigation.js";
import { extractPage, translatePage } from "./page-translation.js";
import { isOriginal } from "./page-layout.js";
import { originalRow, renderOriginals, originalControls } from "./page-originals.js";

const control = id => document.getElementById("pdfsel-page" + (id ? "-" + id : ""));

function createRow(block, page, index) {
  const row = document.createElement("div"), body = document.createElement("div");
  row.className = "pdfsel-paragraph";
  row.dataset.seq = String(block.id).padStart(2, "0");
  row.dataset.kind = block.kind;
  row.append(body);
  if (isOriginal(block)) return originalRow(block, row, body, page);
  row.dataset.index = String(index).padStart(2, "0");
  row.setAttribute("role", "button");
  row.tabIndex = 0;
  const render = createRenderer(body);
  const paint = streamPaint((value, done) => {
    const { broken } = render(value, done);
    if (done && (broken || missingReference(block.text, value))) {
      const note = document.createElement("small");
      note.textContent = broken ? "公式排版可能不完整，点击核对原文" : "数值或引用可能不完整，点击核对原文";
      row.append(note);
    }
  });
  if (block.value) paint.update(block.value, block.done);
  return { row, update: paint.update, cancel: paint.cancel };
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
  const position = readingPosition(list, () => split?.resizing);
  const originals = originalControls(list, container, position);
  const pending = control("pending"), previous = control("back"), sync = control("sync");
  split = splitView(panel, application, reconcile);
  const cache = new Map();
  const { updateMenu, updateProgress } = pageMenu({ menu: control("menu"), history: control("history"), title, cache, jump });
  let origin, jumpFrame, scrollFrame;
  // One job owns the network. The pane can be closed or showing any cached page.
  let entry, running, rows = [], mark, followFrame, ignoreScroll = false, cancelPaint;
  const visibility = new IntersectionObserver(changes => {
    const row = rows[entry?.active?.id - 1]?.row;
    if (!row || panel.hidden || !changes.some(change => change.target === row)) return;
    const box = row.getBoundingClientRect(), port = list.getBoundingClientRect();
    const above = box.bottom <= port.top + 1;
    sync.hidden = !above && box.top < port.bottom - 1;
    if (!sync.hidden) sync.textContent = (above ? "↑ " : "↓ ") + "回到" + rowName(entry.active, row);
  }, { root: list });
  function rowName(block, row) {
    if (block.kind === "formula") return block.label ? "式 " + block.label : "原式";
    if (block.kind === "table") return "原表";
    return "第 " + row.dataset.index + " 段";
  }
  sync.addEventListener("click", () => {
    if (entry?.active) position.select(entry.active.id);
  });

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
      cached.error ? "查看进度" : cached === running?.job ? "翻译中" : "查看原文";
    toggle.querySelector("span").textContent = label;
    toggle.title = label + "（第 " + number + " 页）";
    toggle.setAttribute("aria-label", label);
    toggle.setAttribute("aria-expanded", !panel.hidden);
    const busy = !!running && running.job === entry;
    pending.hidden = !running || busy;
    list.setAttribute("aria-busy", busy);
    updateMenu(!panel.hidden, panel.hidden ? cached : entry, origin?.paper.number);
    previous.hidden = !origin || !same;
    if (!entry) {
      title.textContent = status.textContent = note.textContent = back.textContent = "";
      return;
    }
    title.textContent = "第 " + entry.number + " 页译文";
    back.hidden = same;
    back.textContent = "原文已到第 " + number + " 页 · 返回第 " + entry.number + " 页";
    progress();
    action.hidden = !busy && (!same || !entry.error);
    action.textContent = busy ? "停止" : entry.settings || "重试";
    note.hidden = !entry.error;
    note.textContent = entry.error || "";
  }

  function progress() {
    status.textContent = entry.total ? "已译 " + entry.finished + " / " + entry.total + " 段" :
      running?.job === entry ? "提取中" : entry.blocks.length ? "原文" : "";
    if (running && running.job !== entry) {
      const { number, finished, total } = running.job;
      pending.textContent = "第 " + number + " 页翻译中" + (total ? " · " + finished + "/" + total : "");
    }
  }

  function page() {
    return pdfViewer.getPageView(entry.number - 1)?.div;
  }

  function rotation() {
    return pdfViewer.pagesRotation + entry.rotation;
  }

  function mount() {
    if (!mark || panel.hidden) return;
    mountSourceMark(mark, pdfViewer, rotation());
  }

  function activate(block, reveal) {
    if (!block || panel.hidden) return;
    const row = rows[block.id - 1].row;
    if (entry.active !== block || !mark) {
      if (entry.active) rows[entry.active.id - 1].row.removeAttribute("aria-current");
      mark?.svg.remove();
      entry.active = block;
      row.setAttribute("aria-current", "true");
      visibility.disconnect();
      sync.hidden = true;
      visibility.observe(row);
      mark = makeSourceMark({ number: entry.number, lines: block.lines }, "#14a579");
      mark.svg.classList.add("pdfsel-page-mark");
      mount();
    }
    eventBus.dispatch("pdfselpagefocus", { number: entry.number, block, rotation: entry.rotation });
    if (reveal) position.select(block.id);
  }

  function endScroll() {
    cancelAnimationFrame(scrollFrame);
    scrollFrame = requestAnimationFrame(() => {
      scrollFrame = requestAnimationFrame(() => { ignoreScroll = false; });
    });
  }

  function locate(block, clicked = true) {
    if (!block) return;
    // Keep the requested paragraph selected across this programmatic scroll.
    ignoreScroll = true;
    if (pdfViewer.currentPageNumber !== entry.number || !page()?.isConnected) {
      pdfViewer.currentPageNumber = entry.number;
    }
    activate(block, false);
    if (clicked) position.select(block.id, true);
    const box = pageBox(page()), rect = absolute(block.bounds, box, rotation());
    const port = container.getBoundingClientRect();
    const top = Math.max(box.top, Math.min(rect.top - container.clientHeight * .22,
      box.bottom - container.clientHeight));
    container.scrollTop += top - port.top;
    if (rect.left < port.left || rect.right > port.right) {
      container.scrollLeft += rect.left - port.left - Math.max(12, (container.clientWidth - rect.right + rect.left) / 2);
    }
    entry.paper = paperPosition(pdfViewer);
    endScroll();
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
    if (best && (best !== entry.active || initial)) activate(best, true);
    entry.paper = paperPosition(pdfViewer);
  }

  for (const type of ["wheel", "touchmove", "pointerdown", "keydown"]) {
    container.addEventListener(type, () => {
      if (entry && panel.hidden) entry.moved = true;
    }, { passive: true });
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
    if (block) entry.paper = paperPosition(pdfViewer);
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
    if (event.key === "Escape") {
      event.preventDefault();
      if (!originals.dismiss()) close();
    }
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

  function reconcile(fitting) {
    if (!entry?.blocks.length || panel.hidden || jumpFrame || !page()?.isConnected) return;
    position.restore();
    if (fitting === entry.number && entry.active && entry.number !== pdfViewer.currentPageNumber) {
      locate(entry.active, false);
    }
    if (entry.number !== pdfViewer.currentPageNumber) return;
    if (!entry.active) return follow(true);
    const rect = absolute(entry.active.bounds, pageBox(page()), rotation());
    const port = container.getBoundingClientRect();
    if (rect.bottom <= port.top || rect.top >= port.bottom) {
      // Preserve the user's last explicit choice across reflow. If they
      // navigated away while closed, resume from the newly visible text.
      if (entry.moved) follow(true);
      else locate(entry.active, false);
    }
    entry.moved = false;
  }

  function releaseRows() {
    visibility.disconnect();
    sync.hidden = true;
    originals.reset();
    position.detach();
    for (const item of rows) item.cancel?.();
    cancelAnimationFrame(followFrame);
    followFrame = 0;
    cancelPaint?.();
    cancelPaint = null;
    if (mark) {
      mark.svg.remove();
      eventBus.dispatch("pdfselpagefocus", null);
    }
    mark = null;
    rows = [];
    list.replaceChildren();
  }

  function draw() {
    releaseRows();
    header();
    if (panel.hidden || !entry.blocks.length) return;
    let index = 0;
    rows = entry.blocks.map(block => createRow(block, entry, isOriginal(block) ? 0 : ++index));
    list.replaceChildren(...rows.map(({ row }) => row));
    position.attach(rows, entry.anchor);
    cancelPaint = renderOriginals(pdfViewer.pdfDocument, entry.number, rows, list);
    if (entry.active) activate(entry.active, false);
    else follow(true);
    if (!split.resizing) reconcile();
  }

  function clearPartial(job) {
    for (const block of job.blocks) {
      if (!block.done && block.value) {
        block.value = "";
        if (job !== entry) continue;
        rows[block.id - 1]?.cancel();
        rows[block.id - 1]?.row.querySelector("div").replaceChildren();
      }
    }
  }

  function stop() {
    if (!running) return;
    const { job, controller } = running;
    running = null;
    controller.abort();
    clearPartial(job);
    if (!job.blocks.length) cache.delete(job.number);
    job.error = "翻译已停止。重试只会发送未完成的段落。";
    header();
  }

  async function run(pdf) {
    const controller = new AbortController();
    const { signal } = controller;
    const job = entry;
    running = { job, controller };
    cache.set(job.number, job);
    job.settings = job.error = "";
    header();
    try {
      if (!job.blocks.length) {
        const result = await extractPage(pdf, job.number, signal);
        signal.throwIfAborted();
        Object.assign(job, result);
      }
      if (entry === job) draw();
      else progress();
      await translatePage(job.blocks, signal, (block, value, done) => {
        block.value = value;
        block.done = done;
        if (entry === job) rows[block.id - 1]?.update(value, done);
        if (done) {
          job.finished++;
          updateProgress(job);
          progress();
        }
      });
      signal.throwIfAborted();
      job.complete = job.total > 0 && job.finished === job.total;
      mountBadge(job);
    } catch (error) {
      if (signal.aborted) return;
      controller.abort();
      const issue = translationIssue(error, true);
      if (!job.blocks.length) cache.delete(job.number);
      job.error = issue.message;
      job.settings = issue.settings;
      // Do not leave malformed or incomplete output looking like a translation.
      clearPartial(job);
    }
    if (running?.controller === controller) {
      running = null;
      header();
    }
  }

  function close() {
    remember();
    origin = null;
    cancelJump();
    releaseRows();
    split.show(false);
    header();
    toggle.focus({ preventScroll: true });
  }
  control("close").addEventListener("click", close);
  action.addEventListener("click", () => {
    if (running?.job === entry) stop();
    else if (entry?.settings) void chrome.runtime.openOptionsPage();
    else if (entry?.error && entry.number === pdfViewer.currentPageNumber) {
      entry.anchor = position.save();
      stop();
      void run(pdfViewer.pdfDocument);
    }
  });
  function remember() {
    if (!entry || panel.hidden) return;
    entry.anchor = position.save();
    if (pdfViewer.currentPageNumber === entry.number) entry.paper = paperPosition(pdfViewer);
  }

  function cancelJump() {
    cancelAnimationFrame(jumpFrame);
    cancelAnimationFrame(scrollFrame);
    jumpFrame = 0;
    ignoreScroll = false;
  }

  // Navigation is cache-only, including returns to an untranslated source
  // page. Never call run() or stop() from this path.
  function resume({ job, paper, hidden }) {
    cancelJump();
    ignoreScroll = true;
    split.show(!hidden);
    entry = job;
    // A history visit can update the same cached job as the hidden pane.
    // Only restore the paper position, never roll back the newer reading anchor.
    if (job && !hidden) job.moved = false;
    restorePaper(pdfViewer, paper);
    // PDF.js refits the paper on the next frame when the split changes.
    jumpFrame = requestAnimationFrame(() => {
      jumpFrame = requestAnimationFrame(() => {
        jumpFrame = 0;
        restorePaper(pdfViewer, paper);
        position.restore();
        if (!hidden && entry.number === paper.number) {
          if (!entry.active) {
            ignoreScroll = false;
            follow(true);
          } else {
            reconcile();
          }
        }
        endScroll();
      });
    });
    if (hidden) {
      releaseRows();
      header();
      toggle.focus({ preventScroll: true });
    } else draw();
  }

  function jump(number) {
    const target = cache.get(number);
    if (!target) return;
    const paper = paperPosition(pdfViewer);
    if (entry === target && !panel.hidden && number === paper.number) return;
    remember();
    origin = { paper, job: entry, hidden: panel.hidden };
    const row = !panel.hidden && entry.number === paper.number && rows[entry.active?.id - 1]?.row;
    previous.textContent = "↩ 返回第 " + paper.number + " 页" + (row ? " · " + rowName(entry.active, row) : "");
    resume({ job: target, paper: target.paper ?? { number } });
  }
  previous.addEventListener("click", () => {
    if (!origin) return;
    remember();
    const saved = origin;
    origin = null;
    resume(saved);
  });
  // Only this explicit command chooses a new page. Navigation only changes
  // the button and the return link; it must never start another request.
  function openPage(number) {
    const pdf = pdfViewer.pdfDocument;
    if (!pdf) return;
    remember();
    cancelJump();
    origin = null;
    const cached = cache.get(number);
    if (cached && entry !== cached) cached.moved = true;
    if (!cached) stop();
    entry = cached ?? { number, blocks: [], finished: 0 };
    split.show(true);
    if (cached) draw();
    else {
      releaseRows();
      void run(pdf);
    }
  }
  pending.addEventListener("click", () => {
    if (!running) return;
    pdfViewer.currentPageNumber = running.job.number;
    openPage(running.job.number);
  });
  toggle.addEventListener("click", () => {
    const number = pdfViewer.currentPageNumber;
    if (!panel.hidden && entry?.number === number) close();
    else openPage(number);
  });
  eventBus.on("pagesinit", () => {
    toggle.disabled = false;
    header();
  });
  eventBus.on("pagechanging", () => {
    if (panel.hidden && entry && pdfViewer.currentPageNumber !== entry.number) entry.moved = true;
    header();
  });
  function reset() {
    cancelJump();
    origin = null;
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
