const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const MIN_PAPER = 512, MIN_PANEL = 272;

export function splitSize(room, preferred) {
  const max = Math.max(MIN_PANEL, room - MIN_PAPER);
  const width = clamp(preferred ?? Math.min(460, Math.round(room * .34)), MIN_PANEL, max);
  return { stacked: room < MIN_PAPER + MIN_PANEL, min: MIN_PANEL, max, width };
}

// Resize the scroll port, leaving the PDF.js toolbar and annotation layers intact.
// PDF.js refits the current zoom preset on resize, preserving manual zoom.
export function splitView(panel, { eventBus, pdfViewer, viewsManager }, onSettled) {
  const root = panel.parentElement;
  const divider = panel.querySelector("#pdfsel-page-divider");
  const fit = panel.querySelector("#pdfsel-page-fit");
  let fitting;
  fit.addEventListener("click", () => {
    fitting = pdfViewer.currentPageNumber;
    pdfViewer.currentScaleValue = "page-width";
  });
  let preferred, start, frame, settle, restoreOutline = false, resizing = false;
  function fitOutline() {
    // An outline hidden for reading should not pop back in on a 1px resize.
    if (panel.hidden && restoreOutline) {
      restoreOutline = false;
      viewsManager.open();
    } else if (!panel.hidden && viewsManager?.isOpen &&
        root.clientWidth - viewsManager.width < MIN_PAPER + MIN_PANEL) {
      restoreOutline = true;
      viewsManager.close();
    }
  }
  viewsManager?.toggleButton.addEventListener("click", () => { restoreOutline = false; });
  function resize() {
    if (panel.hidden) return;
    // PDF.js overlays its outline at 840px and below.
    const sidebar = viewsManager?.isOpen && root.clientWidth > 840 ? viewsManager.width || 0 : 0;
    const { stacked, min, max, width } = splitSize(root.clientWidth - sidebar, preferred);
    root.classList.toggle("pdfsel-stacked", stacked);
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
      settle = requestAnimationFrame(() => {
        resizing = false;
        if (panel.hidden) return;
        const container = pdfViewer.container;
        fit.hidden = !(Number(pdfViewer.currentScaleValue) > 0 &&
          container.scrollWidth > container.clientWidth + 2);
        onSettled(fitting);
        fitting = undefined;
      });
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
    resizing = true;
    preferred = Math.round(start.width + start.x - event.clientX);
    resize();
  });
  divider.addEventListener("lostpointercapture", () => {
    start = null;
    if (!root.classList.contains("pdfsel-stacked")) preferred = panel.offsetWidth;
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
    if (!open) {
      fitting = undefined;
      root.classList.remove("pdfsel-stacked");
      fit.hidden = true;
      resizing = false;
      cancelAnimationFrame(settle);
    }
    fitOutline();
    resize();
    refit();
  }
  return { onResize, show, get resizing() { return resizing || !!start; } };
}
