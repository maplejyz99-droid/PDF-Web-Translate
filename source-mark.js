const SVG = "http://www.w3.org/2000/svg";

// One filled path per page keeps overlapping PDF glyph boxes the same shade.
// The normalised viewBox scales with the paper without any work on scroll.
export function makeSourceMark({ number, lines }, color) {
  const svg = document.createElementNS(SVG, "svg");
  svg.classList.add("pdfsel-source");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("viewBox", "0 0 1 1");
  svg.setAttribute("preserveAspectRatio", "none");
  const path = document.createElementNS(SVG, "path");
  path.setAttribute("fill", color);
  path.setAttribute("d", lines.map(({ left, right, top, bottom }) =>
    `M${left} ${top}H${right}V${bottom}H${left}Z`).join(""));
  svg.append(path);
  return { number, svg, path };
}

export function mountSourceMark(mark, pdfViewer, rotation) {
  const page = pdfViewer.getPageView(mark.number - 1)?.div;
  const wrapper = page?.querySelector(".canvasWrapper");
  if (!wrapper) return;
  if (mark.rotation !== rotation) {
    mark.path.setAttribute("transform", `rotate(${rotation} .5 .5)`);
    mark.rotation = rotation;
  }
  if (mark.svg.parentNode !== wrapper) wrapper.append(mark.svg);
}
