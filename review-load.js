import { parseReviewUrl, readReviewPdf } from "./pdf-source.js";

// Run before the PDF.js and translation modules. Only an explicit, validated
// OpenReview source may start a request, never a normal PDF or local file.
const source = parseReviewUrl(new URLSearchParams(location.search).get("source"));
export const reviewLoad = source && start(source);

function start(source) {
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(60000)]);
  window.addEventListener("pagehide", () => controller.abort(), { once: true });
  document.querySelector("#pdfsel-loading").hidden = false;
  // A rejection can arrive before the viewer has finished initializing.
  const bytes = readReviewPdf(source, signal).catch(() => null);
  return { source, controller, bytes };
}
