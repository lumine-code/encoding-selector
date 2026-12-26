const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

describe("Encoding Selector recovery from a lossy read", () => {
  const original = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  let directory, filePath, editor, panel, picker;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("encoding-selector");
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "encoding-reopen-"));
    filePath = path.join(directory, "sample.txt");
    await fs.writeFile(filePath, original);
    editor = await lumine.workspace.open(filePath);
    assert.equal(editor.getBuffer().hasDecodingErrors(), true);
    await lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
    panel = lumine.workspace.getModalPanels().find((candidate) => candidate.isVisible());
    picker = panel.getItem();
  });

  afterEach(async () => {
    await lumine.packages.unloadPackage("encoding-selector");
    editor?.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
    if (directory) await fs.rm(directory, { recursive: true, force: true });
  });

  it("keeps edits on cancellation and saves the original bytes after reopening", async (t) => {
    editor.setText("caf\uFFFD\nedit\n");
    const confirm = t.mock.method(lumine.workspace.getMainWindow(), "confirm", async () => 1);
    await picker.selectItemById("windows1252");

    assert.equal((await picker.confirmSelection()).status, "aborted");
    assert.equal(panel.isVisible(), true);
    assert.equal(editor.getEncoding(), "utf8");
    assert.equal(editor.getText(), "caf\uFFFD\nedit\n");
    assert.deepEqual(await fs.readFile(filePath), original);

    confirm.mock.mockImplementation(async () => 0);
    assert.equal((await picker.confirmSelection()).status, "success");
    assert.equal(panel.isVisible(), false);
    assert.equal(editor.getEncoding(), "windows1252");
    assert.equal(editor.getText(), "café\n");
    assert.equal(editor.getBuffer().hasDecodingErrors(), false);
    editor.setText("café\nedit\n");
    await editor.save();
    assert.deepEqual(await fs.readFile(filePath), Buffer.concat([original, Buffer.from("edit\n")]));
  });

  it("keeps the picker open when the selected encoding still cannot decode the bytes", async () => {
    await picker.selectItemById("utf8");
    await assert.rejects(
      picker.confirmSelection(),
      (error) =>
        error instanceof Error &&
        error.message === "Some bytes could not be decoded. Choose a different encoding.",
    );
    assert.equal(panel.isVisible(), true);
    assert.equal(editor.getBuffer().hasDecodingErrors(), true);
    assert.deepEqual(await fs.readFile(filePath), original);
  });

  it("reopens a clean buffer with the detected encoding without discarding edits", async (t) => {
    const confirm = t.mock.method(lumine.workspace.getMainWindow(), "confirm", async () => 1);
    await picker.selectItemById("detect");
    assert.equal((await picker.confirmSelection()).status, "success");
    assert.equal(confirm.mock.callCount(), 0);
    assert.equal(editor.getEncoding(), "windows1252");
    assert.equal(editor.getText(), "café\n");
    assert.equal(editor.getBuffer().hasDecodingErrors(), false);
    assert.deepEqual(await fs.readFile(filePath), original);
  });

  it("does not discard an edit made while the confirmation is pending", async (t) => {
    editor.setText("original edit\n");
    let finishConfirmation;
    const confirmResult = new Promise((resolve) => (finishConfirmation = resolve));
    const confirm = t.mock.method(lumine.workspace.getMainWindow(), "confirm", () => confirmResult);
    await picker.selectItemById("windows1252");
    const pending = picker.confirmSelection();
    await conditionPromise(() => confirm.mock.callCount() > 0);
    editor.setText("newer edit\n");
    finishConfirmation(0);

    assert.equal((await pending).status, "aborted");
    assert.equal(editor.getText(), "newer edit\n");
    assert.equal(editor.getEncoding(), "utf8");
    assert.deepEqual(await fs.readFile(filePath), original);
  });
});
