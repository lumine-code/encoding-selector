const fs = require("fs");
const { CompositeDisposable } = require("lumine");
const EncodingSelection = require("./encoding-selection");

let detectorPromise;

function loadDetector() {
  if (!detectorPromise) {
    detectorPromise = import("jschardet")
      .then((module) => module.default ?? module)
      .catch((error) => {
        detectorPromise = null;
        throw error;
      });
  }
  return detectorPromise;
}

module.exports = class EncodingListView {
  constructor(
    encodings,
    automaticEncodings = [],
    selectionModel = null,
    window = lumine.workspace.getMainWindow(),
  ) {
    this.encodings = encodings;
    this.window = window;
    this.disposables = new CompositeDisposable();
    this.selectionModel = selectionModel || new EncodingSelection(encodings, automaticEncodings);
    this.ownsSelectionModel = selectionModel == null;
    this.openGeneration = 0;
    this.destroyed = false;
    this.selectListHost = lumine.workspace.addSelectList(
      {
        itemsClassList: ["mark-active"],
        items: [],
        getItemId: (encoding) => encoding.id,
        search: { getFilterText: (encoding) => encoding.name },
        renderItem: (encoding, { highlight }) => {
          return {
            className: this.automatic
              ? encoding.id === "detect"
                ? "active"
                : encoding.id === this.currentEncoding
                  ? "auto-selected"
                  : null
              : encoding.id === this.currentEncoding
                ? "active"
                : null,
            primary: highlight(encoding.name),
            didRender: (element) => {
              element.dataset.encoding = encoding.id;
            },
          };
        },
        commands: {
          "encoding-selector:use-selected-encoding": {
            description: "Use the selected character encoding for the current file.",
            isAvailable: () =>
              Boolean(
                this.editor && !this.editor.isDestroyed() && !this.editor.isEncodingReadOnly?.(),
              ),
            didDispatch: (event) =>
              this.useEncoding(event.detail.item, event.detail.signal, event.detail),
          },
        },
        actions: [
          {
            command: "encoding-selector:use-selected-encoding",
            context: "item",
            primary: true,
            disposition: "close",
          },
        ],
      },
      { className: "encoding-selector", crumb: "Encodings", window },
    );
    this.selectList = this.selectListHost.getModel();
    this.disposables.add(
      this.selectListHost.onDidHide(() => {
        this.openGeneration++;
        this.clearEditor();
      }),
      this.selectListHost.onDidCancel(() => {
        this.openGeneration++;
        this.clearEditor();
      }),
    );
  }

  destroy() {
    this.destroyed = true;
    this.openGeneration++;
    this.clearEditor();
    this.disposables.dispose();
    if (this.ownsSelectionModel) this.selectionModel.destroy();
    return this.selectListHost.destroy();
  }

  serialize() {
    return this.selectionModel.serializeSessionState().automaticEncodings;
  }

  cancel() {
    this.selectListHost.cancel();
  }

  clearEditor() {
    this.readController?.abort();
    this.opening = false;
    this.editorDestroySubscription?.dispose();
    this.editorDestroySubscription = null;
    this.currentEncoding = null;
    this.editor = null;
  }

  async toggle(editor = lumine.workspace.getActiveFileTextEditor()) {
    if (this.selectListHost.isVisible() || (this.opening && this.editor === editor)) {
      this.cancel();
    } else if (editor) {
      const generation = ++this.openGeneration;
      this.clearEditor();
      this.opening = true;
      this.editor = editor;
      this.editorDestroySubscription = editor.onDidDestroy(() => {
        this.openGeneration++;
        this.clearEditor();
        this.selectListHost.cancel();
      });
      this.currentEncoding = editor.getEncoding();
      const buffer = editor.getBuffer();
      this.automatic = this.selectionModel.isAutomatic(buffer);
      const encodingItems = [{ id: "detect", name: "Auto Detect" }];

      for (let id in this.encodings) {
        encodingItems.push({ id, name: this.encodings[id].list });
      }

      const initialId =
        this.automatic && encodingItems[0]?.id === "detect" ? "detect" : this.currentEncoding;

      try {
        await this.selectList.update({
          query: "",
          items: encodingItems,
          overflowSections: this.sectionsForCurrentEncoding(encodingItems),
          selection: {
            initial: encodingItems.some((item) => item.id === initialId)
              ? { id: initialId }
              : { mode: "first" },
          },
        });
      } catch (error) {
        if (generation !== this.openGeneration) return;
        this.clearEditor();
        throw error;
      }
      if (this.destroyed || editor.isDestroyed() || generation !== this.openGeneration) return;
      this.opening = false;
      return this.selectListHost.show();
    }
  }

  /**
   * When scrolling is needed, moves the current encoding under "Auto Detect" — or to
   * the top when the file is unsaved and there is no "Auto Detect" row — so
   * the head of the list is what the picker was opened over.
   * @param {Array} items - The encoding rows
   * @returns {Array} Sections that keep the opening choices together
   */
  sectionsForCurrentEncoding(items) {
    const head = items[0]?.id === "detect" ? 1 : 0;
    const index = items.findIndex((encoding) => encoding.id === this.currentEncoding);
    if (index < head) return [{ id: "encodings", items }];
    const ordered = items.slice();
    const [current] = ordered.splice(index, 1);
    ordered.splice(head, 0, current);
    const boundary = head + 1;
    if (boundary >= ordered.length) return [{ id: "encodings", items: ordered }];
    return [
      { id: "current", items: ordered.slice(0, boundary) },
      { id: "available", items: ordered.slice(boundary) },
    ];
  }

  async useEncoding(encoding, signal, { keepOpen = false } = {}) {
    const editor = this.editor;
    const generation = this.openGeneration;
    if (!editor || editor.isDestroyed() || editor.isEncodingReadOnly?.()) return false;
    const buffer = editor.getBuffer();
    const wasLossy = buffer.hasDecodingErrors?.();
    if (encoding.id === "detect") {
      await this.detectEncoding(editor, signal);
    } else {
      this.readController?.abort();
      if (wasLossy) await this.reopenWithEncoding(editor, encoding.id, signal);
      this.selectionModel.chooseManual(buffer);
      if (!wasLossy) editor.setEncoding(encoding.id);
    }
    // A retained picker continues to own its opening editor. A cancellation or
    // a newer opening already replaced this context.
    const stillLossy = wasLossy && buffer.hasDecodingErrors();
    if ((keepOpen || stillLossy) && this.editor === editor && generation === this.openGeneration) {
      this.currentEncoding = editor.getEncoding();
      this.automatic = this.selectionModel.isAutomatic(buffer);
      await this.selectList.update({
        overflowSections: this.sectionsForCurrentEncoding(this.selectList.getItems()),
      });
    }
    if (stillLossy) {
      throw new Error("Some bytes could not be decoded. Choose a different encoding.");
    }
  }

  async reopenWithEncoding(editor, encoding, signal) {
    signal?.throwIfAborted();
    const buffer = editor.getBuffer();
    const generation = this.openGeneration;
    const token = this.selectionModel.beginSelection(buffer);
    const revision = buffer.getTextRevision();
    const cancelled = () => new DOMException("Reopen cancelled.", "AbortError");
    if (buffer.getFileState() !== "unmodified") {
      const response = await this.window.confirm({
        message: `Reopen this file using ${this.encodings[encoding].list}?`,
        detail: "Reopening reads the original bytes from disk and discards your unsaved changes.",
        buttons: ["Discard Changes and Reopen", "Cancel"],
        defaultId: 1,
        cancelId: 1,
      });
      if (response !== 0) throw cancelled();
    }
    signal?.throwIfAborted();
    if (
      this.destroyed ||
      generation !== this.openGeneration ||
      editor.isDestroyed() ||
      editor.isEncodingReadOnly?.() ||
      !this.selectionModel.isCurrent(buffer, token) ||
      revision !== buffer.getTextRevision()
    ) {
      throw cancelled();
    }
    const reopened = await buffer.reopenWithEncoding(encoding, { signal });
    if (
      !reopened ||
      this.destroyed ||
      editor.isDestroyed() ||
      generation !== this.openGeneration ||
      buffer.getPathRevision() !== token.pathRevision
    ) {
      throw cancelled();
    }
    signal?.throwIfAborted();
  }

  async detectEncoding(editor = this.editor, signal) {
    const filePath = editor?.getPath?.();
    if (!editor || editor.isDestroyed() || this.destroyed || signal?.aborted) return;
    const buffer = editor.getBuffer();
    const restoreDefault = () => {
      const encoding = this.selectionModel.getDefaultEncoding(buffer);
      editor.setEncoding(encoding);
      this.selectionModel.rememberDefault(buffer);
    };
    if (!filePath) return restoreDefault();
    this.readController?.abort();
    const token = this.selectionModel.beginSelection(buffer);
    const generation = this.openGeneration;
    const isCurrent = () =>
      !this.destroyed &&
      !signal?.aborted &&
      !editor.isDestroyed() &&
      !editor.isEncodingReadOnly?.() &&
      editor.getPath() === filePath &&
      generation === this.openGeneration &&
      this.selectionModel.isCurrent(buffer, token);
    let detector, contents, read;
    try {
      detector = await this.loadDetector();
      if (!isCurrent()) return;
      read = this.readController = new AbortController();
      contents = await fs.promises.readFile(filePath, {
        signal: signal ? AbortSignal.any([signal, read.signal]) : read.signal,
      });
    } catch (error) {
      if (!isCurrent() || read?.signal.aborted) return;
      if (read && error.code === "ENOENT") return restoreDefault();
      throw error;
    } finally {
      if (read && this.readController === read) this.readController = null;
    }
    if (!isCurrent() || read.signal.aborted) return;
    let { encoding } = detector.detect(contents) || {};
    if (encoding === "ascii") encoding = "utf8";

    // Auto records the last successful detection for this buffer. A manual
    // selection, even of the same value, clears that choice. Detection remains
    // explicit so unsaved edits never trigger another read of the disk file.
    const id = encoding?.toLowerCase().replace(/[^0-9a-z]|:\d{4}$/g, "");
    if (!this.encodings[id]) throw new Error("The file's encoding could not be detected.");
    if (buffer.hasDecodingErrors?.()) await this.reopenWithEncoding(editor, id, signal);
    else editor.setEncoding(id);
    if (buffer.getPathRevision() === token.pathRevision)
      this.selectionModel.rememberAutomatic(buffer, id);
  }

  loadDetector() {
    return loadDetector();
  }
};
