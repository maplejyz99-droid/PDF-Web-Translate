import { enableTranslations } from "./translations.js";
import { enablePageReader } from "./page-reader.js";
import { enableAnnotations } from "./annotations.js";
import { parseArxivPdfUrl } from "./pdf-source.js";
import { reviewLoad } from "./review-load.js";

const toolbar = document.querySelector("#toolbarContainer");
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

function enableEditorHoverMenus(eventBus) {
  if (!matchMedia("(hover: hover)").matches) return;

  for (const menu of toolbar.querySelectorAll(".toolbarButtonWithContainer > .editorParamsToolbar.doorHangerRight")) {
    const tool = menu.parentElement;
    const button = tool.querySelector(":scope > .toolbarButton");
    const requiresActiveTool = menu.classList.contains("menu");
    let hovered = false;
    let keyboardFocus = false;
    let touch = false;
    let hideTimer;

    function updateMenu() {
      const active = button.classList.contains("toggled");
      const wantsMenu = touch ? active : hovered || keyboardFocus;
      const open = !button.disabled && wantsMenu && (active || !requiresActiveTool);
      button.setAttribute("aria-pressed", active);
      button.setAttribute("aria-expanded", open);
      menu.classList.toggle("hidden", !open);
    }

    tool.addEventListener("pointerenter", (event) => {
      if (event.pointerType === "touch") return;
      clearTimeout(hideTimer);
      touch = false;
      hovered = true;
      updateMenu();
    });
    tool.addEventListener("pointerleave", () => {
      clearTimeout(hideTimer);
      // Give the pointer time to cross the gap between the button and menu.
      hideTimer = setTimeout(() => {
        hovered = false;
        updateMenu();
      }, 140);
    });
    tool.addEventListener("pointerdown", (event) => {
      touch = event.pointerType === "touch";
      keyboardFocus = false;
    }, true);

    button.addEventListener("focus", () => {
      keyboardFocus = button.matches(":focus-visible");
      if (keyboardFocus) touch = false;
      updateMenu();
    });
    tool.addEventListener("focusout", (event) => {
      if (tool.contains(event.relatedTarget)) return;
      keyboardFocus = false;
      updateMenu();
    });
    tool.addEventListener("keydown", (event) => {
      if (event.key !== "Escape" || menu.classList.contains("hidden")) return;
      event.preventDefault();
      event.stopPropagation();
      button.focus({ preventScroll: true });
      hovered = false;
      keyboardFocus = false;
      touch = false;
      updateMenu();
    });

    // PDF.js updates the selected tool first. Keep its menu state independent.
    eventBus.on("annotationeditormodechanged", updateMenu);
    updateMenu();
  }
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
    enableEditorHoverMenus(application.eventBus);
    enableTranslations(application);
    const openBytes = enableAnnotations(application);
    application.eventBus.on("pagesinit", () => {
      loading.hidden = emptyState.hidden = true;
    });
    return openDocument(application, openBytes);
  });
}, { once: true });
