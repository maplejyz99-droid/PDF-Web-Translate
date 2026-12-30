// A menu entry only refers to the existing in-memory page job. No PDF reads,
// preview canvases or translation requests are needed to build this list.
export function pageSummary(job) {
  const { blocks, active } = job;
  const last = active ? active.id - 1 : 0;
  const heading = blocks.findLast((b, i) => i <= last && b.kind === "heading" && b.value);
  const block = heading || (active?.value && active) || blocks.find(b => b.value);
  if (!block) {
    if (job.error) return "翻译暂停";
    return blocks.length && job.total === 0 ? "原文预览" : "正在翻译…";
  }
  const text = block.value.replace(/\s+/g, " ").replace(/\\[()[\]]/g, "").trim();
  return text.length > 56 ? text.slice(0, 56) + "…" : text;
}

export function pageMenu({ menu, history, title, cache, jump }) {
  const triggers = [history, title];
  let trigger, current, previous;
  const isOpen = () => menu.matches(":popover-open");
  const hide = () => { if (isOpen()) menu.hidePopover(); };
  function render() {
    const pages = [...cache.values()].sort((a, b) => a.number - b.number);
    const label = document.createElement("p");
    label.textContent = history.getAttribute("aria-label") + " · 当前文档";
    const buttons = pages.map(job => {
      const button = document.createElement("button");
      button.type = "button";
      button.dataset.page = job.number;
      const page = document.createElement("strong"), summary = document.createElement("span");
      const status = document.createElement("small");
      page.textContent = "第 " + job.number + " 页";
      summary.textContent = pageSummary(job);
      button.title = summary.textContent;
      if (job === current) button.setAttribute("aria-current", "page");
      if (job.error) status.textContent = "未完成";
      else if (!job.complete && job.total) status.textContent = job.finished + "/" + job.total;
      else if (!job.blocks.length) status.textContent = "提取中";
      else status.textContent = job === current ? "当前" : job.number === previous ? "刚才" : "";
      button.append(page, summary, status);
      return button;
    });
    const focused = menu.contains(document.activeElement) && document.activeElement.dataset.page;
    menu.replaceChildren(label, ...buttons);
    if (focused) buttons.find(b => b.dataset.page === focused)?.focus({ preventScroll: true });
    const rect = trigger.getBoundingClientRect();
    menu.style.left = Math.max(8, Math.min(innerWidth - menu.offsetWidth - 8,
      trigger === history ? rect.right - menu.offsetWidth : rect.left - 6)) + "px";
    const above = rect.top > innerHeight - rect.bottom;
    menu.style.maxHeight = Math.max(72, (above ? rect.top : innerHeight - rect.bottom) - 14) + "px";
    menu.style.top = (above ? rect.top - menu.offsetHeight - 5 : rect.bottom + 5) + "px";
  }
  for (const button of triggers) {
    // Mark the invoker so native light-dismiss doesn't close on pointerup
    // just before the same button's click would reopen the menu.
    button.popoverTargetElement = menu;
    button.addEventListener("click", event => {
      event.preventDefault();
      if (isOpen()) return hide();
      trigger = button;
      menu.showPopover({ source: button });
      button.setAttribute("aria-expanded", "true");
      render();
      const item = menu.querySelector("[aria-current]") || menu.querySelector("button");
      item?.focus({ preventScroll: true });
      item?.scrollIntoView({ block: "nearest" });
    });
  }
  menu.addEventListener("beforetoggle", event => {
    if (event.newState === "closed") trigger?.setAttribute("aria-expanded", "false");
  });
  menu.addEventListener("click", event => {
    const button = event.target.closest("button[data-page]");
    if (!button) return;
    hide();
    jump(Number(button.dataset.page));
    title.focus({ preventScroll: true });
  });
  menu.addEventListener("keydown", event => {
    event.stopPropagation();
    const item = event.target.closest("button");
    if (event.key === "Escape") {
      event.preventDefault();
      hide();
      trigger.focus({ preventScroll: true });
    } else if (item && ["ArrowDown", "ArrowUp", "Home", "End"].includes(event.key)) {
      event.preventDefault();
      const buttons = [...menu.querySelectorAll("button")];
      const index = buttons.indexOf(item) + (event.key === "ArrowDown" ? 1 : -1);
      const next = event.key === "Home" ? 0 : event.key === "End" ? -1 : index % buttons.length;
      buttons.at(next).focus();
    }
  });
  window.addEventListener("resize", hide);
  function updateProgress(job) {
    if (!isOpen()) return;
    const status = menu.querySelector(`button[data-page="${job.number}"] small`);
    if (status) status.textContent = job.finished + "/" + job.total;
  }
  function updateMenu(visible, job, origin) {
    current = job;
    previous = origin;
    history.hidden = visible || !cache.size;
    const n = [...cache.values()].filter(item => item.complete).length;
    const label = n ? "已译 " + n + " 页" : "翻译进度";
    if (history.title !== label) {
      history.title = label;
      history.setAttribute("aria-label", label);
      history.querySelector("span").textContent = label;
    }
    if (isOpen()) {
      if (!cache.size || trigger.hidden || (trigger === title && !visible)) hide();
      else render();
    }
  }
  return { updateMenu, updateProgress };
}

// Save a point on the paper in PDF units, independent of zoom and the split.
export function paperPosition(viewer) {
  const number = viewer.currentPageNumber;
  const page = viewer.getPageView(number - 1);
  if (!page?.div.isConnected) return { number };
  const port = viewer.container.getBoundingClientRect();
  const box = page.div.getBoundingClientRect();
  const point = page.viewport.convertToPdfPoint(
    port.left + viewer.container.clientWidth / 2 - box.left - page.div.clientLeft,
    port.top + viewer.container.clientHeight * .32 - box.top - page.div.clientTop);
  return { number, point };
}

export function restorePaper(viewer, saved) {
  const { number, point } = saved;
  const page = viewer.getPageView(number - 1);
  if (!page) return;
  if (viewer.currentPageNumber !== number || !page.div.isConnected) viewer.currentPageNumber = number;
  if (!point) return;
  const { container } = viewer;
  const port = container.getBoundingClientRect(), box = page.div.getBoundingClientRect();
  const [x, y] = page.viewport.convertToViewportPoint(...point);
  container.scrollTop += box.top + page.div.clientTop + y - port.top - container.clientHeight * .32;
  container.scrollLeft += box.left + page.div.clientLeft + x - port.left - container.clientWidth / 2;
}
