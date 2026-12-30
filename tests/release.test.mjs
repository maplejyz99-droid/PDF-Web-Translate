import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");

test("README download and newest changelog entry match the extension version", () => {
  const tag = "v" + JSON.parse(read("manifest.json")).version;
  const readme = read("README.md");
  const latest = read("CHANGELOG.md").split(/^## /m)[1] ?? "";
  const [heading, ...notes] = latest.split("\n");
  assert.equal(heading.trim(), tag, "Add the new version at the top of CHANGELOG.md");
  assert.ok(notes.join("\n").trim(), "Describe what changed in this version");
  assert.ok(readme.includes("## " + tag + " 更新"), "Refresh the README summary");
  const download = readme.match(/\]\(([^)]+\/releases\/download\/[^)]+)\)/)?.[1];
  assert.equal(download, "https://github.com/maplejyz99-droid/PDF-Web-Translate/releases/download/" +
    tag + "/PDF-Web-Translate-" + tag + ".zip");
});
