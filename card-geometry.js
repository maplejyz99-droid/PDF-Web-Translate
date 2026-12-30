import { capturePin, resizeRect } from "./placement.js";

export function enableGeometry(card, { pdfViewer, getArea, schedule, isCurrent }) {
  const { panel, header } = card;
  const grip = panel.querySelector('[data-edge="se"]');
  for (const edge of ["n", "s", "e", "w", "nw", "sw", "ne"]) {
    const handle = document.createElement("span");
    handle.className = "pdfsel-resize";
    handle.dataset.edge = edge;
    handle.setAttribute("aria-hidden", "true");
    panel.append(handle);
  }
  function applyRect(rect) {
    card.autoLimit = null;
    if (card.pinPoint) {
      const point = capturePin(pdfViewer, card.pinPoint.number, rect);
      if (point) card.pinPoint = point;
    } else {
      card.manual = { x: rect.left, y: rect.top };
    }
    schedule();
  }
  function resize(start, edges, dx, dy) {
    const rect = resizeRect(start, edges, dx, dy, getArea());
    card.size = { width: rect.right - rect.left, height: rect.bottom - rect.top };
    applyRect(rect);
  }
  function reset() {
    card.size = null;
    card.autoLimit = null;
    if (!card.pinPoint) card.manual = null;
    schedule();
  }

  // A long streaming answer can change sides as it grows. Keep the
  // buttons stationary from pointer entry until the pointer leaves.
  const controls = panel.querySelector(".pdfsel-actions");
  const hold = () => {
    if (card.held) return;
    const { left: x, top: y } = panel.getBoundingClientRect();
    card.held = { x, y };
  };
  controls.addEventListener("pointerenter", hold);
  controls.addEventListener("pointerdown", hold);
  controls.addEventListener("pointerleave", () => {
    card.held = null;
    if (isCurrent() && !card.manual) schedule();
  });

  let drag;
  panel.addEventListener("pointerdown", event => {
    if (event.button !== 0 || drag) return;
    const handle = event.target.closest("[data-edge]");
    if (!handle && (!header.contains(event.target) || event.target.closest("button"))) return;
    event.preventDefault();
    drag = {
      id: event.pointerId, edges: handle?.dataset.edge,
      start: panel.getBoundingClientRect(), x: event.clientX, y: event.clientY,
    };
    (handle ?? header).setPointerCapture(event.pointerId);
  });
  panel.addEventListener("pointermove", event => {
    if (drag?.id !== event.pointerId) return;
    const { start, edges } = drag;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!card.dragging && Math.abs(dx) + Math.abs(dy) < 2) return;
    card.dragging = true;
    if (edges) {
      resize(start, edges, dx, dy);
    } else {
      const area = getArea();
      const left = Math.max(area.left, Math.min(start.left + dx, area.right - start.width));
      const top = Math.max(area.top, Math.min(start.top + dy, area.bottom - start.height));
      applyRect({ left, top, right: left + start.width });
    }
  });
  panel.addEventListener("lostpointercapture", event => {
    if (drag?.id !== event.pointerId) return;
    drag = null;
    card.dragging = false;
    schedule();
  });
  panel.addEventListener("dblclick", event => {
    if (event.target.closest("[data-edge]")) reset();
  });
  grip.addEventListener("click", event => {
    if (!event.detail) reset();
  });
  grip.addEventListener("keydown", event => {
    const step = event.shiftKey ? 40 : 12;
    const change = {
      ArrowRight: [step, 0], ArrowLeft: [-step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    }[event.key];
    if (!change) return;
    event.preventDefault();
    event.stopPropagation();
    resize(panel.getBoundingClientRect(), "se", ...change);
  });
}
