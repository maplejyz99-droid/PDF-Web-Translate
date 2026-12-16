import test from "node:test";
import assert from "node:assert/strict";
import { snapshotMark } from "../annotations.js";

const types = { FREETEXT: 3, HIGHLIGHT: 9, INK: 15 };

test.before(() => {
  globalThis.window = { pdfjsLib: { AnnotationEditorType: types } };
});
test.after(() => { delete globalThis.window; });

function placeholder(type, props = {}) {
  return {
    annotationType: type, pageIndex: 17, isClone: true, localAnnotationId: "saved",
    ...props,
  };
}

test("unrendered marks reuse only the same placeholder on the same page", () => {
  for (const type of Object.values(types)) {
    const editor = placeholder(type);
    const first = snapshotMark(editor);
    assert.strictEqual(snapshotMark(editor, first), first);
    assert.deepEqual(first.data, { pageIndex: 17, annotationType: type });
    const replacement = snapshotMark({ ...editor, color: [5, 65, 44] }, first);
    assert.notEqual(replacement.signature, first.signature);
    editor.pageIndex = 20;
    const moved = snapshotMark(editor, first);
    assert.equal(first.data.pageIndex, 17);
    assert.equal(moved.data.pageIndex, 20);
    assert.notEqual(moved.signature, first.signature);
  }
});

test("rendered text is measured again after editing, moving and undoing", () => {
  const saved = snapshotMark(placeholder(types.FREETEXT, { value: "原文" }));
  const editor = {
    mode: types.FREETEXT, localAnnotationId: "saved", x: 0.1, y: 0.2, width: 0.3, height: 0.4,
    value: "第一行\n第二行 μP",
    serialize() { return { annotationType: this.mode, value: this.value, pageIndex: 17 }; },
  };
  const rendered = snapshotMark(editor, saved);
  assert.equal(rendered.data.value, editor.value);
  assert.equal(rendered.data.isCopy, true);
  assert.deepEqual(rendered.data.localBox, [0.1, 0.2, 0.3, 0.4]);
  editor.x = 0.25;
  const moved = snapshotMark(editor, rendered);
  assert.notEqual(moved.signature, rendered.signature);
  editor.x = 0.1;
  assert.equal(snapshotMark(editor, moved).signature, rendered.signature);
  editor.value = "修改后的中文";
  assert.notEqual(snapshotMark(editor, rendered).signature, rendered.signature);
});

test("ink keeps typed paths and NaNs, including after a live style change", () => {
  const paths = { lines: [new Float32Array([NaN, NaN, NaN, NaN, 2, 8])], points: [new Float32Array([2, 8])] };
  const cached = snapshotMark(placeholder(types.INK, { paths, thickness: 1 }));
  assert.deepEqual(structuredClone(cached.data).paths, paths);
  const editor = {
    mode: types.INK, localAnnotationId: "saved", thickness: 1,
    serialize() { return { annotationType: this.mode, pageIndex: 17, paths, thickness: this.thickness }; },
  };
  const rendered = snapshotMark(editor, cached);
  editor.thickness = 4;
  const changed = snapshotMark(editor, rendered);
  assert.notEqual(rendered.signature, changed.signature);
  assert.equal(changed.data.thickness, 4);
  assert.deepEqual(changed.data.paths, paths);
});

test("deleted, embedded, unsupported and empty editors never reuse a stored mark", () => {
  const editor = placeholder(types.INK);
  const saved = snapshotMark(editor);
  editor.deleted = true;
  assert.equal(snapshotMark(editor, saved), null);
  assert.equal(snapshotMark(placeholder(types.INK, { annotationElementId: "existing" }), saved), null);
  assert.equal(snapshotMark(placeholder(13)), null);
  assert.equal(snapshotMark({ mode: types.FREETEXT, serialize: () => null }), null);
});
