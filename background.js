import { configureReview, parseArxivPdfUrl, parseReviewUrl, READER_PATH, REVIEW_ACCESS } from "./pdf-source.js";

chrome.permissions.onRemoved.addListener(({ origins }) => {
  if (origins?.includes(REVIEW_ACCESS.origins[0])) void configureReview(false);
});

chrome.action.onClicked.addListener(async (tab) => {
  const pdfUrl = parseArxivPdfUrl(tab.url) ?? parseReviewUrl(tab.url);
  if (!pdfUrl) {
    await chrome.runtime.openOptionsPage();
    return;
  }

  const readerUrl = new URL(chrome.runtime.getURL(READER_PATH));
  readerUrl.searchParams.set("source", pdfUrl.href);
  await chrome.tabs.create({ url: readerUrl.href, openerTabId: tab.id });
});
