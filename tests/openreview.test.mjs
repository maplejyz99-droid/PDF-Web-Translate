import test from "node:test";
import assert from "node:assert/strict";
import { parseReviewUrl, readReviewPdf, reviewRule } from "../pdf-source.js";
import { pageSummary } from "../page-navigation.js";

test("OpenReview inputs only identify a paper on the exact origin", () => {
  const host = "https://openreview.net";
  assert.equal(parseReviewUrl(host + "/forum?id=Paper_A-1&referrer=other#page=2&zoom=150").href,
    host + "/pdf?id=Paper_A-1#page=2");
  assert.equal(parseReviewUrl(host + "/pdf?id=Paper#other").hash, "");
  for (const s of ["http://openreview.net/pdf?id=x", "https://openreview.net.other/pdf?id=x",
    "https://user@openreview.net/pdf?id=x", host + "/forum?id=x&id=y", host + "/pdf?id=x&name=j",
    host + "/pdf?id=%2F", host + "/pdf?id=" + "x".repeat(129), host + "/attachment?id=x",
    host + "/challenge?redirect=pdf", host + "/forum", undefined]) assert.equal(parseReviewUrl(s), null);
});

test("compatibility rule only redirects site-initiated PDF views and preserves page numbers", () => {
  const { condition, action } = reviewRule("bridge");
  assert.deepEqual(condition.initiatorDomains, ["openreview.net"]);
  assert.deepEqual(condition.resourceTypes, ["main_frame"]);
  assert.deepEqual(condition.requestMethods, ["get"]);
  assert.equal(condition.responseHeaders[0].header, "content-security-policy");
  assert.equal(action.type, "redirect");
  const pattern = new RegExp(condition.regexFilter);
  const href = "https://openreview.net/pdf?id=Paper_1";
  assert.deepEqual(pattern.exec(href + "#page=42").slice(1), ["Paper_1", "#page=42"]);
  assert.ok(!pattern.test(href + "&download=1"));
  assert.ok(!pattern.test(href.replace("pdf", "forum")));
});

test("do not follow redirects or pass verification pages, HTTP errors or downloads to PDF.js", async t => {
  const url = new URL("https://openreview.net/pdf?id=Paper#page=3");
  let response;
  t.mock.method(globalThis, "fetch", async (href, opts) => {
    assert.equal(href, url.href);
    assert.equal(opts.redirect, "error");
    return response;
  });
  const headers = { "Content-Type": "application/pdf" };
  for (response of [new Response("<html>"), new Response("Oops", { status: 403, headers }),
    new Response("non-PDF", { headers }), new Response("%PDF-", {
      headers: { ...headers, "Content-Disposition": "attachment" },
    })]) await assert.rejects(readReviewPdf(url));
  response = new Response("%PDF-1.7", { headers });
  assert.equal((await readReviewPdf(url)).length, 8);
});

test("page descriptions use existing text near the selection and skip original previews", () => {
  const blocks = [{ id: 1, kind: "body", value: "段落\n开头" },
    { id: 2, kind: "formula" }, { id: 3, kind: "heading", value: "小节" }, { id: 4, kind: "table" }];
  assert.equal(pageSummary({ blocks, active: blocks[1] }), "段落 开头");
  assert.equal(pageSummary({ blocks, active: blocks[3] }), "小节");
  assert.equal(pageSummary({ blocks: [{ kind: "heading" }] }), "正在翻译…");
  assert.equal(pageSummary({ blocks: [{ kind: "heading" }, blocks[0]] }), "段落 开头");
  assert.equal(pageSummary({ blocks: [blocks[1]], total: 0 }), "原文预览");
  assert.equal(pageSummary({ blocks: [], error: "stopped" }), "翻译暂停");
});
