import { PDF_MIME_TYPE, READER_PATH, REVIEW_ACCESS, reviewPdf } from "./pdf-source.js";

// This small landing page is the only resource OpenReview can navigate to.
// Do not expose the reader itself, or accept an arbitrary destination.
const params = new URLSearchParams(location.search);
const source = reviewPdf(params.get("id"), location.hash);
async function canOpen() {
  if (window.top !== window || !source || params.size !== 1) return false;
  const [granted, options] = await Promise.all([
    chrome.permissions.contains(REVIEW_ACCESS),
    chrome.mimeHandler.getMimeHandlerOptions(PDF_MIME_TYPE),
  ]);
  return granted && options.enabled !== false;
}
if (await canOpen().catch(() => false)) {
  const reader = new URL(chrome.runtime.getURL(READER_PATH));
  reader.searchParams.set("source", source.href);
  location.replace(reader);
} else {
  document.querySelector("p").textContent = "请回到 OpenReview 论文详情页，点击扩展图标打开 PDF。";
}
