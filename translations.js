import { API_KEY_SETTING, createTranslator, isTerm, translationIssue } from "./deepseek.js";
import { saveTiming, startTiming } from "./timings.js";
import { createRenderer } from "./math.js";
import { enableGeometry } from "./card-geometry.js";
import { streamPaint } from "./stream-paint.js";
import { makeSourceMark, mountSourceMark } from "./source-mark.js";
import { captureOriginals } from "./math-layout.js";
import { markLineEnds } from "./line-ends.js";
import {
  absolute, capturePin, choosePosition, intersection, locate, marginNote, pageBox, pinAnchor, pinRect,
  measureColumns, readSelection, readingArea, samePassage,
} from "./placement.js";

const SOURCE_COLORS = ["#13a378", "#8760df", "#e18621", "#228ed2", "#dc5781", "#799b24"];

function position(element, rect) {
  element.style.left = `${rect.left}px`;
  element.style.top = `${rect.top}px`;
  element.style.maxHeight = `${rect.bottom - rect.top}px`;
}

async function copyText(text) {
  // Some embedded PDF frames don't expose the asynchronous clipboard API.
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    let copied = false;
    const copy = event => {
      event.preventDefault();
      event.stopImmediatePropagation();
      event.clipboardData.setData("text/plain", text);
      copied = true;
    };
    document.addEventListener("copy", copy, true);
    try {
      document.execCommand("copy");
    } finally {
      document.removeEventListener("copy", copy, true);
    }
    if (!copied) throw new Error("Copy failed");
  }
}

export function enableTranslations({ eventBus, pdfViewer }) {
  eventBus.on("textlayerrendered", markLineEnds);
  const container = document.querySelector("#viewerContainer");
  const viewer = document.querySelector("#viewer");
  const toolbar = document.querySelector("#toolbarContainer");
  const trigger = document.querySelector("#pdfsel-trigger");
  const template = document.querySelector("#pdfsel-card");
  const cards = new Set();
  let translate = createTranslator();
  // "current" is the unpinned result. "active" can also be a pinned result.
  let current = null;
  let active = null;
  let picked = null;
  let endpoints = null;
  let selecting = null;
  let pendingFrame = 0;
  let nextZ = 100;
  let focus;
  eventBus.on("pdfselpagefocus", next => {
    focus = next;
    for (const card of cards) card.expandedFor = null;
    schedule();
  });

  function activate(card) {
    if (card?.note && !card.note.hidden) {
      card.expandedFor = focus?.block;
      schedule();
    }
    if (active === card) return;
    if (card) card.panel.style.zIndex = ++nextZ;
    for (const item of [active, card]) {
      if (!item) continue;
      item.panel.classList.toggle("is-active", item === card);
      for (const { svg } of item.marks) svg.classList.toggle("is-active", item === card);
    }
    active = card;
    schedule();
  }

  // PDF.js replaces the canvas wrapper when a page is evicted and rendered
  // again. Reattach the same marks, without writing to its annotation storage.
  function mountMarks(card, pageNumber) {
    const angle = pdfViewer.pagesRotation - card.selection.rotation;
    for (const mark of card.marks) {
      if (!pageNumber || pageNumber === mark.number) mountSourceMark(mark, pdfViewer, angle);
    }
  }

  function sourceAt(event) {
    if (!cards.size) return null;
    const layer = event.target.closest(".textLayer");
    if (!layer || pdfViewer.annotationEditorMode > 0 || event.target.closest("a, button, .editToolbar")) return null;
    const page = Number(layer.closest(".page")?.dataset.pageNumber);
    const point = new DOMPoint(event.clientX, event.clientY);
    let match = null;
    for (const card of cards) {
      const path = card.marks.find(mark => mark.number === page)?.path;
      const matrix = path?.getScreenCTM();
      if (!matrix || !path.isPointInFill(point.matrixTransform(matrix.inverse()))) continue;
      if (!match || Number(card.panel.style.zIndex) > Number(match.panel.style.zIndex)) match = card;
    }
    return match;
  }

  function sourceColor(selection) {
    // Prefer different colours on the same page, even after a long reading session.
    const pages = new Set(selection.pages.map(page => page.number));
    const used = new Set(), nearby = new Set();
    for (const card of cards) {
      used.add(card.color);
      if (card.selection.pages.some(part => pages.has(part.number))) nearby.add(card.color);
    }
    return SOURCE_COLORS.find(color => !used.has(color)) ??
      SOURCE_COLORS.find(color => !nearby.has(color)) ?? SOURCE_COLORS[cards.size % SOURCE_COLORS.length];
  }

  function updateStacks(visible) {
    // Keep disjoint cards independent if resizing causes two others to overlap.
    const groups = [];
    for (const item of visible) {
      const { card, rect } = item;
      card.stack = null;
      item.covered = false;
      // Keep the group while the switch (14px inset, 5px top padding)
      // is still reachable. Minor clipping should not reveal covered cards.
      if (card.dragging || item.clipped.top - rect.top > 13 || item.clipped.left - rect.left > 22 ||
          item.clipped.right - rect.left < 50 || item.clipped.bottom - rect.top < 25) continue;
      const group = [item];
      for (let i = groups.length - 1; i >= 0; i--) {
        if (!groups[i].some(other => {
          const common = intersection(item.clipped, other.clipped);
          return common && common.right - common.left > 60 && common.bottom - common.top > 32;
        })) continue;
        group.unshift(...groups.splice(i, 1)[0]);
      }
      groups.push(group);
    }
    for (const group of groups) {
      if (group.length < 2) continue;
      const stack = group.map(item => item.card);
      const front = stack.reduce((a, b) => Number(a.panel.style.zIndex) > Number(b.panel.style.zIndex) ? a : b);
      for (const [index, item] of group.entries()) {
        const { card } = item;
        card.stack = stack;
        const label = `${index + 1}/${stack.length}`;
        if (card.next.textContent !== label) card.next.textContent = label;
        item.covered = card !== front;
      }
    }
    for (const { card, covered } of visible) {
      const visibility = covered ? "hidden" : "visible";
      if (card.panel.style.visibility !== visibility) card.panel.style.visibility = visibility;
      if (card.next.hidden === !!card.stack) card.next.hidden = !card.stack;
    }
  }

  function showNote(card, rect) {
    if (!card.note) {
      const note = card.note = document.createElement("button");
      note.type = "button";
      note.className = "pdfsel-ui pdfsel-float pdfsel-pin-note";
      note.style.setProperty("--pdfsel-source", card.color);
      const label = document.createElement("span");
      note.append(card.pin.querySelector("svg").cloneNode(true), label);
      note.addEventListener("click", event => {
        activate(card);
        if (!event.detail) requestAnimationFrame(() => card.pin.focus({ preventScroll: true }));
      });
      document.body.append(note);
    }
    const { note } = card;
    const first = card.panel.classList.contains("is-term") && card.translation.split("\n")[0];
    const text = (first || card.selection.text).replace(/\s+/g, " ").slice(0, 55);
    if (note.lastChild.textContent !== text) {
      note.lastChild.textContent = text;
      note.title = "展开固定译文 · " + text;
      note.setAttribute("aria-label", note.title);
    }
    note.hidden = false;
    note.style.width = rect.right - rect.left + "px";
    note.lastChild.hidden = rect.right - rect.left < 80;
    position(note, rect);
  }

  function placeTrigger(area, occupied) {
    const target = locate(picked, pdfViewer, area, true);
    if (!target.visible) {
      trigger.hidden = true;
      return;
    }
    const width = Math.min(66, area.right - area.left);
    const height = Math.min(34, area.bottom - area.top);
    trigger.style.width = `${width}px`;
    position(trigger, choosePosition(area, target, width, height, occupied, null, true));
    trigger.style.visibility = "visible";
    if (trigger.hidden) trigger.hidden = false;
  }

  function place() {
    pendingFrame = 0;
    if (!cards.size && !picked) return;
    const area = readingArea(container, toolbar);
    const width = Math.max(1, area.right - area.left);
    const height = Math.max(1, area.bottom - area.top);
    const occupied = [], visible = [], hidden = [], nearby = [], folded = [];
    const page = focus && pdfViewer.getPageView(focus.number - 1)?.div;
    const box = page?.isConnected && pageBox(page);
    const rotation = box && pdfViewer.pagesRotation + focus.rotation;
    const target = box && intersection(absolute(focus.block.bounds, box, rotation), area);
    function prepare(card) {
      const w = Math.min(card.size?.width ?? 352, width);
      const limit = Math.min(height, card.size?.height ?? card.autoLimit ?? 380);
      let anchor;
      if (card.pinPoint) {
        // Even at the document's bottom, the tallest possible rectangle
        // contains every shorter one. Distant pins need no card DOM reads.
        anchor = pinAnchor(pdfViewer, card.pinPoint, w, area, container);
        if (!anchor || !intersection(pinRect(anchor, w, limit), area)) {
          hidden.push(card);
          return;
        }
      }
      nearby.push({ card, w, limit, anchor });
    }
    // Only the floating card needs to avoid the existing pins.
    for (const card of cards) if (card !== current) prepare(card);
    if (current) prepare(current);
    // Batch size writes before measuring any content.
    for (const { card, w, limit } of nearby) {
      card.panel.style.width = `${w}px`;
      card.panel.style.height = card.size ? `${limit}px` : "";
    }
    for (const { card, w, limit, anchor } of nearby) {
      const { header, result, message, size } = card;
      const h = size ? limit : Math.min(limit, header.offsetHeight + result.scrollHeight + message.scrollHeight + 2);
      const held = !card.dragging && card.held;
      const fixed = held || card.manual;
      const available = held ? Math.min(h, Math.max(94, area.bottom - held.y)) : h;
      const rect = anchor
        ? pinRect(anchor, w, h)
        : choosePosition(area, locate(card.selection, pdfViewer, area), w, available, fixed ? [] : occupied, fixed);
      const clipped = rect && intersection(rect, area);
      if (!clipped) {
        hidden.push(card);
        continue;
      }
      if (target && anchor && !card.dragging && !held && card.expandedFor !== focus.block &&
          card.pinPoint.number === focus.number && intersection(target, clipped) &&
          focus.block.lines.some(line => intersection(absolute(line, box, rotation), clipped))) {
        const source = locate(card.selection, pdfViewer, area);
        const note = marginNote(area, target, source.column, source.bounds.top - 6, occupied);
        if (note) {
          occupied.push(note);
          folded.push({ card, rect, note });
          continue;
        }
      }
      occupied.push(clipped);
      visible.push({ card, rect, clipped });
    }

    if (picked && !selecting) placeTrigger(area, occupied);
    for (const card of hidden) {
      if (card.note) card.note.hidden = true;
      card.occupied = null;
      card.stack = null;
      if (card.panel.style.visibility !== "hidden") card.panel.style.visibility = "hidden";
    }
    for (const { card, rect, note } of folded) {
      card.stack = null;
      card.occupied = note;
      position(card.panel, rect);
      card.panel.style.visibility = "hidden";
      showNote(card, note);
    }
    for (const { card, rect, clipped } of visible) {
      if (card.note) card.note.hidden = true;
      card.occupied = clipped;
      const { panel, pinPoint } = card;
      position(panel, rect);
      // Clip a moving card at the reading area's edges, especially the toolbar.
      panel.style.clipPath = pinPoint && (rect.top < area.top || rect.left < area.left ||
          rect.bottom > area.bottom || rect.right > area.right)
        ? `inset(${clipped.top - rect.top}px ${rect.right - clipped.right}px ${rect.bottom - clipped.bottom}px ${clipped.left - rect.left}px)`
        : "";
    }
    updateStacks(visible);
  }

  function schedule() {
    if (!pendingFrame && (picked || cards.size)) pendingFrame = requestAnimationFrame(place);
  }

  function hideTrigger() {
    picked = null;
    endpoints = null;
    if (!trigger.hidden) trigger.hidden = true;
  }

  function updateSelection() {
    if (selecting || current || !pdfViewer.pdfDocument) return;
    const selection = document.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed || pdfViewer.annotationEditorMode > 0) {
      hideTrigger();
      return;
    }
    // The same drag can finish with both pointerup and selectionchange.
    // Save the endpoints, not the live Range that Chromium may mutate.
    const { anchorNode, anchorOffset, focusNode, focusOffset } = selection;
    if (endpoints && endpoints.anchorNode === anchorNode && endpoints.anchorOffset === anchorOffset &&
        endpoints.focusNode === focusNode && endpoints.focusOffset === focusOffset) return;
    picked = readSelection(pdfViewer, viewer);
    if (!picked) {
      hideTrigger();
      return;
    }
    endpoints = { anchorNode, anchorOffset, focusNode, focusOffset };
    // Pin geometry is already known. Showing a small button shouldn't force
    // every open card to remeasure its contents, or wait a second frame.
    placeTrigger(readingArea(container, toolbar), [...cards].map(c => c.occupied).filter(Boolean));
  }

  function remove(card) {
    if (!card || !cards.delete(card)) return;
    if (active === card) active = null;
    for (const { svg } of card.marks) svg.remove();
    if (current === card) current = null;
    card.stack = null;
    card.request?.abort();
    clearTimeout(card.feedback);
    card.note?.remove();
    card.panel.remove();
    schedule();
  }

  function pin(card, value) {
    if (value) {
      const area = readingArea(container, toolbar);
      const anchor = locate(card.selection, pdfViewer, area);
      const number = anchor.pageNumber ?? card.selection.pages[0].number;
      const rect = card.panel.getBoundingClientRect();
      // If the user pins a floating result after scrolling away, return it to
      // the original passage instead of attaching it to an unrelated page.
      const top = anchor.visible ? rect.top : anchor.bounds.top;
      card.pinPoint = capturePin(pdfViewer, number, { left: rect.left, right: rect.right, top });
      if (!card.pinPoint) return;
      // A result pinned mid-stream can grow until the original viewport edge.
      // Subsequent scrolling should move the whole card without resizing it.
      if (!card.size && anchor.visible) {
        card.autoLimit = Math.min(380, Math.max(rect.height, area.bottom - rect.top));
      }
      if (current === card) current = null;
    } else {
      if (current && current !== card) pin(current, true);
      card.pinPoint = null;
      card.autoLimit = null;
      current = card;
      hideTrigger();
    }
    card.manual = null;
    card.panel.classList.toggle("is-pinned", value);
    card.pin.setAttribute("aria-pressed", String(value));
    card.pin.title = value ? "取消固定" : "固定到原文";
    card.pin.setAttribute("aria-label", card.pin.title);
    schedule();
  }

  function feedback(card, text, temporary = false) {
    clearTimeout(card.feedback);
    card.message.textContent = text;
    card.message.hidden = !text;
    if (temporary) card.feedback = setTimeout(() => feedback(card, card.warning), 1400);
    schedule();
  }

  async function run(card, refresh = false, timing = startTiming()) {
    if (card.request) return;
    const { panel, result, retry, copy, selection } = card;
    const request = card.request = new AbortController();
    const { signal } = request;
    const previous = card.translation;
    feedback(card, "");
    retry.disabled = copy.disabled = true;
    const render = createRenderer(result, card.originals);
    if (refresh) result.scrollTop = 0;
    result.setAttribute("aria-busy", "true");
    panel.classList.add("is-loading");
    let success = false, shared = false, suspect = false;
    let marksQueued = false;
    function queueMarks() {
      if (marksQueued || refresh) return;
      marksQueued = true;
      requestAnimationFrame(() => {
        if (!cards.has(card)) return;
        card.marks = selection.pages.map(part => makeSourceMark(part, card.color));
        for (const { svg } of card.marks) svg.classList.toggle("is-active", active === card);
        mountMarks(card);
      });
    }
    const paint = streamPaint((value, final) => {
      if (signal.aborted) return;
      const state = render(value, final);
      if (state.visible) timing.write();
      schedule();
      return state;
    });
    try {
      const update = partial => {
        if (signal.aborted) return;
        if (paint.latest === undefined) timing.receive();
        paint.update(partial);
      };
      card.translation = await translate(selection.text, signal, update, refresh, (sent, joined) => {
        shared = joined;
        timing.request(sent);
        queueMarks();
      }, () => { suspect = true; }, selection.layout);
      if (signal.aborted) return;
      const { broken } = paint.update(card.translation, true);
      card.warning = [
        suspect && "译文可能遗漏数值或文献引用，请核对原文。",
        broken && "部分公式未能完整排版，请核对原式。",
      ].filter(Boolean).join(" ");
      if (card.warning) feedback(card, card.warning);
      success = true;
    } catch (error) {
      if (signal.aborted) return;
      const { message, settings } = translationIssue(error);
      createRenderer(result, card.originals)(previous || paint.latest || "", true);
      feedback(card, previous ? `已保留上次译文。${message}` : message);
      if (settings) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = settings;
        button.addEventListener("click", () => void chrome.runtime.openOptionsPage());
        card.message.append(button);
      }
    } finally {
      paint.cancel();
      if (!signal.aborted) {
        const row = timing.finish(success, refresh);
        queueMarks(); // cache hit or local validation error, no fetch
        card.request = null;
        panel.classList.remove("is-loading");
        result.setAttribute("aria-busy", "false");
        retry.disabled = false;
        copy.disabled = !card.translation;
        schedule();
        if (!shared) void saveTiming(row);
      }
    }
  }

  function open(selection) {
    if (!selection) return;
    const timing = startTiming();
    hideTrigger();
    const existing = [...cards].find(card => samePassage(card.selection, selection) &&
      (card.panel.style.visibility === "visible" || card.stack || card.note && !card.note.hidden));
    if (existing) {
      pdfViewer.clearSelection();
      activate(existing);
      return;
    }
    remove(current);
    const color = sourceColor(selection);
    const panel = template.content.firstElementChild.cloneNode(true);
    const button = action => panel.querySelector(`[data-action="${action}"]`);
    panel.style.visibility = "hidden";
    panel.style.setProperty("--pdfsel-source", color);
    const card = {
      color, marks: [],
      selection, panel, pinPoint: null, manual: null, size: null, request: null, translation: "",
      header: panel.querySelector("header"), result: panel.querySelector(".pdfsel-result"),
      message: panel.querySelector(".pdfsel-message"), close: button("close"),
      pin: button("pin"), retry: button("retry"), copy: button("copy"),
      next: panel.querySelector(".pdfsel-switch"),
    };
    // Start storage lookup before DOM setup. The fetch callback queues the
    // source mark only after the browser has accepted the network request.
    card.originals = [];
    card.result.addEventListener("toggle", schedule, true);
    void run(card, false, timing);
    measureColumns(selection, pdfViewer);
    card.originals.push(...captureOriginals(selection, pdfViewer));
    pdfViewer.clearSelection();
    const term = !selection.layout && isTerm(selection.text);
    const heading = panel.querySelector("h2");
    heading.textContent = term ? selection.text.replaceAll("-", "\u2011") : "选区译文";
    heading.title = selection.text.slice(0, 160);
    panel.classList.toggle("is-term", term);
    const raise = () => activate(card);
    panel.addEventListener("pointerdown", raise, true);
    panel.addEventListener("focusin", raise);
    card.next.addEventListener("click", () => {
      const { stack } = card;
      if (!stack) return;
      const nextCard = stack[(stack.indexOf(card) + 1) % stack.length];
      activate(nextCard);
      requestAnimationFrame(() => nextCard.next.focus({ preventScroll: true }));
    });
    card.close.addEventListener("click", () => {
      remove(card);
      container.focus({ preventScroll: true });
    });
    card.pin.addEventListener("click", () => pin(card, !card.pinPoint));
    card.retry.addEventListener("click", () => void run(card, true));
    card.copy.addEventListener("click", async () => {
      if (card.copy.hasAttribute("aria-busy")) return;
      const text = card.translation;
      card.copy.setAttribute("aria-busy", "true");
      let message;
      try {
        await copyText(text);
        message = "已复制译文";
      } catch {
        message = "复制失败，请手动选中译文复制。";
      }
      card.copy.removeAttribute("aria-busy");
      if (cards.has(card) && !card.request && card.translation === text) feedback(card, message, true);
    });
    enableGeometry(card, {
      pdfViewer, schedule, getArea: () => readingArea(container, toolbar), isCurrent: () => card === current,
    });
    current = card;
    cards.add(card);
    document.body.append(panel);
    activate(card);
    requestAnimationFrame(() => {
      if (active === card && current === card) card.close.focus({ preventScroll: true });
    });
  }

  document.addEventListener("pointerdown", event => {
    if (event.button !== 0 || event.target.closest(".pdfsel-float, .pdfsel-page-badge")) return;
    // Leave zoom, sidebar controls and scrollbars available during translation.
    if (!viewer.contains(event.target)) {
      activate(null);
      return;
    }
    const source = sourceAt(event);
    activate(null);
    // Dragging from inside an existing selection otherwise starts a native
    // text drag. Leave modifier-based selection and PDF editing untouched.
    const plain = event.pointerType === "mouse" && !event.shiftKey && !event.ctrlKey && !event.metaKey &&
      !event.altKey && pdfViewer.annotationEditorMode <= 0 &&
      !event.target.closest("a, button, .editToolbar, .grab-to-pan-grab, .pdfPresentationMode");
    const start = plain && event.target.closest(".textLayer span[dir]");
    if (start && !document.getSelection()?.isCollapsed) {
      pdfViewer.clearSelection();
    }
    selecting = { source, start, x: event.clientX, y: event.clientY };
    hideTrigger();
    if (current !== source) remove(current);
  }, true);
  document.addEventListener("pointerup", event => {
    if (!selecting || event.button !== 0) return;
    const { source, start, x, y } = selecting;
    selecting = null;
    const selection = document.getSelection();
    const moved = Math.hypot(event.clientX - x, event.clientY - y) >= 5;
    // A fractional glyph boundary can make Chromium move a collapsed caret
    // all the way across the drag. Only recover a failed text-to-text drag.
    if (start?.isConnected && moved && selection?.isCollapsed && pdfViewer.annotationEditorMode <= 0 &&
        event.target.closest(".textLayer span[dir]")?.contains(selection.focusNode)) {
      const from = document.caretPositionFromPoint(x, y);
      if (from && start.contains(from.offsetNode)) {
        selection.setBaseAndExtent(from.offsetNode, from.offset, selection.focusNode, selection.focusOffset);
      }
    }
    if (selection && !selection.isCollapsed) {
      remove(current);
    } else if (source && cards.has(source) && !moved) {
      activate(source);
    }
    updateSelection();
  }, true);
  document.addEventListener("pointercancel", () => selecting = null, true);
  window.addEventListener("blur", () => selecting = null);
  document.addEventListener("selectionchange", updateSelection);
  trigger.addEventListener("pointerdown", event => event.preventDefault());
  trigger.addEventListener("click", () => open(picked));
  document.addEventListener("keydown", event => {
    // PDF.js normally maps the browser's Save shortcut to a download.
    if (event.metaKey !== event.ctrlKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === "s") {
      event.preventDefault();
      event.stopImmediatePropagation();
      pdfViewer._layerProperties.annotationEditorUIManager?.endCurrentEditing();
      return;
    }
    if (event.target.closest?.(".pdfsel-detail")) return;
    if (event.key === "Escape" && (current || picked)) {
      event.preventDefault();
      event.stopPropagation();
      hideTrigger();
      remove(current);
      container.focus({ preventScroll: true });
    } else if (event.key === "Escape" && active) {
      activate(null);
    } else if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey &&
               event.code === "KeyT" && !event.repeat && !current) {
      const selection = picked ?? readSelection(pdfViewer, viewer);
      if (selection) {
        event.preventDefault();
        open(selection);
      }
    }
  }, true);

  container.addEventListener("scroll", schedule, { passive: true });
  window.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("resize", schedule);
  window.visualViewport?.addEventListener("scroll", schedule);
  const observer = new ResizeObserver(schedule);
  for (const element of [viewer, container, toolbar, ...document.querySelectorAll(".sidebar")]) {
    observer.observe(element);
  }
  for (const event of ["scalechanging", "rotationchanging", "sidebarviewchanged", "updateviewarea"]) {
    eventBus.on(event, schedule);
  }
  eventBus.on("pagerender", ({ pageNumber }) => {
    for (const card of cards) mountMarks(card, pageNumber);
  });
  eventBus.on("rotationchanging", () => {
    for (const card of cards) mountMarks(card);
  });
  eventBus.on("pagesdestroy", () => {
    focus = null;
    selecting = null;
    hideTrigger();
    for (const card of cards) remove(card);
    translate = createTranslator();
  });
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && API_KEY_SETTING in changes) translate = createTranslator();
  });
}
