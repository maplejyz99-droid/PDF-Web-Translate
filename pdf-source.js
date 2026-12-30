export const PDF_MIME_TYPE = "application/pdf";
export const READER_PATH = "vendor/pdfjs/web/viewer.html";
export const REVIEW_ORIGIN = "https://openreview.net";
export const REVIEW_ACCESS = { origins: [REVIEW_ORIGIN + "/*"] };

export function parseArxivPdfUrl(value) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  return url?.origin === "https://arxiv.org" && !url.username && !url.password && /^\/pdf\/.+/.test(url.pathname)
    ? url
    : null;
}

// Never forward arbitrary URLs, forum tracking parameters or access tokens.
export function reviewPdf(id, hash = "") {
  if (!id || !/^[A-Za-z0-9_-]{1,128}$/.test(id)) return null;
  const pdf = new URL("/pdf", REVIEW_ORIGIN);
  pdf.searchParams.set("id", id);
  const page = /^#page=([1-9]\d{0,6})(?:&|$)/.exec(hash);
  if (page) pdf.hash = "page=" + page[1];
  return pdf;
}

export function parseReviewUrl(value) {
  const url = typeof value === "string" ? URL.parse(value) : null;
  if (url?.origin !== REVIEW_ORIGIN || url.username || url.password ||
      !["/forum", "/pdf"].includes(url.pathname) || url.searchParams.getAll("id").length !== 1) return null;
  if (url.pathname === "/pdf" && url.searchParams.size !== 1) return null;
  return reviewPdf(url.searchParams.get("id"), url.hash);
}

export function reviewRule(bridge) {
  return {
    id: 1,
    priority: 1,
    condition: {
      initiatorDomains: ["openreview.net"],
      requestMethods: ["get"], resourceTypes: ["main_frame"],
      // A bounded repetition of the ID exceeds Chromium's compiled RE2 quota.
      // The bridge checks the length before it constructs a PDF source URL.
      regexFilter: "^https://openreview[.]net/pdf[?]id=([A-Za-z0-9_-]+)(#page=[1-9][0-9]{0,6})?$",
      isUrlFilterCaseSensitive: true,
      // responseHeaders matches ANY entry. Put non-PDF types in the exclusions.
      responseHeaders: [{ header: "content-security-policy",
        values: ["sandbox", "sandbox *", "sandbox;*", "sandbox,*", "*; sandbox", "*; sandbox;*", "*; sandbox *"] }],
      excludedResponseHeaders: [
        { header: "content-disposition", values: ["attachment*"] },
        { header: "content-type", excludedValues: ["application/pdf", "application/pdf;*"] },
      ],
    },
    action: { type: "redirect", redirect: { regexSubstitution: bridge + "?id=\\1\\2" } },
  };
}

export async function configureReview(enabled) {
  const rule = reviewRule(chrome.runtime.getURL("openreview.html"));
  await chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [rule.id], addRules: enabled ? [rule] : [],
  });
}

export async function readReviewPdf(source, signal) {
  const pdf = parseReviewUrl(source.href);
  if (!pdf) throw new Error("无法识别 OpenReview 论文链接。");
  const response = await fetch(pdf.href, { credentials: "include", redirect: "error", signal });
  if (response.status !== 200 || !/^application\/pdf(?:;|$)/i.test(response.headers.get("Content-Type") || "") ||
      /^attachment/i.test(response.headers.get("Content-Disposition") || "")) {
    await response.body?.cancel();
    throw new Error("OpenReview 没有返回可阅读的 PDF。");
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (String.fromCharCode(...bytes.subarray(0, 5)) !== "%PDF-") throw new Error("PDF 文件无效。");
  return bytes;
}
