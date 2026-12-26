const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { TextBuffer, Disposable } = require("lumine");

describe("Encoding selection ownership", () => {
  let selection;

  beforeEach(() => {
    const EncodingSelection = require("../../lib/encoding-selection");
    selection = new EncodingSelection({ utf8: {}, utf16le: {} });
  });

  afterEach(() => selection.destroy());

  it("serializes and restores only explicit choices through the project index", (t) => {
    const detected = lumine.project.addBuffer(new TextBuffer());
    const manual = lumine.project.addBuffer(new TextBuffer());
    const implicit = lumine.project.addBuffer(new TextBuffer());
    selection.rememberAutomatic(detected, "utf8");
    selection.chooseManual(manual);
    const scan = t.mock.method(lumine.project, "getBuffers");
    const unrelated = t.mock.method(implicit, "getId");
    const state = selection.serializeSessionState();
    assert.deepEqual(state, {
      automaticEncodings: [{ bufferId: detected.getId(), encoding: "utf8" }],
      manualEncodings: [{ bufferId: manual.getId(), encoding: "utf8" }],
    });
    selection.restoreState(state.automaticEncodings, state.manualEncodings);
    assert.equal(selection.isAutomatic(detected), true);
    assert.equal(selection.isAutomatic(manual), false);
    assert.equal(scan.mock.callCount(), 0);
    assert.equal(unrelated.mock.callCount(), 0);
  });

  it("binds a pending choice only to the first live buffer with the restored ID", () => {
    const first = new TextBuffer();
    const second = new TextBuffer();
    const bufferId = first.getId();
    second.id = bufferId;
    const choice = { bufferId, encoding: "utf8" };
    selection.restoreState([choice], [choice]);
    lumine.project.addBuffer(first);
    lumine.project.addBuffer(second);
    assert.equal(selection.isAutomatic(first), false);
    assert.equal(selection.isAutomatic(second), true);
    selection.rememberAutomatic(second, "utf8");
    assert.deepEqual(selection.serializeSessionState(), {
      automaticEncodings: [],
      manualEncodings: [choice],
    });
    first.destroy();
    assert.deepEqual(selection.serializeSessionState(), {
      automaticEncodings: [choice],
      manualEncodings: [],
    });
  });

  it("invalidates selection before a custom file finishes its silent move", async () => {
    let name = "before";
    const gate = Promise.withResolvers();
    const buffer = new TextBuffer();
    buffer.setFile({
      getPath: () => name,
      setPath: () => gate.promise,
      existsSync: () => false,
      onDidChange: () => new Disposable(),
    });
    const token = selection.beginSelection(buffer);
    const move = buffer.relocateFile("after");
    try {
      name = "after";
      assert.equal(selection.isCurrent(buffer, token), false);
      name = "before";
      assert.equal(selection.isCurrent(buffer, token), false);
    } finally {
      gate.resolve();
      await move;
      buffer.destroy();
    }
  });
});
