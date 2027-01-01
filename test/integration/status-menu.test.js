const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("encoding-selector status action menu", () => {
  let editor;
  const tile = () => lumine.workspace.getElement().querySelector(".encoding-status");
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage("encoding-selector");
    editor = await lumine.workspace.open();
    editor.setText("first\nsecond\n");
    await conditionPromise(() => tile() && tile().style.display !== "none");
    await lumine.views.getNextUpdatePromise();
    editor.getElement().focus();
  });
  afterEach(async () => {
    await lumine.workspace.discardEditorWindows();
    await lumine.packages.deactivatePackage("encoding-selector");
  });

  for (const hover of [false, true]) {
    it(
      "releases the previous file shortcut when switching to a preview " +
        (hover ? "after creating its tooltip" : "with the tooltip still lazy"),
      async () => {
        const element = tile();
        if (hover) assert.equal(lumine.tooltips.findTooltips(element).length, 1);
        const preview = document.createElement("div");
        preview.tabIndex = -1;
        await lumine.workspace.open({ getTitle: () => "Preview", element: preview });
        await lumine.views.getNextUpdatePromise();
        assert.equal(element.style.display, "none");
        assert.equal(lumine.tooltips.findTooltips(element).length, 0);
        assert.equal(element.dataset.encoding, undefined);
        assert.equal(element.textContent, "");
        editor.destroy();
        const next = await lumine.workspace.open();
        next.setEncoding("utf16le");
        await lumine.views.getNextUpdatePromise();
        assert.equal(element.style.display, "");
        assert.equal(element.dataset.encoding, "utf16le");
        const tips = lumine.tooltips.findTooltips(element);
        assert.equal(tips.length, 1);
        assert.ok(
          tips[0].options.keyBindingTarget === next.getElement(),
          "shortcut targets the new editor",
        );
        next.destroy();
        await lumine.views.getNextUpdatePromise();
        assert.equal(lumine.tooltips.findTooltips(element).length, 0);
      },
    );
  }

  it("removes a tooltip for an unknown encoding, then follows a new encoding", async (t) => {
    const element = tile();
    const encoding = t.mock.method(editor, "getEncoding", () => null);
    editor.setEncoding("utf16le");
    await lumine.views.getNextUpdatePromise();
    assert.equal(element.style.display, "none");
    assert.equal(lumine.tooltips.findTooltips(element).length, 0);
    encoding.mock.restore();
    editor.setEncoding("windows1258");
    await lumine.views.getNextUpdatePromise();
    assert.equal(element.textContent, "Windows 1258");
    assert.equal(lumine.tooltips.findTooltips(element).length, 1);
  });

  it("shows the owned encoding shortcut and suppresses it without a file editor", async () => {
    const element = tile();
    const menu = lumine.contextMenu.templateForElement(element);
    const label = process.platform === "darwin" ? "⇧⌘U" : "Ctrl+Shift+U";
    assert.equal(menu[0].keyBindingLabel, label);
    const popup = lumine.contextMenu.show(element, menu);
    try {
      assert.equal(popup.element.querySelector(".menu-item-keystroke").textContent, label);
    } finally {
      popup.close();
    }
    const preview = document.createElement("div");
    preview.tabIndex = -1;
    await lumine.workspace.open({
      getTitle: () => "Preview",
      element: preview,
    });
    preview.focus();
    assert.equal(lumine.contextMenu.templateForElement(element)[0].keyBindingLabel, undefined);
  });

  it("offers the primary mouse action and ignores right button clicks", (t) => {
    const element = tile();
    assert.equal(element.hasAttribute("data-context-menu-boundary"), true);
    const commands = lumine.contextMenu.templateForElement(element).map((item) => item.command);
    assert.ok(commands.includes("encoding-selector:show"));
    const [tooltip] = lumine.tooltips.findTooltips(element);
    assert.ok(tooltip.getTitle().includes("Click to"));
    assert.ok(!tooltip.getTitle().includes("tooltip-composite"));
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});
    element.dispatchEvent(new MouseEvent("click", { button: 2, bubbles: true }));
    lumine.contextMenu.templateForElement(element);
    assert.equal(dispatch.mock.callCount(), 0);
    element.click();
    assert.deepEqual(globalThis.callArgs(dispatch), [[element, "encoding-selector:show"]]);
  });

  it("retires the tile click handler and its menu on deactivation", async (t) => {
    const element = tile();
    await lumine.packages.deactivatePackage("encoding-selector");
    const dispatch = t.mock.method(lumine.commands, "dispatch", () => {});
    element.click();
    assert.equal(dispatch.mock.callCount(), 0);
    assert.ok(
      !lumine.contextMenu
        .templateForElement(element)
        .map((item) => item.command)
        .includes("encoding-selector:show"),
    );
  });

  it("disables the picker while the format owns encoding", () => {
    editor.isEncodingReadOnly = () => true;
    assert.equal(lumine.contextMenu.templateForElement(tile())[0].enabled, false);
    editor.isEncodingReadOnly = () => false;
    assert.equal(lumine.contextMenu.templateForElement(tile())[0].enabled, true);
  });
  it("validates the saved focus's file instead of the active split's file", async () => {
    const firstPane = lumine.workspace.paneForItem(editor);
    firstPane.splitRight();
    const other = await lumine.workspace.open();
    other.isEncodingReadOnly = () => true;
    try {
      assert.equal(lumine.workspace.getActiveFileTextEditor(), other);
      const menu = () =>
        lumine.contextMenu.templateForEvent({ target: tile() }, { focusTarget: editor.element });
      assert.equal(lumine.workspace.resolveCommandContext(editor.element).fileEditor, editor);
      assert.equal(menu()[0].enabled, true);
      editor.isEncodingReadOnly = () => true;
      other.isEncodingReadOnly = () => false;
      assert.equal(menu()[0].enabled, false);
    } finally {
      other.destroy();
    }
  });

  it("uses the focused cell's shortcut while the command still operates on its backing file", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const file = lumine.workspace.buildTextEditor();
    const cell = lumine.workspace.buildTextEditor();
    file.getElement().setAttribute("data-menu-owner", "file");
    cell.getElement().setAttribute("data-menu-owner", "cell");
    const host = extra.getDocument().createElement("div");
    host.getFileTextEditor = () => file;
    host.getActiveEmbeddedTextEditor = () => cell;
    host.onDidChangeActiveTextEditors = () => ({ dispose() {} });
    host.append(cell.getElement());
    extra.getEditorContainer().getActivePane().activateItem(host, { activatePane: true });
    const keys = lumine.keymaps.add(
      "encoding-status-file-owner-spec",
      {
        'lumine-text-editor[data-menu-owner="file"]': { "ctrl-alt-1": "encoding-selector:show" },
        'lumine-text-editor[data-menu-owner="cell"]': { "ctrl-alt-2": "encoding-selector:show" },
      },
      100,
    );
    try {
      cell.getElement().focus();
      const remote = extra.getElement().querySelector(".encoding-status");
      assert.equal(
        lumine.contextMenu.templateForElement(remote)[0].keyBindingLabel,
        process.platform === "darwin" ? "⌃⌥2" : "Ctrl+Alt+2",
      );
      editor.getElement().focus();
      assert.equal(
        lumine.contextMenu.templateForElement(tile())[0].keyBindingLabel,
        process.platform === "darwin" ? "⇧⌘U" : "Ctrl+Shift+U",
      );
    } finally {
      keys.dispose();
      await extra.getEditorContainer().getActivePane().destroyItem(host, true);
      cell.destroy();
      file.destroy();
    }
  });
});
