const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Encoding Selector visible picker ownership", () => {
  let editor, panel, model;
  beforeEach(async (t) => {
    for (const method of ["openExternal", "openPath", "showItemInFolder", "openApplication"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    t.mock.method(lumine.clipboard, "write", () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("encoding-selector");
    editor = await lumine.workspace.open();
    editor.setText("Owned text");
    await lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
    await conditionPromise(() => lumine.workspace.getModalPanels().some((p) => p.isVisible()));
    panel = lumine.workspace.getModalPanels().find((p) => p.isVisible());
    model = panel.getItem();
    await lumine.views.getNextUpdatePromise();
  });
  afterEach(async () => {
    if (lumine.packages.isPackageLoaded("encoding-selector"))
      await lumine.packages.unloadPackage("encoding-selector");
    editor?.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
  });
  it("dismisses its mounted picker when the captured editor is destroyed", () => {
    editor.destroy();
    assert.equal(editor.isDestroyed(), true);
    assert.equal(panel.isVisible(), false);
  });
  it("still changes the living captured editor after another tab becomes active", async () => {
    const other = await lumine.workspace.open();
    try {
      await model.selectItemById("utf16le");
      assert.equal(model.getSelectedItem().id, "utf16le");
      await model.confirmSelection();
      assert.equal(editor.getEncoding(), "utf16le");
      assert.equal(other.getEncoding(), "utf8");
      assert.equal(panel.isVisible(), false);
    } finally {
      other.destroy();
    }
  });

  it("keeps applying encoding choices to its captured editor while open", async () => {
    await model.runAction("select-list:toggle-keep-open");
    const other = await lumine.workspace.open();
    try {
      for (const encoding of ["utf16le", "utf8"]) {
        await model.selectItemById(encoding);
        await model.confirmSelection();
        assert.equal(editor.getEncoding(), encoding);
        assert.equal(other.getEncoding(), "utf8");
        assert.equal(panel.isVisible(), true);
        assert.equal(model.getElement().querySelector("li.active").dataset.encoding, encoding);
      }
      editor.destroy();
      assert.equal(panel.isVisible(), false);
    } finally {
      other.destroy();
    }
  });
});
