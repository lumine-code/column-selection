const { isDeepStrictEqual } = require("node:util");
const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("column-selection window status", () => {
  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    await lumine.packages.activatePackage("status-bar");
    await lumine.packages.activatePackage("column-selection");
  });
  afterEach(async () => {
    await lumine.workspace.discardEditorWindows();
  });
  it("creates controls in future windows and removes only that package's controls on unload", async () => {
    const main = lumine.workspace.getMainWindow();
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    assert.notEqual(main.getElement().querySelector(".column-selection-icon"), null);
    const element = extra.getElement().querySelector(".column-selection-icon");
    assert.notEqual(element, null);
    assert.equal(element.ownerDocument, extra.getDocument());
    await lumine.packages.deactivatePackage("column-selection");
    for (const window of lumine.workspace.getWindows())
      assert.equal(window.getElement().querySelector(".column-selection-icon"), null);
    assert.notEqual(extra.getElement().querySelector("status-bar"), null);
  });
  it("listens to pointer gestures in additional documents", async (t) => {
    const main = lumine.packages.getActivePackage("column-selection").mainModule;
    const down = t.mock.method(main, "mouseDown");
    const extra = await lumine.workspace.openEditorWindow({ show: false });
    const event = new (extra.getDOMWindow().MouseEvent)("mousedown", { bubbles: true });
    extra.getDocument().body.dispatchEvent(event);
    assert.equal(down.mock.callCount(), 1);
  });

  it("ends an outstanding drag before its presentation window changes", async (t) => {
    const main = lumine.packages.getActivePackage("column-selection").mainModule;
    const editor = await lumine.workspace.open();
    const extra = await lumine.workspace.detachItem(editor);
    const frames = [];
    t.mock.method(extra.getDOMWindow(), "requestAnimationFrame", (callback) =>
      frames.push(callback),
    );
    const cancel = t.mock.method(extra.getDOMWindow(), "cancelAnimationFrame", () => {});
    const drag = t.mock.method(main, "processDragFrame", () => {});
    main.setEditor(editor);
    main.dragging = true;
    main.scheduleDragFrame();
    await lumine.workspace.attachWindow(extra);
    assert.ok(cancel.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [1])));
    assert.equal(main.editor, null);
    assert.equal(main.dragFrame.pending, false);
    assert.equal(main.dragging, false);
    frames[0]();
    assert.equal(drag.mock.callCount(), 0);
  });
});
