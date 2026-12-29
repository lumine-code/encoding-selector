const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

describe("encoding-selector native detector loading", () => {
  let editor, view;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    if (lumine.packages.isPackageLoaded("encoding-selector")) {
      await lumine.packages.unloadPackage("encoding-selector");
    }
    const pack = await lumine.packages.activatePackage("encoding-selector");
    const EncodingListView = require(path.join(pack.path, "lib/encoding-list-view.js"));
    view = new EncodingListView({ utf8: { list: "UTF-8" }, utf16le: { list: "UTF-16 LE" } });
    editor = await lumine.workspace.open(path.join(__dirname, "../../spec/fixtures/sample.js"));
  });

  afterEach(async () => {
    await view.destroy();
    await lumine.packages.unloadPackage("encoding-selector");
    editor?.destroy();
  });

  async function heldDetector(t) {
    const detector = await view.loadDetector();
    let release;
    const loadDetectorResult = new Promise((resolve) => (release = () => resolve(detector)));
    t.mock.method(view, "loadDetector", () => loadDetectorResult);
    return release;
  }

  it("opens its picker and chooses manual encodings without loading the detector", async (t) => {
    t.mock.method(view, "loadDetector");
    await view.toggle(editor);
    await view.useEncoding({ id: "utf16le" });
    assert.equal(editor.getEncoding(), "utf16le");
    assert.equal(view.loadDetector.mock.callCount(), 0);
  });

  it("cancels a second toggle before the first encoding list has been rendered", async (t) => {
    const pending = Promise.withResolvers();
    const update = t.mock.method(view.selectList, "update", () => pending.promise);
    const show = t.mock.method(view.selectListHost, "show", async () => {});
    const first = view.toggle(editor);
    const second = view.toggle(editor);
    pending.resolve();
    await Promise.all([first, second]);
    assert.equal(update.mock.callCount(), 1);
    assert.equal(show.mock.callCount(), 0);
    assert.ok(view.editor == null);
  });

  it("uses a cancellable read without synchronously probing the path", async (t) => {
    const stat = t.mock.method(fs, "existsSync");
    const started = Promise.withResolvers();
    const release = Promise.withResolvers();
    const detect = t.mock.fn(() => ({ encoding: "ascii" }));
    t.mock.method(view, "loadDetector", async () => ({ detect }));
    t.mock.method(fs.promises, "readFile", (file, options) => {
      started.resolve(options);
      return release.promise;
    });
    const controller = new AbortController();
    const action = view.detectEncoding(editor, controller.signal);
    const options = await started.promise;
    controller.abort();
    release.resolve(Buffer.from("ignored"));
    await action;
    assert.equal(
      stat.mock.calls.some((call) => call.arguments[0] === editor.getPath()),
      false,
    );
    assert.ok(options?.signal?.aborted);
    assert.equal(detect.mock.callCount(), 0);
  });

  it("restores unsaved Auto without loading the detector", async (t) => {
    const unsaved = await lumine.workspace.open();
    try {
      t.mock.method(view, "loadDetector");
      unsaved.setEncoding("utf16le");
      await view.detectEncoding(unsaved);
      assert.equal(unsaved.getEncoding(), "utf8");
      assert.equal(view.loadDetector.mock.callCount(), 0);
    } finally {
      unsaved.destroy();
    }
  });

  it("shares the native ESM detector between concurrent consumers", async () => {
    const [first, second] = await Promise.all([view.loadDetector(), view.loadDetector()]);
    assert.equal(first, second);
    assert.equal(first.detect(Buffer.from("plain ASCII")).encoding, "ascii");
    assert.equal(
      first.detect(Buffer.from("Zażółć gęślą jaźń. 你好世界. Καλημέρα κόσμε.")).encoding,
      "utf-8",
    );
    await view.detectEncoding(editor);
    assert.equal(view.serialize()[0].encoding, "utf8");
  });

  it("does not read disk or change encoding when aborted during import", async (t) => {
    const release = await heldDetector(t);
    t.mock.method(fs.promises, "readFile");
    const controller = new AbortController();
    const pending = view.detectEncoding(editor, controller.signal);
    controller.abort();
    release();
    await pending;
    assert.equal(fs.promises.readFile.mock.callCount(), 0);
    assert.deepEqual(view.serialize(), []);
  });

  it("keeps a newer manual choice when an earlier import completes", async (t) => {
    const release = await heldDetector(t);
    t.mock.method(fs.promises, "readFile");
    const pending = view.detectEncoding(editor);
    view.editor = editor;
    await view.useEncoding({ id: "utf16le" });
    release();
    await pending;
    assert.equal(editor.getEncoding(), "utf16le");
    assert.deepEqual(view.serialize(), []);
    assert.equal(fs.promises.readFile.mock.callCount(), 0);
  });

  it("drops an import after cancellation of its picker", async (t) => {
    await view.toggle(editor);
    const release = await heldDetector(t);
    t.mock.method(fs.promises, "readFile");
    const pending = view.detectEncoding(editor);
    view.cancel();
    release();
    await pending;
    assert.equal(fs.promises.readFile.mock.callCount(), 0);
    assert.deepEqual(view.serialize(), []);
  });

  it("does not read an editor that was destroyed while the detector loaded", async (t) => {
    const release = await heldDetector(t);
    t.mock.method(fs.promises, "readFile");
    const pending = view.detectEncoding(editor);
    editor.destroy();
    release();
    await pending;
    assert.equal(fs.promises.readFile.mock.callCount(), 0);
  });

  it("does not reuse an old path after the detector import", async (t) => {
    const release = await heldDetector(t);
    t.mock.method(fs.promises, "readFile");
    const pending = view.detectEncoding(editor);
    editor.getBuffer().setPath(path.join(__dirname, "../../spec/fixtures/other.js"));
    release();
    await pending;
    assert.equal(fs.promises.readFile.mock.callCount(), 0);
    assert.deepEqual(view.serialize(), []);
  });

  it("does not read or publish detection from a destroyed package generation", async (t) => {
    const release = await heldDetector(t);
    t.mock.method(fs.promises, "readFile");
    const retired = view;
    const pending = view.detectEncoding(editor);
    await view.destroy();
    await lumine.packages.unloadPackage("encoding-selector");
    const pack = await lumine.packages.activatePackage("encoding-selector");
    const EncodingListView = require(path.join(pack.path, "lib/encoding-list-view.js"));
    view = new EncodingListView({ utf8: { list: "UTF-8" } });
    release();
    await pending;
    assert.equal(retired.destroyed, true);
    assert.deepEqual(view.serialize(), []);
    assert.equal(fs.promises.readFile.mock.callCount(), 0);
  });

  it("ignores a late read failure from a renamed and restored path", async (t) => {
    const started = Promise.withResolvers();
    const read = Promise.withResolvers();
    const original = editor.getPath();
    const loadDetectorResult2 = {};
    t.mock.method(view, "loadDetector", async () => loadDetectorResult2);
    t.mock.method(fs.promises, "readFile", () => {
      started.resolve();
      return read.promise;
    });
    const pending = view.detectEncoding(editor);
    await started.promise;
    editor.getBuffer().setPath(path.join(__dirname, "../../spec/fixtures/other.js"));
    editor.getBuffer().setPath(original);
    read.reject(new Error("former path disappeared"));
    await assert.doesNotReject(pending);
    assert.deepEqual(view.serialize(), []);
  });

  it("allows another detection after a failed import", async (t) => {
    const originalLoadDetector = view.loadDetector;
    const loadDetectorFailure = new Error("Held detector import failed");
    t.mock.method(view, "loadDetector", () => Promise.reject(loadDetectorFailure));
    await assert.rejects(
      view.detectEncoding(editor),
      (error) => error instanceof Error && error.message === "Held detector import failed",
    );
    assert.deepEqual(view.serialize(), []);
    view.loadDetector.mock.mockImplementation(originalLoadDetector);
    await view.detectEncoding(editor);
    assert.equal(view.serialize()[0].encoding, "utf8");
  });
});
