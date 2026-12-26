const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

describe("EncodingSelector", () => {
  let editor;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));

    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage("encoding-selector");
    editor = await lumine.workspace.open(path.join(__dirname, "../../spec/fixtures", "sample.js"));
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("encoding-selector");
  });

  describe("when encoding-selector:show is triggered", () => {
    it("defaults to Auto Detect with the configured UTF-8 result", async () => {
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await conditionPromise(() =>
        lumine.workspace.getModalPanels().some((panel) => panel.isVisible()),
      );
      const view = lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .getItem();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
      assert.equal(view.getElement().querySelector("li.auto-selected").dataset.encoding, "utf8");
      assert.equal(view.getSelectedItem().id, "detect");
    });

    it("displays a list of all the available encodings", async () => {
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();

      assert.ok(document.body.querySelectorAll(".encoding-selector li").length > 1);
    });

    it("puts the file's encoding under Auto Detect and rules the rest off", async () => {
      editor.setEncoding("utf16le");
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();

      const view = lumine.workspace.getModalPanels()[0].getItem();
      await conditionPromise(() => view.getElement().querySelector(".select-list-separator"));
      const displayedItems = view.getDisplayedItems();
      assert.equal(displayedItems[0].id, "detect");
      assert.equal(displayedItems[1].id, "utf16le");

      const separator = view.getElement().querySelector(".select-list-separator");
      assert.equal(separator.previousElementSibling.dataset.encoding, "utf16le");
      assert.equal(separator.nextElementSibling.dataset.encoding, displayedItems[2].id);
    });

    it("drops the rule once a query ranks the rows instead", async () => {
      editor.setEncoding("utf16le");
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();

      const view = lumine.workspace.getModalPanels()[0].getItem();
      await view.setQuery("utf");

      assert.equal(view.getElement().querySelector(".select-list-separator"), null);
    });

    it("declines a format-owned encoding silently instead of opening the picker", async (t) => {
      editor.isEncodingReadOnly = () => true;
      t.mock.method(lumine.notifications, "addInfo", () => {});

      assert.equal(lumine.commands.dispatch(editor.getElement(), "encoding-selector:show"), null);

      assert.equal(lumine.notifications.addInfo.mock.callCount(), 0);
      assert.ok(lumine.workspace.getModalPanels().length === 0);
    });
  });

  describe("when an encoding is selected", () => {
    it("sets the new encoding on the editor", async () => {
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();

      const encodingListView = lumine.workspace.getModalPanels()[0].getItem();
      await encodingListView.selectItemById("utf16le");
      await encodingListView.confirmSelection();
      assert.equal(editor.getEncoding(), "utf16le");
    });

    it("applies the selection to the file that opened the picker", async () => {
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();
      const encodingListView = lumine.workspace.getModalPanels()[0].getItem();

      const otherEditor = await lumine.workspace.open("");
      await encodingListView.selectItemById("utf16le");
      await encodingListView.confirmSelection();

      assert.equal(editor.getEncoding(), "utf16le");
      assert.equal(otherEditor.getEncoding(), "utf8");
    });
  });

  describe("when Auto Detect is selected", () => {
    it("detects the character set and applies that encoding", async (t) => {
      const encodingChangeHandler = t.mock.fn();
      editor.onDidChangeEncoding(encodingChangeHandler);

      editor.setEncoding("utf16le");
      assert.equal(encodingChangeHandler.mock.callCount(), 1);

      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();

      const encodingListView = lumine.workspace.getModalPanels()[0].getItem();
      await encodingListView.selectItemById("detect");
      await encodingListView.confirmSelection();
      assert.equal(editor.getEncoding(), "utf8");
      assert.equal(encodingChangeHandler.mock.callCount(), 2);
    });

    async function openPicker() {
      lumine.commands.dispatch(editor.getElement(), "encoding-selector:show");
      await lumine.views.getNextUpdatePromise();
      await conditionPromise(() =>
        lumine.workspace.getModalPanels().some((panel) => panel.isVisible()),
      );
      return lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .getItem();
    }

    async function chooseAuto() {
      const view = await openPicker();
      await view.selectItemById("detect");
      await view.confirmSelection();
    }

    it("offers Auto in an unsaved file and restores the configured default without reading disk", async (t) => {
      const sourcePath = editor.getPath();
      editor = await lumine.workspace.open("");
      editor.setEncoding("utf16le");
      const picker = await openPicker();
      await picker.selectItemById("detect");
      const fs = require("fs");
      const read = t.mock.method(fs.promises, "readFile");
      const EncodingListView = require("../../lib/encoding-list-view");
      const detector = t.mock.method(EncodingListView.prototype, "loadDetector");
      await picker.confirmSelection();
      assert.equal(detector.mock.callCount(), 0);
      // Repository watchers may read Git metadata while the action completes;
      // neither the unsaved buffer nor the file it replaced is detector input.
      const inputReads = read.mock.calls
        .map((call) => call.arguments)
        .filter(([file]) => file === sourcePath || file == null);
      assert.deepEqual(inputReads, [], JSON.stringify(inputReads));
      assert.equal(editor.getEncoding(), "utf8");
      const view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
      assert.equal(view.getElement().querySelector("li.auto-selected").dataset.encoding, "utf8");
    });

    it("resolves implicit Auto through a changed global file encoding", async () => {
      const previous = lumine.config.get("editor.fileEncoding");
      try {
        lumine.config.set("editor.fileEncoding", "utf16le");
        editor = await lumine.workspace.open("");
        assert.equal(editor.getEncoding(), "utf16le");
        const view = await openPicker();
        assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
        assert.equal(
          view.getElement().querySelector("li.auto-selected").dataset.encoding,
          "utf16le",
        );
      } finally {
        lumine.config.set("editor.fileEncoding", previous);
      }
    });

    it("uses the grammar-scoped file encoding when restoring unsaved Auto", async () => {
      editor = await lumine.workspace.open("");
      const scopeSelector = "." + editor.getRootScopeDescriptor().getScopesArray()[0];
      const options = { scopeSelector };
      const previous = lumine.config.get("editor.fileEncoding", {
        scope: editor.getRootScopeDescriptor(),
      });
      try {
        lumine.config.set("editor.fileEncoding", "utf16le", options);
        editor.setEncoding("utf8");
        await chooseAuto();
        assert.equal(editor.getEncoding(), "utf16le");
        let view = await openPicker();
        assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
        assert.equal(
          view.getElement().querySelector("li.auto-selected").dataset.encoding,
          "utf16le",
        );
        lumine.workspace
          .getModalPanels()
          .find((panel) => panel.isVisible())
          .hide();
        lumine.config.set("editor.fileEncoding", "utf8", options);
        view = await openPicker();
        assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
        assert.equal(view.getElement().querySelector("li.auto-selected").dataset.encoding, "utf8");
      } finally {
        lumine.config.set("editor.fileEncoding", previous, options);
      }
    });

    it("restores an explicit manual choice equal to the configured default", async () => {
      let view = await openPicker();
      await view.selectItemById("utf8");
      await view.confirmSelection();
      const main = lumine.packages.getActivePackage("encoding-selector").mainModule;
      const saved = main.serializeSessionState();
      main.restoreSessionState({});
      view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
      lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .hide();
      main.restoreSessionState(saved);
      view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "utf8");
      assert.equal(view.getElement().querySelector("li.auto-selected"), null);
    });

    it("keeps the tick on Auto and marks its result separately above the separator", async () => {
      await chooseAuto();
      const view = await openPicker();
      const element = view.getElement();

      assert.deepEqual(
        Array.from(element.querySelectorAll("li.active"), (row) => row.dataset.encoding),
        ["detect"],
      );
      assert.equal(element.querySelector("li.auto-selected").dataset.encoding, "utf8");
      assert.equal(element.querySelectorAll("li.selected").length, 1);
      assert.equal(view.getSelectedItem().id, "detect");
      assert.deepEqual(
        view
          .getDisplayedItems()
          .slice(0, 2)
          .map((item) => item.id),
        ["detect", "utf8"],
      );
      assert.equal(
        element.querySelector(".select-list-separator").previousElementSibling.dataset.encoding,
        "utf8",
      );
    });

    it("clears Auto when the same concrete encoding is chosen manually", async () => {
      await chooseAuto();
      let view = await openPicker();
      await view.selectItemById("utf8");
      await view.confirmSelection();
      view = await openPicker();

      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "utf8");
      assert.equal(view.getElement().querySelectorAll("li.active").length, 1);
      assert.equal(view.getElement().querySelector("li.auto-selected"), null);
      assert.equal(view.getSelectedItem().id, "utf8");
    });

    it("keeps manual choices separate while other buffers default to Auto", async () => {
      await chooseAuto();
      let view = await openPicker();
      await view.selectItemById("utf8");
      await view.confirmSelection();
      const firstEditor = editor;
      editor = await lumine.workspace.open(path.join(__dirname, "../../spec/fixtures", "other.js"));
      view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
      assert.equal(view.getElement().querySelector("li.auto-selected").dataset.encoding, "utf8");
      lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .hide();
      editor = firstEditor;
      await lumine.workspace.open(firstEditor);
      view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "utf8");
    });

    it("restores the automatic choice from serialized package state", async () => {
      await chooseAuto();
      const state = lumine.packages
        .getActivePackage("encoding-selector")
        .mainModule.serializeSessionState();
      const EncodingListView = require("../../lib/encoding-list-view");
      const restored = new EncodingListView({ utf8: { list: "UTF-8" } }, state.automaticEncodings);
      try {
        await restored.toggle(editor);
        assert.equal(
          restored.selectList.getElement().querySelector("li.active").dataset.encoding,
          "detect",
        );
        assert.equal(
          restored.selectList.getElement().querySelector("li.auto-selected").dataset.encoding,
          "utf8",
        );
      } finally {
        await restored.destroy();
      }
    });

    it("keeps a short list in natural order without a pinned separator", async () => {
      const EncodingListView = require("../../lib/encoding-list-view");
      const list = new EncodingListView({
        utf16le: { list: "UTF-16 LE" },
        utf8: { list: "UTF-8" },
      });
      try {
        await list.detectEncoding(editor);
        await list.toggle(editor);
        await lumine.views.getNextUpdatePromise();
        assert.deepEqual(
          list.selectList.getDisplayedItems().map((item) => item.id),
          ["detect", "utf16le", "utf8"],
        );
        assert.equal(list.selectList.getElement().querySelector(".select-list-separator"), null);
        assert.equal(
          list.selectList.getElement().querySelector("li.auto-selected").dataset.encoding,
          "utf8",
        );
      } finally {
        await list.destroy();
      }
    });

    it("restores Auto selection when reopening after a search", async () => {
      await chooseAuto();
      let view = await openPicker();
      await view.setQuery("utf16");
      lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .hide();
      view = await openPicker();
      assert.equal(view.getQuery(), "");
      assert.equal(view.getSelectedItem().id, "detect");
    });

    it("returns to a concrete choice after an external encoding change", async () => {
      await chooseAuto();
      editor.setEncoding("utf16le");
      const view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "utf16le");
      assert.equal(view.getElement().querySelector("li.auto-selected"), null);
    });

    it("replaces the Auto choice when an active package restores project state", async () => {
      await chooseAuto();
      const main = lumine.packages.getActivePackage("encoding-selector").mainModule;
      const saved = main.serializeSessionState();
      main.restoreSessionState({
        manualEncodings: [{ bufferId: editor.getBuffer().getId(), encoding: "utf8" }],
      });
      let view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "utf8");
      lumine.workspace
        .getModalPanels()
        .find((panel) => panel.isVisible())
        .hide();
      main.restoreSessionState(saved);
      view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "detect");
      assert.equal(view.getElement().querySelector("li.auto-selected").dataset.encoding, "utf8");
    });

    it("observes restored Auto choices before the picker has been created", async () => {
      await chooseAuto();
      const saved = lumine.packages
        .getActivePackage("encoding-selector")
        .mainModule.serializeSessionState();
      await lumine.packages.deactivatePackage("encoding-selector");
      await lumine.packages.activatePackage("encoding-selector");
      const main = lumine.packages.getActivePackage("encoding-selector").mainModule;
      main.restoreSessionState(saved);
      editor.setEncoding("utf16le");
      editor.setEncoding("utf8");
      const view = await openPicker();
      assert.equal(view.getElement().querySelector("li.active").dataset.encoding, "utf8");
      assert.equal(view.getElement().querySelector("li.auto-selected"), null);
      assert.deepEqual(main.serializeSessionState().automaticEncodings, []);
    });

    it("allows a manual fallback after detecting the file fails", async (t) => {
      const fs = require("fs");
      const originalReadFile = fs.promises.readFile;
      const readFileFailure = new Error("Cannot read the file.");
      const read = t.mock.method(fs.promises, "readFile", () => Promise.reject(readFileFailure));
      const view = await openPicker();
      await view.selectItemById("detect");
      await assert.rejects(
        view.confirmSelection(),
        (error) => error instanceof Error && error.message === "Cannot read the file.",
      );
      assert.equal(
        lumine.workspace.getModalPanels().some((panel) => panel.isVisible()),
        true,
      );
      read.mock.mockImplementation(originalReadFile);
      await view.selectItemById("utf16le");
      await view.confirmSelection();
      assert.equal(editor.getEncoding(), "utf16le");
      assert.deepEqual(
        lumine.packages.getActivePackage("encoding-selector").mainModule.serializeSessionState()
          .automaticEncodings,
        [],
      );
    });

    it("ignores a pending detection after a newer manual choice", async (t) => {
      const fs = require("fs");
      const EncodingListView = require("../../lib/encoding-list-view");
      const list = new EncodingListView({
        utf8: { list: "UTF-8" },
        utf16le: { list: "UTF-16 LE" },
      });
      let finishRead, beginRead;
      const started = new Promise((resolve) => (beginRead = resolve));
      t.mock.method(fs.promises, "readFile", () => {
        beginRead();
        return new Promise((resolve) => (finishRead = resolve));
      });
      try {
        const detection = list.detectEncoding(editor);
        await started;
        list.editor = editor;
        list.useEncoding({ id: "utf16le" });
        finishRead(Buffer.from("plain ASCII"));
        await detection;
        assert.equal(editor.getEncoding(), "utf16le");
        assert.deepEqual(list.serialize(), []);
      } finally {
        await list.destroy();
      }
    });

    it("does not remember Auto after an unsupported detection", async () => {
      const EncodingListView = require("../../lib/encoding-list-view");
      const list = new EncodingListView({ utf16le: { list: "UTF-16 LE" } });
      try {
        await assert.rejects(
          list.detectEncoding(editor),
          (error) =>
            error instanceof Error &&
            error.message === "The file's encoding could not be detected.",
        );
        assert.equal(editor.getEncoding(), "utf8");
        assert.deepEqual(list.serialize(), []);
      } finally {
        await list.destroy();
      }
    });
  });

  describe("encoding label", () => {
    let encodingStatus;

    beforeEach(async () => {
      encodingStatus = document.querySelector(".encoding-status");

      // Wait for status bar service hook to fire
      while (!encodingStatus || !encodingStatus.textContent) {
        await lumine.views.getNextUpdatePromise();
        encodingStatus = document.querySelector(".encoding-status");
      }
    });

    it("displays the name of the current encoding", () => {
      assert.equal(encodingStatus.textContent, "UTF-8");
    });

    it("keeps a format-owned encoding visible but does not make it clickable", async (t) => {
      editor.isEncodingReadOnly = () => true;
      editor.setEncoding("utf16le");
      editor.setEncoding("utf8");
      await lumine.views.getNextUpdatePromise();

      const eventHandler = t.mock.fn();
      lumine.commands.add("lumine-workspace", "encoding-selector:show", eventHandler);
      encodingStatus.click();

      assert.equal(encodingStatus.textContent, "UTF-8");
      assert.equal(encodingStatus.getAttribute("aria-disabled"), "true");
      assert.equal(encodingStatus.classList.contains("is-read-only"), true);
      assert.equal(eventHandler.mock.callCount(), 0);
      assert.equal(getTooltipText(encodingStatus), "This file format requires UTF-8 encoding.");
    });

    it("hides the label when the current encoding is null", async (t) => {
      t.mock.method(editor, "getEncoding", () => null);
      editor.setEncoding("utf16le");
      await lumine.views.getNextUpdatePromise();
      assert.ok(encodingStatus.offsetHeight === 0);
    });

    describe("when the editor's encoding changes", () => {
      it("displays the new encoding of the editor", async () => {
        assert.equal(encodingStatus.textContent, "UTF-8");
        editor.setEncoding("utf16le");
        await lumine.views.getNextUpdatePromise();
        assert.equal(encodingStatus.textContent, "UTF-16 LE");
      });
    });

    describe("when clicked", () => {
      it("toggles the encoding-selector:show event", (t) => {
        // The tile dispatches at the workspace: a notebook's file editor has
        // no element in the DOM, and the handler resolves the editor itself.
        const eventHandler = t.mock.fn();
        lumine.commands.add("lumine-workspace", "encoding-selector:show", eventHandler);
        encodingStatus.click();
        assert.ok(eventHandler.mock.callCount() > 0);
      });
    });

    describe("when the package is deactivated", () => {
      it("removes the view", async () => {
        await lumine.packages.deactivatePackage("encoding-selector");
        assert.equal(encodingStatus.parentElement, null);
      });

      it("cancels a pending label update", async (t) => {
        const updateSubscription = { dispose: t.mock.fn() };
        t.mock.method(lumine.views, "updateDocument", () => updateSubscription);

        editor.setEncoding("utf16le");
        await lumine.packages.deactivatePackage("encoding-selector");

        assert.ok(updateSubscription.dispose.mock.callCount() > 0);
      });
    });
  });
});

function getTooltipText(element) {
  const [tooltip] = lumine.tooltips.findTooltips(element);
  return tooltip.getTitle();
}
