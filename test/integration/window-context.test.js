const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("encoding-selector presentation contexts", () => {
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage("encoding-selector");
  });
  afterEach(async () => {
    await lumine.workspace.discardEditorWindows();
  });
  it("keeps simultaneous pickers beside their invoking editors", async () => {
    const workspace = lumine.workspace;
    const main = workspace.getMainWindow();
    const editor = await workspace.open();
    const extra = await workspace.openEditorWindow({ show: false });
    const copy = editor.copy();
    extra.getEditorContainer().getActivePane().activateItem(copy, { activatePane: true });
    await lumine.commands.dispatch(main.getElement(), "encoding-selector:show");
    await conditionPromise(() => main.getElement().querySelector(".encoding-selector"));
    await lumine.commands.dispatch(extra.getElement(), "encoding-selector:show");
    await conditionPromise(() => extra.getElement().querySelector(".encoding-selector"));
    assert.notEqual(main.getElement().querySelector(".encoding-selector"), null);
    assert.equal(
      extra.getElement().querySelector(".encoding-selector").ownerDocument,
      extra.getDocument(),
    );
  });
});
