const { CompositeDisposable } = require("lumine");

// Selection provenance belongs to the buffer lifecycle, independently of
// whether the picker has ever been opened in this window.
module.exports = class EncodingSelection {
  constructor(encodings, records = [], manualRecords = []) {
    this.encodings = encodings;
    this.destroyed = false;
    this.bufferSubscriptions = new Map();
    this.choices = new Map();
    this.pendingChoices = new Map();
    this.selections = new WeakMap();
    this.disposables = new CompositeDisposable(
      lumine.project.onDidAddBuffer((buffer) => this.observeBuffer(buffer)),
      // Deserialization replaces the buffer set without emitting did-add-buffer,
      // then publishes its project paths. Observe those restored instances too.
      lumine.project.onDidChangePaths(() => this.observeProjectBuffers()),
    );
    this.observeProjectBuffers();
    this.restoreState(records, manualRecords);
  }

  restoreState(records = [], manualRecords = []) {
    this.selections = new WeakMap();
    this.choices.clear();
    this.pendingChoices.clear();
    this.restoreChoices(records, false);
    this.restoreChoices(manualRecords, true);
  }

  // Only a serialized choice uses an ID. During project restoration several
  // live buffers can temporarily share it, but only one owns the choice.
  restoreChoices(records, manual) {
    if (!Array.isArray(records)) return;
    for (const entry of records) {
      if (typeof entry?.bufferId !== "string" || !this.encodings[entry.encoding]) continue;
      const buffer = lumine.project.findBufferForId(entry.bufferId);
      const choice = { manual, encoding: entry.encoding };
      if (buffer) this.choices.set(buffer, choice);
      else this.pendingChoices.set(entry.bufferId, choice);
    }
  }

  getDefaultEncoding(buffer) {
    const scope = buffer?.getLanguageMode?.()?.rootScopeDescriptor;
    const encoding = normalizeEncoding(
      lumine.config.get("editor.fileEncoding", scope ? { scope } : {}),
    );
    return this.encodings[encoding] ? encoding : "utf8";
  }

  observeProjectBuffers() {
    if (this.destroyed) return;
    const buffers = new Set(lumine.project.getBuffers());
    for (const buffer of this.bufferSubscriptions.keys()) {
      if (!buffers.has(buffer)) this.releaseBuffer(buffer);
    }
    for (const buffer of buffers) this.observeBuffer(buffer);
  }

  releaseBuffer(buffer) {
    this.bufferSubscriptions.get(buffer)?.dispose();
    this.bufferSubscriptions.delete(buffer);
    this.choices.delete(buffer);
    this.selections.delete(buffer);
  }

  observeBuffer(buffer) {
    if (this.destroyed || buffer.isDestroyed()) return;
    if (this.pendingChoices.size) {
      const id = buffer.getId();
      const choice = this.pendingChoices.get(id);
      if (choice && lumine.project.findBufferForId(id) === buffer) {
        this.choices.set(buffer, choice);
        this.pendingChoices.delete(id);
      }
    }
    if (this.bufferSubscriptions.has(buffer)) return;
    const subscription = new CompositeDisposable(
      buffer.onDidChangeEncoding(() => this.didChangeEncoding(buffer)),
      buffer.onDidChangePath(() => this.didChangePath(buffer)),
      buffer.onDidDestroy(() => this.releaseBuffer(buffer)),
    );
    this.bufferSubscriptions.set(buffer, subscription);
  }

  chooseManual(buffer) {
    if (this.destroyed || buffer.isDestroyed()) return;
    this.observeBuffer(buffer);
    this.selections.delete(buffer);
    this.choices.set(buffer, { manual: true });
  }

  didChangeEncoding(buffer) {
    // Factory initialization and scoped config changes may update an implicit
    // Auto buffer before any picker exists. A prior manual choice stays manual.
    if (
      !this.choices.has(buffer) &&
      normalizeEncoding(buffer.getEncoding()) === this.getDefaultEncoding(buffer)
    ) {
      this.selections.delete(buffer);
    } else {
      this.chooseManual(buffer);
    }
  }

  didChangePath(buffer) {
    if (this.choices.has(buffer)) this.chooseManual(buffer);
    else this.selections.delete(buffer);
  }

  isAutomatic(buffer) {
    this.observeBuffer(buffer);
    const choice = this.choices.get(buffer);
    if (choice?.manual) return false;
    const encoding = normalizeEncoding(buffer.getEncoding());
    return encoding === (choice?.encoding ?? this.getDefaultEncoding(buffer));
  }

  beginSelection(buffer) {
    this.observeBuffer(buffer);
    const token = { pathRevision: buffer.getPathRevision() };
    this.selections.set(buffer, token);
    return token;
  }

  isCurrent(buffer, token) {
    return (
      !this.destroyed &&
      !buffer.isDestroyed() &&
      token === this.selections.get(buffer) &&
      token.pathRevision === buffer.getPathRevision()
    );
  }

  rememberAutomatic(buffer, encoding) {
    if (
      this.destroyed ||
      buffer.isDestroyed() ||
      normalizeEncoding(buffer.getEncoding()) !== encoding
    )
      return;
    this.observeBuffer(buffer);
    this.selections.delete(buffer);
    this.choices.set(buffer, { manual: false, encoding });
  }

  rememberDefault(buffer) {
    if (this.destroyed || buffer.isDestroyed()) return;
    this.observeBuffer(buffer);
    this.selections.delete(buffer);
    this.choices.delete(buffer);
  }

  serializeSessionState() {
    const automaticEncodings = [];
    const manualEncodings = [];
    for (const [buffer, choice] of this.choices) {
      if (buffer.isDestroyed()) continue;
      const bufferId = buffer.getId();
      if (lumine.project.findBufferForId(bufferId) !== buffer) continue;
      const encoding = normalizeEncoding(buffer.getEncoding());
      if (!this.encodings[encoding] || (!choice.manual && encoding !== choice.encoding)) continue;
      const records = choice.manual ? manualEncodings : automaticEncodings;
      records.push({ bufferId, encoding });
    }
    return { automaticEncodings, manualEncodings };
  }

  destroy() {
    this.destroyed = true;
    this.selections = new WeakMap();
    this.disposables.dispose();
    for (const subscription of this.bufferSubscriptions.values()) subscription.dispose();
    this.bufferSubscriptions.clear();
    this.choices.clear();
    this.pendingChoices.clear();
  }
};

function normalizeEncoding(encoding) {
  return String(encoding ?? "")
    .toLowerCase()
    .replace(/[^0-9a-z]|:\d{4}$/g, "");
}
