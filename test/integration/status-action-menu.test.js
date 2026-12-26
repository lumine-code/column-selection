const { isDeepStrictEqual } = require("node:util");
const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("column-selection status actions", () => {
  const { createRequire } = require("node:module");
  const coreRequire = createRequire(
    require("node:path").join(lumine.application.getResourcePath(), "package.json"),
  );
  const { humanizeKeystroke } = coreRequire("@lumine-code/underscore-plus");
  const primary = process.platform === "darwin" ? "cmd" : "ctrl";
  const stickyStroke = `${primary}-k q`;
  const pickerStroke = `${primary}-k shift-q`;
  let main, resources, window;
  const commands = () => lumine.contextMenu.templateForElement(resources.widget);
  const shortcuts = () => [humanizeKeystroke(stickyStroke), humanizeKeystroke(pickerStroke)];
  const popupLabels = (target) => {
    const popup = lumine.contextMenu.show(target, lumine.contextMenu.templateForElement(target));
    try {
      return Array.from(
        popup.element.querySelectorAll(".menu-item-keystroke"),
        (element) => element.textContent,
      );
    } finally {
      popup.close({ cancelled: true, restoreFocus: false });
    }
  };
  beforeEach(async () => {
    window = lumine.workspace.getMainWindow();
    globalThis.attachToDOM(window.getElement());
    window.getElement().focus();
    await lumine.packages.activatePackage("status-bar");
    main = (await lumine.packages.activatePackage("column-selection")).mainModule;
    await flushMicrotasks();
    resources = Array.from(main.statusBarConnections.values()).find(
      (connection) => connection.context.window === window,
    );
    assert.notEqual(resources.widget.closest("status-bar"), null);
    assert.equal(resources.widget.isConnected, true);
  });
  afterEach(async () => {
    main.destroyStatusBarConnection(resources);
    await lumine.packages.deactivatePackage("column-selection");
    await lumine.packages.deactivatePackage("status-bar");
  });
  it("offers independent checked actions and leaves right-click free", (t) => {
    const element = resources.widget;
    assert.equal(element.matches("button.column-selection-icon"), true);
    assert.equal(element.getAttribute("aria-label"), "Column Selection Sticky Mode");
    assert.equal(element.getAttribute("aria-pressed"), "false");
    assert.deepEqual(
      commands().map((item) => item.command),
      ["column-selection:sticky", "column-selection:picker"],
    );
    const dispatch = t.mock.method(lumine.commands, "dispatch");
    const [tooltip] = lumine.tooltips.findTooltips(element);
    assert.equal(tooltip.options.keyBindingCommand, "column-selection:sticky");
    assert.equal(tooltip.options.keyBindingExtra, undefined);
    assert.ok(tooltip.getTitle().includes("Click to toggle sticky mode."));
    assert.ok(!tooltip.getTitle().includes("LMB"));
    assert.ok(!tooltip.getTitle().includes("MMB"));
    const press = new MouseEvent("mousedown", { button: 0, cancelable: true });
    element.dispatchEvent(press);
    assert.equal(press.defaultPrevented, true);
    element.dispatchEvent(new MouseEvent("auxclick", { button: 2 }));
    assert.equal(main.stickyFlag, false);
    assert.equal(main.pickerFlag, false);
    assert.equal(dispatch.mock.callCount(), 0);
    element.click();
    element.dispatchEvent(new MouseEvent("auxclick", { button: 1 }));
    assert.deepEqual(
      dispatch.mock.calls.map((call) => call.arguments).map(([, command]) => command),
      commands().map((item) => item.command),
    );
    assert.deepEqual(
      commands().map((item) => item.checked),
      [true, true],
    );
    assert.equal(element.getAttribute("aria-pressed"), "true");
    assert.ok(tooltip.getTitle().includes("Sticky on, picker on."));
    lumine.commands.dispatch(element, "column-selection:picker");
    assert.deepEqual(
      commands().map((item) => item.checked),
      [true, false],
    );
  });
  it("removes the menu when its tile resources are retired", () => {
    const element = resources.widget;
    main.destroyStatusBarConnection(resources);
    assert.deepEqual(lumine.contextMenu.templateForElement(element), []);
    element.click();
    assert.equal(main.stickyFlag, false);
  });

  it("shows the primary global shortcut before an editor is opened", async () => {
    const [tooltip] = lumine.tooltips.findTooltips(resources.widget);
    assert.equal(tooltip.options.keyBindingTarget, window.getElement());
    assert.ok(tooltip.getTitle().includes(humanizeKeystroke(stickyStroke)));
    await lumine.workspace.open();
    assert.equal(tooltip.options.keyBindingTarget, window.getElement());
    assert.ok(tooltip.getTitle().includes("keystroke"));
    assert.ok(!tooltip.getTitle().includes("MMB"));
  });

  it("renders both global shortcuts in the real status popup with or without an editor", async () => {
    assert.deepEqual(
      commands().map((item) => item.keyBindingLabel),
      shortcuts(),
    );
    assert.deepEqual(popupLabels(resources.widget), shortcuts());
    const editor = await lumine.workspace.open();
    assert.deepEqual(
      commands().map((item) => item.keyBindingLabel),
      shortcuts(),
    );
    assert.deepEqual(
      lumine.contextMenu
        .templateForElement(resources.widget.querySelector(".icon"))
        .map((item) => item.keyBindingLabel),
      shortcuts(),
    );
    assert.deepEqual(popupLabels(resources.widget.querySelector(".icon")), shortcuts());
    await lumine.workspace.getActivePane().destroyItem(editor, true);
    window.getElement().focus();
    assert.deepEqual(
      commands().map((item) => item.keyBindingLabel),
      shortcuts(),
    );
    assert.deepEqual(popupLabels(resources.widget), shortcuts());
  });

  it("arms both global modes from the real status popup before opening an editor", async () => {
    assert.deepEqual(lumine.workspace.getTextEditors(), []);
    for (const index of [0, 1]) {
      const popup = lumine.contextMenu.show(resources.widget, commands());
      popup.element.querySelectorAll('[role="menuitemcheckbox"]')[index].click();
      assert.equal(popup.closed, true);
      await flushMicrotasks();
    }
    assert.equal(main.stickyFlag, true);
    assert.equal(main.pickerFlag, true);
  });

  it("dispatches each global shortcut from an empty workspace, a sidebar and a mini editor", (t) => {
    const sidebar = document.createElement("button");
    lumine.workspace.getLeftDock().getElement().appendChild(sidebar);
    const mini = lumine.workspace.buildTextEditor({ mini: true });
    window.getElement().appendChild(mini.getElement());
    const sticky = t.mock.method(main, "toggleSticky");
    const picker = t.mock.method(main, "togglePicker");
    try {
      for (const target of [window.getElement(), sidebar, mini.getElement()]) {
        for (const [stroke, command] of [
          [stickyStroke, "column-selection:sticky"],
          [pickerStroke, "column-selection:picker"],
        ]) {
          const binding = lumine.keymaps.findKeyBindings({ keystrokes: stroke, target })[0];
          assert.equal(binding.selector, "lumine-workspace");
          assert.equal(binding.command, command);
          if (binding.command === command) lumine.commands.dispatch(target, binding.command);
        }
      }
      assert.equal(sticky.mock.callCount(), 3);
      assert.equal(picker.mock.callCount(), 3);
      assert.equal(main.stickyFlag, true);
      assert.equal(main.pickerFlag, true);
    } finally {
      mini.destroy();
      mini.getElement().remove();
      sidebar.remove();
    }
  });

  it("keeps the literal global shortcuts available outside editors", () => {
    const lookup = (keystrokes) =>
      lumine.keymaps.findKeyBindings({ keystrokes, target: window.getElement() })[0];
    assert.equal(lookup(stickyStroke).command, "column-selection:sticky");
    assert.equal(lookup(pickerStroke).command, "column-selection:picker");
    assert.equal(lookup(`${primary}-q`).command, "application:quit");
  });

  it("renders both application-menu aliases when invoked from a dock instead of an editor", () => {
    const pack = lumine.packages.getLoadedPackage("column-selection");
    const menu = pack.menus.find(([, definition]) => definition.menu)[1].menu;
    const dock = lumine.workspace.getLeftDock();
    const button = document.createElement("button");
    button.textContent = "Column Selection spec dock target";
    dock.getElement().appendChild(button);
    dock.show();
    button.focus();
    assert.equal(document.activeElement, button);
    try {
      for (const contribution of menu) {
        const popup = lumine.menu.showPopup({
          target: button,
          anchor: button,
          template: contribution.submenu[0].submenu,
        });
        try {
          assert.deepEqual(
            Array.from(
              popup.element.querySelectorAll(".menu-item-keystroke"),
              (element) => element.textContent,
            ),
            shortcuts(),
          );
        } finally {
          popup.close({ cancelled: true, restoreFocus: false });
        }
      }
    } finally {
      button.remove();
      dock.hide();
    }
  });

  it("uses each owning window's user keymap even when neither window has an editor", async () => {
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    await flushMicrotasks();
    const remote = Array.from(main.statusBarConnections.values()).find(
      (connection) => connection.context.window === extra,
    );
    assert.notEqual(remote.widget.closest("status-bar"), null);
    extra.getElement().classList.add("column-selection-spec-user-window");
    const userMap = lumine.keymaps.add(
      "column-selection-spec-user-window",
      {
        ".column-selection-spec-user-window": {
          "ctrl-alt-q": "column-selection:sticky",
          "ctrl-alt-p": "column-selection:picker",
        },
      },
      100,
    );
    const labels = () =>
      lumine.contextMenu.templateForElement(remote.widget).map((item) => item.keyBindingLabel);
    try {
      extra.getElement().focus();
      const expected = [humanizeKeystroke("ctrl-alt-q"), humanizeKeystroke("ctrl-alt-p")];
      assert.deepEqual(labels(), expected);
      assert.deepEqual(popupLabels(remote.widget), expected);
      assert.deepEqual(
        commands().map((item) => item.keyBindingLabel),
        shortcuts(),
      );
      const [tooltip] = lumine.tooltips.findTooltips(remote.widget);
      assert.ok(tooltip.getTitle().includes(expected[0]));
      const editor = lumine.workspace.buildTextEditor();
      extra.getEditorContainer().getActivePane().activateItem(editor);
      editor.getElement().focus();
      assert.deepEqual(labels(), expected);
      lumine.commands.dispatch(remote.widget, "column-selection:picker");
      assert.equal(main.pickerFlag, true);
    } finally {
      userMap.dispose();
      extra.getElement().classList.remove("column-selection-spec-user-window");
      await lumine.workspace.discardEditorWindows();
    }
  });

  it("keeps status controls reachable while a picker corner is pending", async (t) => {
    const editor = await lumine.workspace.open();
    main.setEditor(editor);
    main.pickerFlag = 1;
    main.context = true;
    const showMenu = t.mock.method(lumine.contextMenu, "showForEvent", () => {});
    const element = resources.widget;
    element.dispatchEvent(new MouseEvent("mousedown", { button: 2, bubbles: true }));
    element.dispatchEvent(new MouseEvent("mouseup", { button: 2, bubbles: true }));
    const event = new MouseEvent("contextmenu", { button: 2, bubbles: true, cancelable: true });
    element.dispatchEvent(event);
    assert.ok(showMenu.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [event])));
    assert.equal(main.pickerFlag, 1);
    assert.equal(commands()[1].checked, true);
    const middle = new MouseEvent("mousedown", { button: 1, bubbles: true, cancelable: true });
    element.dispatchEvent(middle);
    assert.equal(middle.defaultPrevented, true);
    element.dispatchEvent(new MouseEvent("auxclick", { button: 1, bubbles: true }));
    assert.equal(main.pickerFlag, false);
  });
});
