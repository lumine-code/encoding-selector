const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const windowService = require("../helpers/window-service");
describe("Encoding selector status lifetime", () => {
  let main, editor, hub, consumer, bars, providers, StatusBarView;
  const tiles = (bar) =>
    bar.getRightTiles().filter((tile) => tile.getItem().matches?.(".encoding-status"));
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    StatusBarView = lumine.packages.getActivePackage("status-bar").mainModule.statusBar.constructor;
    main = (await lumine.packages.activatePackage("encoding-selector")).mainModule;
    editor = await lumine.workspace.open();
    hub = new lumine.packages.serviceHub.constructor();
    consumer = hub.consume("status-bar", "^2.0.0", (bar) => main.consumeStatusBar(bar));
    bars = [];
    providers = [];
  });
  afterEach(async () => {
    consumer.dispose();
    providers.forEach((provider) => provider.dispose());
    await lumine.packages.deactivatePackage("encoding-selector");
    bars.forEach((bar) => bar.destroy());
  });
  function provide(bar) {
    if (!bar) {
      bar = new StatusBarView();
      bars.push(bar);
      globalThis.attachToDOM(bar.element);
    }
    const provider = hub.provide("status-bar", "2.0.0", windowService(bar));
    providers.push(provider);
    return { bar, provider };
  }

  it("shares an exact payload until its final lease is withdrawn", () => {
    const first = provide(),
      second = provide(first.bar);
    assert.equal(tiles(first.bar).length, 1);
    first.provider.dispose();
    assert.equal(tiles(first.bar).length, 1);
    second.provider.dispose();
    assert.equal(tiles(first.bar).length, 0);
  });

  it("retires every status view and tooltip on package deactivation", async () => {
    const first = provide(),
      second = provide();
    await lumine.views.getNextUpdatePromise();
    const elements = [first.bar, second.bar].map((bar) => tiles(bar)[0].getItem());

    await lumine.packages.deactivatePackage("encoding-selector");

    for (const bar of [first.bar, second.bar]) assert.equal(tiles(bar).length, 0);
    for (const element of elements) {
      assert.equal(element.isConnected, false);
      assert.deepEqual(lumine.tooltips.findTooltips(element), []);
    }
  });

  it("names Windows 1258 consistently in the actual status tile and picker", async () => {
    const { bar } = provide();
    editor.setEncoding("windows1258");
    await lumine.views.getNextUpdatePromise();
    assert.equal(tiles(bar)[0].getItem().textContent, "Windows 1258");
    await lumine.commands.dispatch(editor.element, "encoding-selector:show");
    const panel = lumine.workspace.getModalPanels().find((item) => item.isVisible());
    const row = panel
      .getItem()
      .getItems()
      .find((item) => item.id === "windows1258");
    assert.equal(row.name, "Vietnamese (Windows 1258)");
  });

  it("retires a tile returned after package deactivation during allocation", (t) => {
    const bar = new StatusBarView();
    bars.push(bar);
    globalThis.attachToDOM(bar.element);
    const add = bar.addRightTile.bind(bar);
    t.mock.method(bar, "addRightTile", (options) => {
      const tile = add(options);
      main.deactivate();
      return tile;
    });
    provide(bar);
    assert.equal(tiles(bar).length, 0);
  });

  it("keeps a later same-payload activation alive when its old lease ends", async () => {
    const first = provide();
    await lumine.packages.deactivatePackage("encoding-selector");
    main = (await lumine.packages.activatePackage("encoding-selector")).mainModule;
    const current = provide(first.bar);
    first.provider.dispose();
    assert.equal(tiles(current.bar).length, 1);
  });

  it("does not destroy a replacement picker created from an old tile disposer", async (t) => {
    const first = provide();
    const tile = tiles(first.bar)[0];
    const destroy = tile.destroy.bind(tile);
    let opening;
    t.mock.method(tile, "destroy", () => {
      main.activate();
      opening = lumine.commands.dispatch(editor.element, "encoding-selector:show");
      provide(first.bar);
      destroy();
    });

    main.deactivate();
    await opening;

    assert.equal(
      lumine.workspace.getModalPanels().some((panel) => panel.isVisible()),
      true,
    );
    assert.equal(tiles(first.bar).length, 1);
  });

  it("waits for a visible bar and reconnects only the live activation", async () => {
    const bar = lumine.packages.getActivePackage("status-bar").mainModule.statusBar;
    const visible = lumine.config.get("status-bar.isVisible");
    try {
      lumine.config.set("status-bar.isVisible", false);
      await lumine.packages.deactivatePackage("encoding-selector");
      main = (await lumine.packages.activatePackage("encoding-selector")).mainModule;
      assert.equal(tiles(bar).length, 0);
      await lumine.packages.deactivatePackage("encoding-selector");
      main = (await lumine.packages.activatePackage("encoding-selector")).mainModule;
      assert.equal(tiles(bar).length, 0);
      lumine.config.set("status-bar.isVisible", true);
      assert.equal(tiles(bar).length, 1);
      const [tile] = tiles(bar);
      lumine.config.set("status-bar.isVisible", false);
      lumine.config.set("status-bar.isVisible", true);
      assert.deepEqual(tiles(bar), [tile]);
    } finally {
      lumine.config.set("status-bar.isVisible", visible);
    }
  });

  it("ignores a delayed window factory after its delivery retires", () => {
    let mount;
    const delivery = { live: true };
    const bar = new StatusBarView();
    bars.push(bar);
    const lease = main.consumeStatusBar(
      {
        observeWindows(create) {
          mount = create;
          return { dispose() {} };
        },
      },
      delivery,
    );
    delivery.live = false;
    const late = mount(bar, { editorContainer: lumine.workspace });
    try {
      assert.equal(tiles(bar).length, 0);
    } finally {
      late.dispose();
      lease.dispose();
    }
  });
});
