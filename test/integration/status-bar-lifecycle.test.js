const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const windowService = require("../helpers/window-service");
describe("column-selection status-bar connection lifetime", () => {
  let main, hub, consumer, StatusBarView, bars, providers;
  const widget = (bar) =>
    bar
      .getRightTiles()
      .find((tile) => tile.getItem().classList?.contains("column-selection-icon"))
      ?.getItem();
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.views.getView(lumine.workspace));
    await lumine.packages.activatePackage("status-bar");
    ({ mainModule: main } = await lumine.packages.activatePackage("column-selection"));
    main.deactivateStatusBar();
    StatusBarView = lumine.packages.getActivePackage("status-bar").mainModule.statusBar.constructor;
    hub = new lumine.packages.serviceHub.constructor();
    consumer = hub.consume("status-bar", "^2.0.0", (service) => main.consumeStatusBar(service));
    bars = [];
    providers = [];
  });
  afterEach(async () => {
    consumer.dispose();
    providers.forEach((provider) => provider.dispose());
    await lumine.packages.deactivatePackage("column-selection");
    for (const bar of bars) {
      for (const tile of bar.getRightTiles().slice()) tile.destroy();
      bar.destroy();
    }
  });
  function provide(bar) {
    if (!bar) {
      bar = new StatusBarView();
      bars.push(bar);
      globalThis.attachToDOM(bar.element);
    }
    const provider = hub.provide("status-bar", "2.0.0", windowService(bar));
    providers.push(provider);
    return { bar, provider, element: widget(bar) };
  }
  it("renders the current modes once per widget, including after reconnecting", (t) => {
    main.toggleSticky();
    main.togglePicker();
    const create = main.createSwitch.bind(main);
    t.mock.method(main, "createSwitch", (window) => {
      const item = create(window);
      t.mock.method(item, "updateSticky");
      t.mock.method(item, "updatePicker");
      return item;
    });
    for (let i = 0; i < 2; i++) {
      const { provider, element } = provide();
      assert.equal(element.getAttribute("aria-pressed"), "true");
      assert.ok(element.querySelector(".icon").classList.contains("picker"));
      assert.equal(element.updateSticky.mock.callCount(), 1);
      assert.equal(element.updatePicker.mock.callCount(), 1);
      provider.dispose();
    }
  });

  it("uses the same menu registration across live controls and retires only the old target", (t) => {
    const add = t.mock.method(lumine.contextMenu, "add");
    const first = provide();
    const second = provide();
    const commands = (entry) =>
      lumine.contextMenu.templateForElement(entry.element).map((item) => item.command);
    const expected = ["column-selection:sticky", "column-selection:picker"];
    assert.deepEqual(commands(first), expected);
    assert.deepEqual(commands(second), expected);
    first.provider.dispose();
    assert.deepEqual(commands(first), []);
    assert.deepEqual(commands(second), expected);
    assert.equal(
      add.mock.calls.some(({ arguments: [map] }) => map[".column-selection-icon"]),
      false,
    );
  });

  it("owns distinct provider widgets and releases the old edge only", () => {
    const first = provide(),
      second = provide();
    assert.equal(first.bar.getRightTiles().length, 1);
    assert.equal(second.bar.getRightTiles().length, 1);
    first.provider.dispose();
    assert.equal(first.bar.getRightTiles().length, 0);
    assert.equal(second.bar.getRightTiles().length, 1);
    assert.deepEqual(lumine.tooltips.findTooltips(first.element), []);
    if (second.element) assert.equal(lumine.tooltips.findTooltips(second.element).length, 1);
  });
  it("shares one widget until the last identical-payload lease ends", () => {
    const first = provide(),
      second = provide(first.bar);
    assert.equal(first.bar.getRightTiles().length, 1);
    assert.equal(second.element, first.element);
    first.provider.dispose();
    assert.equal(first.bar.getRightTiles().length, 1);
    second.provider.dispose();
    assert.equal(first.bar.getRightTiles().length, 0);
    assert.deepEqual(lumine.tooltips.findTooltips(first.element), []);
  });
  it("keeps global mode state visible in every owned widget", () => {
    const first = provide(),
      second = provide();
    main.toggleSticky();
    main.togglePicker();
    for (const bar of [first.bar, second.bar]) {
      assert.equal(widget(bar).querySelector(".icon").classList.contains("sticky"), true);
      assert.equal(widget(bar).querySelector(".icon").classList.contains("picker"), true);
    }
    lumine.config.set("column-selection.statusBar", false);
    assert.equal(first.bar.getRightTiles().length, 0);
    assert.equal(second.bar.getRightTiles().length, 0);
    lumine.config.set("column-selection.statusBar", true);
    for (const bar of [first.bar, second.bar]) {
      assert.equal(widget(bar).querySelector(".icon").classList.contains("sticky"), true);
      assert.equal(widget(bar).querySelector(".icon").classList.contains("picker"), true);
    }
  });
  it("retires every widget and tooltip on deactivation", async () => {
    const first = provide(),
      second = provide();
    await lumine.packages.deactivatePackage("column-selection");
    for (const entry of [first, second]) {
      assert.equal(entry.bar.getRightTiles().length, 0);
      if (entry.element) assert.deepEqual(lumine.tooltips.findTooltips(entry.element), []);
    }
  });
  it("protects a new activation from an old identical-payload lease", async () => {
    const old = provide();
    await lumine.packages.deactivatePackage("column-selection");
    ({ mainModule: main } = await lumine.packages.activatePackage("column-selection"));
    main.deactivateStatusBar();
    const current = provide(old.bar);
    old.provider.dispose();
    assert.equal(old.bar.getRightTiles().length, 1);
    assert.equal(widget(old.bar), current.element);
    current.provider.dispose();
    assert.equal(old.bar.getRightTiles().length, 0);
  });
  it("reflects global mode changes made while its widget is being added", (t) => {
    const bar = new StatusBarView();
    bars.push(bar);
    const add = bar.addRightTile.bind(bar);
    t.mock.method(bar, "addRightTile", (options) => {
      const tile = add(options);
      main.toggleSticky();
      return tile;
    });
    const lease = main.consumeStatusBar(windowService(bar));
    assert.equal(widget(bar).querySelector(".icon").classList.contains("sticky"), true);
    lease.dispose();
  });

  it("retires resources if deactivation occurs inside tile creation", (t) => {
    const bar = new StatusBarView();
    bars.push(bar);
    const add = bar.addRightTile.bind(bar);
    let item;
    t.mock.method(bar, "addRightTile", (options) => {
      item = options.item;
      const tile = add(options);
      main.deactivate();
      return tile;
    });
    const lease = main.consumeStatusBar(windowService(bar));
    assert.equal(bar.getRightTiles().length, 0);
    assert.deepEqual(lumine.tooltips.findTooltips(item), []);
    lease.dispose();
  });
  it("cleans a failed widget allocation and allows another lease", (t) => {
    const bar = new StatusBarView();
    bars.push(bar);
    let item;
    const add = t.mock.method(bar, "addRightTile", (options) => {
      item = options.item;
      throw new Error("Tile creation failed");
    });
    assert.throws(() => main.consumeStatusBar(windowService(bar)), {
      message: "Tile creation failed",
    });
    assert.deepEqual(lumine.tooltips.findTooltips(item), []);
    add.mock.restore();
    const lease = main.consumeStatusBar(windowService(bar));
    assert.equal(bar.getRightTiles().length, 1);
    lease.dispose();
    assert.equal(bar.getRightTiles().length, 0);
  });

  it("leaves borrowed bars and unrelated tiles alive", (t) => {
    const entry = provide();
    const destroy = t.mock.method(entry.bar, "destroy");
    const tile = entry.bar.addRightTile({ item: document.createElement("span"), priority: 999 });
    entry.provider.dispose();
    assert.equal(destroy.mock.callCount(), 0);
    assert.deepEqual(entry.bar.getRightTiles(), [tile]);
    tile.destroy();
  });
});
