import { enableTranslations } from "./translations.js";
import { enablePageReader } from "./page-reader.js";
import { enableAnnotations } from "./annotations.js";
import { parseArxivPdfUrl } from "./pdf-source.js";
import { reviewLoad } from "./review-load.js";

const nativeButton = document.querySelector("#pdfsel-native");
const emptyState = document.querySelector("#pdfsel-empty");
const loading = document.querySelector("#pdfsel-loading");
const loadMessage = document.querySelector("#pdfsel-load-message");

document.querySelector("#pdfsel-settings").addEventListener("click", () => {
  void chrome.runtime.openOptionsPage();
});

document.querySelector("#pdfsel-open-file").addEventListener("click", () => {
  document.querySelector("#fileInput")?.click();
});

function showEditorValues(group, eventBus) {
  for (const slider of group.querySelectorAll(".editorParamsToolbar input[type=range]")) {
    const value = document.createElement("span");
    value.className = "pdfsel-tool-value";
    value.setAttribute("aria-hidden", "true");
    slider.after(value);
    const update = () => {
      const text = slider.id === "editorInkOpacity" ? Math.round(slider.valueAsNumber * 100) + "%" : slider.value;
      if (value.textContent !== text) value.textContent = text;
    };
    slider.addEventListener("input", update);
    // PDF.js sets input.value directly when selecting an existing mark.
    eventBus.on("annotationeditorparamschanged", update);
    update();
  }
}

function enableEditorMenus(eventBus) {
  const toolbar = document.querySelector("#toolbarContainer");
  const group = toolbar.querySelector("#editorModeButtons");
  showEditorValues(group, eventBus);
  if (!matchMedia("(hover: hover)").matches) return;

  const menus = group.querySelectorAll(".editorParamsToolbar.doorHangerRight:not(#signaturePropertiesPanel)");
  const items = Array.from(menus, menu => {
    const tool = menu.parentElement;
    const button = tool.querySelector(":scope > .toolbarButton");
    // Image/signature insertion requires the corresponding PDF.js editing mode.
    const needsMode = menu.classList.contains("menu");
    const available = () => !button.disabled && (!needsMode || button.classList.contains("toggled"));
    return { tool, button, menu, available };
  });
  let current = null;
  let source;
  let timer;
  // The browser's color picker lives outside the toolbar. Hiding its
  // input while it is open also destroys the picker.
  const pickingColor = () => current?.menu.querySelector('input[type="color"]:open');

  // PDF.js owns .toggled, and resets all menus on mode changes. Reapply
  // the single preview independently from the selected annotation tool.
  function sync() {
    for (const item of items) {
      const { button, menu } = item;
      const open = current === item && item.available();
      button.setAttribute("aria-pressed", button.classList.contains("toggled"));
      button.setAttribute("aria-expanded", open);
      menu.classList.toggle("hidden", !open);
    }
  }

  function show(item, via) {
    if (current !== item && pickingColor()) return;
    clearTimeout(timer);
    source = via;
    if (current === item) return;
    current = item;
    sync();
  }
  const dismiss = () => show(null);
  function closeAfterLeave() {
    // Cancel can close the native popup without firing change or blur.
    if (pickingColor()) timer = setTimeout(closeAfterLeave, 150);
    else dismiss();
  }
  const otherMenuOpen = () => document.querySelector("#secondaryToolbar:not(.hidden), #pdfsel-page-menu:popover-open");

  for (const item of items) {
    const { tool, button } = item;
    tool.addEventListener("pointerenter", event => {
      if (event.pointerType === "touch" || event.buttons || (current !== item && pickingColor())) return;
      clearTimeout(timer);
      if (!item.available() || otherMenuOpen()) return dismiss();
      if (current === item) return;
      // Ignore brief passes over neighbours on the way to a control.
      timer = setTimeout(() => show(item, "pointer"), current ? 65 : 100);
    });
    tool.addEventListener("pointerleave", event => {
      if (event.pointerType === "touch") return;
      clearTimeout(timer);
      if (current && source === "pointer") timer = setTimeout(closeAfterLeave, 110);
    });
    // Capture before PDF.js toggles the tool. Never wait for hover on a click.
    button.addEventListener("click", event => {
      if (!event.isTrusted) return;
      if (button.classList.contains("toggled")) return dismiss();
      show(item, event.detail === 0 && !event.pointerType ? "keyboard" : "pointer");
    }, true);
    tool.addEventListener("focusin", event => {
      if (!event.target.matches(":focus-visible")) return;
      if (item.available() && !otherMenuOpen()) show(item, "keyboard");
      else dismiss();
    });
    tool.addEventListener("focusout", event => {
      if (current === item && source === "keyboard" && !tool.contains(event.relatedTarget)) dismiss();
    });
  }

  // A diagonal path to the leftmost swatch can brush the translation
  // button. Allow the normal leave delay there, but close at print/save.
  toolbar.addEventListener("pointerover", event => {
    if (event.target.closest("#printButton, #downloadButton, #secondaryToolbarToggleButton")) dismiss();
  });
  toolbar.addEventListener("focusin", event => {
    if (!group.contains(event.target)) dismiss();
  });
  document.addEventListener("pointerdown", event => {
    // A slider clicked after tabbing into the panel should close on exit too.
    if (!group.contains(event.target)) dismiss();
    else if (current?.tool.contains(event.target)) source = "pointer";
  }, true);
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || pickingColor()) return;
    clearTimeout(timer);
    if (!current || current.menu.classList.contains("hidden")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (current.menu.contains(document.activeElement)) current.button.focus({ preventScroll: true });
    dismiss();
  }, true);
  document.querySelector("#pdfsel-page-menu").addEventListener("beforetoggle", dismiss);
  eventBus.on("annotationeditormodechanged", sync);
  sync();
}

function showLoadMessage(message) {
  loading.hidden = true;
  loadMessage.textContent = message;
  emptyState.hidden = false;
}

async function openInNativeReader() {
  try {
    await chrome.mimeHandler.abortAndFallbackToNativeHandler();
  } catch {
    showLoadMessage("无法切换阅读器。你可以在扩展设置中关闭 PDF 接管，再重新打开链接。");
  }
}

nativeButton.addEventListener("click", () => void openInNativeReader());

function prepareReviewWorker() {
  // Compile PDF.js in parallel with the download. If preloading is unavailable,
  // leave worker creation to the viewer's normal document-open path.
  try {
    const { GlobalWorkerOptions, PDFWorker } = window.pdfjsLib;
    GlobalWorkerOptions.workerSrc = window.PDFViewerApplicationOptions.get("workerSrc");
    const worker = new PDFWorker();
    worker.promise.catch(() => {}); // The download can fail before PDF.js takes over.
    return worker;
  } catch {
    return undefined;
  }
}

async function openReview(application, openBytes) {
  const { source, controller, bytes } = reviewLoad;
  const copy = document.querySelector("#pdfsel-copy-source");
  const forum = document.querySelector("#pdfsel-review-forum");
  const forumUrl = new URL(source);
  forumUrl.pathname = "/forum";
  forumUrl.hash = "";
  forum.href = forumUrl.href;
  const failed = () => {
    if (controller.signal.aborted) return;
    showLoadMessage("无法打开 PDF。请到论文详情页确认访问权限后重试，或打开已下载的文件。");
    forum.hidden = false;
  };
  application.eventBus.on("documenterror", failed, { signal: controller.signal });
  application.eventBus.on("fileinputchange", () => {
    controller.abort();
    forum.hidden = copy.hidden = emptyState.hidden = loading.hidden = true;
    application.eventBus.on("documenterror", () => showLoadMessage("无法读取本地文件，请重新选择 PDF。"));
  }, { once: true });
  let worker = prepareReviewWorker();
  try {
    const data = await bytes;
    controller.signal.throwIfAborted();
    if (!data) throw new Error("OpenReview PDF unavailable");
    application.initialBookmark = source.hash.slice(1);
    application.setTitleUsingUrl(source.href);
    const opening = openBytes(data, worker);
    // PDF.js 6.5 treats an external worker as shared. Ours belongs only to this
    // task and must be destroyed with its transport on close or file change.
    if (worker && application.pdfLoadingTask) {
      application.pdfLoadingTask._worker = worker;
      worker = null;
    }
    await opening;
    if (controller.signal.aborted) return;
    copy.hidden = false;
    copy.addEventListener("click", async () => {
      const url = new URL(source);
      url.hash = "page=" + application.page;
      try {
        await navigator.clipboard.writeText(url.href);
        copy.textContent = "原文链接已复制";
      } catch {
        copy.textContent = "复制失败，请重试";
      }
      setTimeout(() => { copy.textContent = "复制原文链接"; }, 1600);
    }, { signal: controller.signal });
  } catch {
    worker?.destroy();
    if (emptyState.hidden) failed();
  }
}

async function openDocument(application, openBytes) {
  if (reviewLoad) return openReview(application, openBytes);
  const params = new URL(location.href).searchParams;
  const source = parseArxivPdfUrl(params.get("source"));
  if (source) {
    try {
      application.initialBookmark = source.hash.slice(1);
      await application.open({ url: source.href });
    } catch {
      showLoadMessage("无法读取这份 arXiv PDF。请重新打开链接，或选择已下载的 PDF。");
    }
    return;
  }

  let stream;
  try {
    stream = await chrome.mimeHandler?.getStreamInfo();
  } catch {
    // Opening the viewer directly is also the entry point for a local file.
  }
  if (!stream) {
    showLoadMessage("选择一份 PDF，然后划选正文里的文字。");
    return;
  }

  nativeButton.hidden = false;
  try {
    const response = await fetch(stream.streamUrl);
    if (!response.ok) throw new Error("PDF stream unavailable");
    const bytes = new Uint8Array(await response.arrayBuffer());
    const originalUrl = URL.parse(stream.originalUrl);
    if (originalUrl) {
      application.initialBookmark = originalUrl.hash.slice(1);
      application.setTitleUsingUrl(originalUrl.href);
    }
    await openBytes(bytes);
  } catch {
    await openInNativeReader();
  }
}

document.addEventListener("webviewerloaded", () => {
  const application = window.PDFViewerApplication;
  window.PDFViewerApplicationOptions.set("defaultUrl", "");
  window.PDFViewerApplicationOptions.set("enableScripting", false);
  // Chromium already paints the live selection. Avoid rebuilding a second
  // page-size SVG clip path on every mouse move.
  window.PDFViewerApplicationOptions.set("enableSelectionRendering", false);
  void enablePageReader(application);
  void application.initializedPromise.then(() => {
    enableEditorMenus(application.eventBus);
    enableTranslations(application);
    const openBytes = enableAnnotations(application);
    application.eventBus.on("pagesinit", () => {
      loading.hidden = emptyState.hidden = true;
    });
    return openDocument(application, openBytes);
  });
}, { once: true });
