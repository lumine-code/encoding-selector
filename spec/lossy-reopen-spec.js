const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");

describe("Encoding Selector recovery from a lossy read", () => {
  const original = Buffer.from([0x63, 0x61, 0x66, 0xe9, 0x0a]);
  let directory, filePath, editor, panel, picker;

  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("encoding-selector");
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "encoding-reopen-"));
    filePath = path.join(directory, "sample.txt");
    await fs.writeFile(filePath, original);
    editor = await lumine.workspace.open(filePath);
    expect(editor.getBuffer().hasDecodingErrors()).toBe(true);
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

  it("keeps edits on cancellation and saves the original bytes after reopening", async () => {
    editor.setText("caf\uFFFD\nedit\n");
    const confirm = spyOn(lumine.workspace.getMainWindow(), "confirm").and.resolveTo(1);
    await picker.selectItemById("windows1252");

    expect((await picker.confirmSelection()).status).toBe("aborted");
    expect(panel.isVisible()).toBe(true);
    expect(editor.getEncoding()).toBe("utf8");
    expect(editor.getText()).toBe("caf\uFFFD\nedit\n");
    expect(await fs.readFile(filePath)).toEqual(original);

    confirm.and.resolveTo(0);
    expect((await picker.confirmSelection()).status).toBe("success");
    expect(panel.isVisible()).toBe(false);
    expect(editor.getEncoding()).toBe("windows1252");
    expect(editor.getText()).toBe("café\n");
    expect(editor.getBuffer().hasDecodingErrors()).toBe(false);
    editor.setText("café\nedit\n");
    await editor.save();
    expect(await fs.readFile(filePath)).toEqual(Buffer.concat([original, Buffer.from("edit\n")]));
  });

  it("keeps the picker open when the selected encoding still cannot decode the bytes", async () => {
    await picker.selectItemById("utf8");
    await expectAsync(picker.confirmSelection()).toBeRejectedWithError(
      "Some bytes could not be decoded. Choose a different encoding.",
    );
    expect(panel.isVisible()).toBe(true);
    expect(editor.getBuffer().hasDecodingErrors()).toBe(true);
    expect(await fs.readFile(filePath)).toEqual(original);
  });

  it("reopens a clean buffer with the detected encoding without discarding edits", async () => {
    const confirm = spyOn(lumine.workspace.getMainWindow(), "confirm").and.resolveTo(1);
    await picker.selectItemById("detect");
    expect((await picker.confirmSelection()).status).toBe("success");
    expect(confirm).not.toHaveBeenCalled();
    expect(editor.getEncoding()).toBe("windows1252");
    expect(editor.getText()).toBe("café\n");
    expect(editor.getBuffer().hasDecodingErrors()).toBe(false);
    expect(await fs.readFile(filePath)).toEqual(original);
  });

  it("does not discard an edit made while the confirmation is pending", async () => {
    editor.setText("original edit\n");
    let finishConfirmation;
    const confirm = spyOn(lumine.workspace.getMainWindow(), "confirm").and.returnValue(
      new Promise((resolve) => (finishConfirmation = resolve)),
    );
    await picker.selectItemById("windows1252");
    const pending = picker.confirmSelection();
    await conditionPromise(() => confirm.calls.any());
    editor.setText("newer edit\n");
    finishConfirmation(0);

    expect((await pending).status).toBe("aborted");
    expect(editor.getText()).toBe("newer edit\n");
    expect(editor.getEncoding()).toBe("utf8");
    expect(await fs.readFile(filePath)).toEqual(original);
  });
});
