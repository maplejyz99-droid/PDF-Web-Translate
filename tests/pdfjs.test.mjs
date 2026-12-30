// Reverse the recorded changes in an isolated directory. Any unrecorded
// edits (even outside patch hunks) will differ from the upstream release.
import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const upstream = {
  "build/pdf.mjs": "f1ee2b86d34109a9d3475b23f26882e1c8df38e051a74e4f1e8fd72c9a51885a",
  "build/pdf.worker.mjs": "43710009ea26bfbcb615524946e46e3aaf8ad927514f5e465e8ff6d18044ffe9",
  "web/viewer.html": "0432cc6ab06150b13f581d955841d2895227fec0171a70920fb20adf0e208ae5",
  "web/viewer.mjs": "dd2168f5120f8ae69b2d799dedef2cbeccaf71a990eb300d4d8d1c0477f5b048",
};

test("the PDF.js patch accounts for all changes to the four customized 6.5.438 files", () => {
  const temp = mkdtempSync(join(tmpdir(), "pdfsel-upstream-"));
  try {
    for (const name of Object.keys(upstream)) {
      const path = join(temp, name);
      mkdirSync(dirname(path), { recursive: true });
      copyFileSync(join(root, "vendor/pdfjs", name), path);
    }
    execFileSync("git", ["apply", "--reverse", join(root, "patches/pdfjs.patch")], { cwd: temp });
    for (const [name, digest] of Object.entries(upstream)) {
      assert.equal(createHash("sha256").update(readFileSync(join(temp, name))).digest("hex"), digest, name);
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
});
