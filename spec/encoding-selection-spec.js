const { TextBuffer, Disposable } = require("lumine");

describe("Encoding selection ownership", () => {
  let selection;

  beforeEach(() => {
    const EncodingSelection = require("../lib/encoding-selection");
    selection = new EncodingSelection({ utf8: {}, utf16le: {} });
  });

  afterEach(() => selection.destroy());

  it("serializes and restores only explicit choices through the project index", () => {
    const detected = lumine.project.addBuffer(new TextBuffer());
    const manual = lumine.project.addBuffer(new TextBuffer());
    const implicit = lumine.project.addBuffer(new TextBuffer());
    selection.rememberAutomatic(detected, "utf8");
    selection.chooseManual(manual);
    const scan = spyOn(lumine.project, "getBuffers").and.callThrough();
    const unrelated = spyOn(implicit, "getId").and.callThrough();
    const state = selection.serializeSessionState();
    expect(state).toEqual({
      automaticEncodings: [{ bufferId: detected.getId(), encoding: "utf8" }],
      manualEncodings: [{ bufferId: manual.getId(), encoding: "utf8" }],
    });
    selection.restoreState(state.automaticEncodings, state.manualEncodings);
    expect(selection.isAutomatic(detected)).toBeTrue();
    expect(selection.isAutomatic(manual)).toBeFalse();
    expect(scan).not.toHaveBeenCalled();
    expect(unrelated).not.toHaveBeenCalled();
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
    expect(selection.isAutomatic(first)).toBeFalse();
    expect(selection.isAutomatic(second)).toBeTrue();
    selection.rememberAutomatic(second, "utf8");
    expect(selection.serializeSessionState()).toEqual({
      automaticEncodings: [],
      manualEncodings: [choice],
    });
    first.destroy();
    expect(selection.serializeSessionState()).toEqual({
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
      expect(selection.isCurrent(buffer, token)).toBeFalse();
      name = "before";
      expect(selection.isCurrent(buffer, token)).toBeFalse();
    } finally {
      gate.resolve();
      await move;
      buffer.destroy();
    }
  });
});
