const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Encoding Selector command availability", () => {
  let editor;
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("encoding-selector");
  });
  afterEach(async () => {
    editor?.destroy();
    await lumine.packages.deactivatePackage("encoding-selector");
    editor = null;
  });
  it("declines missing files and format-locked encoding without opening UI", async () => {
    assert.equal(
      lumine.commands.canDispatch(lumine.workspace.getElement(), "encoding-selector:show"),
      false,
    );
    editor = await lumine.workspace.open();
    editor.isEncodingReadOnly = () => true;
    assert.equal(lumine.commands.canDispatch(editor.element, "encoding-selector:show"), false);
  });
  it("keeps a locked captured editor unchanged when a picker was already open", async () => {
    editor = await lumine.workspace.open();
    await lumine.commands.dispatch(editor.element, "encoding-selector:show");
    const list = lumine.workspace
      .getModalPanels()
      .find((panel) => panel.isVisible())
      .getItem();
    await list.selectItemById("utf16le");
    editor.isEncodingReadOnly = () => true;
    assert.equal((await list.confirmSelection()).status, "disabled");
    assert.equal(editor.getEncoding(), "utf8");
  });
});
