// Persist editable marks, never PDF bytes, form fields, signatures or images.
// IndexedDB preserves PDF.js typed coordinate arrays (including NaNs in ink paths).
let database;
function openDatabase() {
  if (database) return database;
  const opening = new Promise((resolve, reject) => {
    const request = indexedDB.open("pdfsel-annotations", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("marks", { keyPath: ["document", "id"] });
    };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      db.onclose = db.onversionchange = () => {
        if (database === opening) database = null;
        db.close();
      };
      resolve(db);
    };
  });
  database = opening;
  opening.catch(() => { if (database === opening) database = null; });
  return opening;
}

function loadMarks(db, key) {
  return new Promise((resolve, reject) => {
    const range = IDBKeyRange.bound([key, ""], [key, "\uffff"]);
    const request = db.transaction("marks").objectStore("marks").getAll(range);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function saveChanges(db, key, before, after) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction("marks", "readwrite");
    tx.oncomplete = resolve;
    tx.onabort = () => reject(tx.error);
    const store = tx.objectStore("marks");
    // Apply only the local changes so another open tab can add its own marks.
    for (const [id, { data, signature }] of after) {
      if (before.get(id)?.signature !== signature) store.put({ document: key, id, data });
    }
    for (const id of before.keys()) {
      if (!after.has(id)) store.delete([key, id]);
    }
  });
}

let noticeTimer;
function notify(text) {
  const notice = document.querySelector("#pdfsel-notice");
  notice.textContent = text;
  notice.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => notice.hidden = true, text.includes("请") ? 5000 : 1700);
}

function supported(editor) {
  const { HIGHLIGHT, FREETEXT, INK } = window.pdfjsLib.AnnotationEditorType;
  const type = editor.mode ?? editor.annotationType;
  return !editor.annotationElementId && !editor.deleted &&
    (type === HIGHLIGHT || type === FREETEXT || type === INK) &&
    (typeof editor.serialize === "function" || (editor.isClone && editor.localAnnotationId));
}

export function snapshotMark(editor, previous) {
  if (!supported(editor)) return null;
  // PDF.js replaces a placeholder with a live editor on first render.
  // A page move can update pageIndex without replacing the placeholder.
  if (typeof editor.serialize !== "function") {
    if (previous?.placeholder === editor && previous.data.pageIndex === editor.pageIndex) return previous;
    const { isClone, localAnnotationId, ...data } = editor;
    return { data, signature: JSON.stringify(data), placeholder: editor };
  }
  const data = editor.serialize();
  if (!data) return null;
  if (data.annotationType === window.pdfjsLib.AnnotationEditorType.FREETEXT) {
    // PDF free-text rects include padding. Keep the editor box to prevent drift.
    data.isCopy = true;
    data.localBox = [editor.x, editor.y, editor.width, editor.height];
  }
  return { data, signature: JSON.stringify(data) };
}

async function restore(manager, storage, marks) {
  const rendered = new Set();
  for (const { id, data } of marks) {
    const key = manager.getId();
    storage.setValue(key, { ...data, isClone: true, localAnnotationId: id });
    const layer = manager.getLayer(data.pageIndex);
    if (layer) rendered.add(layer);
  }
  // Unrendered pages keep serializable placeholders for immediate export.
  // PDF.js will instantiate them exactly once when each page comes into view.
  for (const layer of rendered) {
    await manager.findClonesForPage(layer);
    if (layer.div && !layer.isEmpty) layer.div.hidden = false;
  }
}

async function attach(application, manager, digest) {
  const pdf = application.pdfDocument;
  const storage = pdf.annotationStorage;
  const signal = manager._signal;
  const ids = new WeakMap();
  let saved = new Map();
  let pending = false;
  let writing = false;
  let failed = false;
  let key;
  function snapshot() {
    const marks = new Map();
    for (const [, editor] of storage) {
      const mark = snapshotMark(editor, saved.get(editor.localAnnotationId));
      if (!mark) continue;
      const id = editor.localAnnotationId ?? ids.get(editor) ?? crypto.randomUUID();
      if (!editor.localAnnotationId) ids.set(editor, id);
      marks.set(id, mark);
    }
    return marks;
  }
  function warn() {
    failed = true;
    if (!signal.aborted) notify("本地批注未能保存，请用下载按钮导出 PDF。");
  }
  async function flush() {
    if (signal.aborted || writing || !pending || !key) return;
    pending = false;
    if (application.pdfThumbnailViewer?.hasStructuralChanges()) {
      failed = true;
      notify("页序已改变，请下载 PDF 保存本次编辑。");
      return;
    }
    writing = true;
    try {
      const marks = snapshot();
      if (marks.size !== saved.size || marks.entries().some(([id, value]) => value.signature !== saved.get(id)?.signature)) {
        await saveChanges(await openDatabase(), key, saved, marks);
        saved = marks;
        if (!signal.aborted) notify("批注已保存在本机");
      }
      failed = false;
    } catch {
      warn();
    } finally {
      writing = false;
      if (!signal.aborted) {
        application.setTitle();
        if (pending) void flush();
      }
    }
  }
  function schedule() {
    if (pending) return;
    pending = true;
    // A PDF.js command can add a mark before committing its dimensions or text.
    setTimeout(flush, 0);
  }

  try {
    const db = await openDatabase();
    if (signal.aborted) return;
    // A trailer ID alone may survive edits or be derived from only the first 1 KiB.
    const hash = await (digest ?? crypto.subtle.digest("SHA-256", await pdf.getData()));
    if (signal.aborted) return;
    const documentKey = new Uint8Array(hash).toHex();
    const marks = await loadMarks(db, documentKey);
    if (signal.aborted) return;
    let incomplete = false;
    application.eventBus.on("pdfselannotationrestorefailed", ({ source }) => {
      if (source !== manager) return;
      incomplete = true;
      notify("部分批注未能显示，原记录已保留。请重新打开 PDF。");
    }, { signal });
    await restore(manager, storage, marks);
    if (signal.aborted) return;
    const initial = snapshot();
    for (const { id } of marks) {
      if (!initial.has(id)) throw new Error("Incomplete restore");
      saved.set(id, initial.get(id));
    }
    key = documentKey;
    // Lazy rendering can round coordinates. A redraw alone is not an edit.
    application.eventBus.on("pdfselannotationrestored", ({ source, editor }) => {
      if (source !== manager || !saved.has(editor.localAnnotationId)) return;
      const mark = snapshotMark(editor);
      if (mark) saved.set(editor.localAnnotationId, mark);
      // PDF.js may have updated the title while both entries were present.
      if (document.title.startsWith("* ")) application.setTitle();
    }, { signal });
    storage.hasUnsavedLocalChanges = () => {
      if (pending || writing || failed) return true;
      for (const [, editor] of storage) if (!supported(editor)) return true;
      return storage.size !== saved.size;
    };
    application.eventBus.on("pagesedited", schedule, { signal });
    application.eventBus.on("pdfselannotationschanged", ({ source }) => {
      if (source === manager) schedule();
    }, { signal });
    window.addEventListener("pagehide", flush, { signal });
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) void flush();
    }, { signal });
    if (marks.length && !incomplete) notify(`已恢复 ${marks.length} 处本地批注`);
    if (initial.size !== marks.length) schedule();
    application.setTitle();
  } catch {
    if (!signal.aborted) notify("无法读取本地批注，本次请手动导出 PDF。");
  }
}

export function enableAnnotations(application) {
  const digests = new WeakMap();
  application.eventBus.on("annotationeditoruimanager", ({ uiManager }) => {
    if (!chrome.extension.inIncognitoContext) {
      void attach(application, uiManager, digests.get(application.pdfLoadingTask));
    }
  });
  return (bytes, worker) => {
    const input = { data: bytes, worker };
    if (chrome.extension.inIncognitoContext) return application.open(input);
    const digest = crypto.subtle.digest("SHA-256", bytes);
    const opening = application.open(input);
    digests.set(application.pdfLoadingTask, digest);
    return opening;
  };
}
