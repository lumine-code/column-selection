"use strict";

const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");

const frame = () => new Promise(requestAnimationFrame);
const lines = Array.from({ length: 120 }, (_, row) => "0123456789abcdef".repeat(10) + row);

describe("column selection during wheel scrolling", () => {
  let main, editor, element, component, port, height;

  beforeEach(async (t) => {
    // The test requires native interpolation regardless of the desktop's
    // motion preference. The editor subscribes on attachment.
    const matchMedia = window.matchMedia.bind(window);
    const preference = Object.assign(new window.EventTarget(), { matches: false });
    t.mock.method(window, "matchMedia", (query) =>
      query === "(prefers-reduced-motion: reduce)" ? preference : matchMedia(query),
    );

    const workspace = lumine.workspace.getElement();
    workspace.style.cssText = "width: 800px; height: 480px";
    globalThis.attachToDOM(workspace);
    main = (await lumine.packages.activatePackage(path.join(__dirname, "../.."))).mainModule;
    editor = await lumine.workspace.open();
    editor.update({
      nativeScrolling: true,
      smoothScrolling: true,
      wheelScrollDuration: 120,
      wheelScrollMultiplier: 0.5,
      scrollPastEnd: false,
    });
    editor.setSoftWrapped(false);
    editor.setText(lines.join("\n"));
    element = editor.getElement();
    element.style.lineHeight = "24px";
    element.setUpdatedSynchronously(false);
    component = element.getComponent();
    component.remeasureCharacterDimensions = true;
    component.updateSync();
    height = editor.getLineHeightInPixels();
    assert.equal(height, 24);
    assert.ok(component.nativeScroll);
    port = component.nativeScroll.port;
    editor.getBuffer().clearUndoStack();
    await frame();
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("column-selection");
    editor?.destroy();
  });

  function pointer(row, column) {
    const rect = component.refs.contentViewport.getBoundingClientRect();
    const { left, top } = component.pixelPositionForScreenPosition({ row, column });
    return {
      clientX: Math.round(rect.left + left - element.getScrollLeft()),
      clientY: Math.round(rect.top + top + height / 2 - element.getScrollTop()),
    };
  }

  function send(type, at, button = 2, buttons = type === "mouseup" ? 0 : 2) {
    element.dispatchEvent(
      new MouseEvent(type, { ...at, button, buttons, bubbles: true, cancelable: true }),
    );
  }

  async function drag(from = 8) {
    send("mousedown", pointer(3, from));
    element.setScrollTop(10 * height);
    component.updateSync();
    const at = pointer(15, 14);
    send("mousemove", at);
    await frame();
    assert.deepEqual(main.mouseStart, { row: 3, column: from });
    assert.deepEqual(main.mouseEnd, { row: 15, column: 14 });
    assert.equal(main.dragNeedsSelection, false);
    return at;
  }

  async function editAndUndo(last, from = 8, to = 14) {
    const start = Math.min(from, to);
    const end = Math.max(from, to);
    await editor.insertText("X");
    assert.equal(main.session, null);
    assert.equal(main.dragFrame.pending, false);
    assert.equal(editor.getLineCount(), lines.length);
    for (const [row, line] of lines.entries()) {
      const expected =
        row >= 3 && row <= last ? line.slice(0, start) + "X" + line.slice(end) : line;
      assert.equal(editor.lineTextForBufferRow(row), expected, "row " + row);
    }
    editor.undo();
    assert.equal(editor.getText(), lines.join("\n"));
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      Array.from({ length: last - 2 }, (_, i) => [
        [i + 3, start],
        [i + 3, end],
      ]),
    );
    const reversed = from > to;
    assert.ok(editor.getSelections().every((selection) => selection.isReversed() === reversed));
  }

  for (const [direction, delta, last] of [
    ["down", 144, 18],
    ["up", -144, 12],
  ]) {
    for (const commit of ["mouseup", "typing", "notified"]) {
      it(`applies the exact rectangle after scrolling ${direction} (${commit})`, async () => {
        const at = await drag();
        port.scrollTop += delta;
        if (commit === "notified") port.dispatchEvent(new Event("scroll"));
        if (commit !== "typing") send("mouseup", at);
        await editAndUndo(last);
        if (commit === "typing") send("mouseup", at);
        await frame();
        assert.deepEqual(editor.getCursorBufferPosition().serialize(), [last, 14]);
      });
    }
  }

  it("preserves a reversed box through simultaneous pending offsets on both axes", async () => {
    const at = await drag(20);
    port.scrollTop -= 144;
    port.scrollLeft += Math.round(6 * editor.getDefaultCharWidth());
    send("mouseup", at);
    await editAndUndo(12, 20, 17);
  });

  it("uses the release location without a final move or a second button ending the drag", async () => {
    const at = await drag();
    send("mouseup", at, 0, 2);
    assert.ok(main.dragging);
    send("mouseup", { ...at, clientY: at.clientY + height });
    await editAndUndo(16);
  });

  it("does not turn a secondary click into a rectangle without a drag", () => {
    const at = pointer(3, 8);
    const original = editor.getSelectedBufferRanges();
    send("mousedown", at);
    send("mouseup", { ...at, clientY: at.clientY + height });
    assert.equal(main.session, null);
    assert.equal(main.selecting, false);
    assert.deepEqual(editor.getSelectedBufferRanges(), original);
  });

  it("does not commit a new gesture started by the pending scroll notification", async () => {
    const at = await drag();
    let replacement;
    const subscription = element.onDidChangeScrollTop(() => {
      subscription.dispose();
      main.session.cancel();
      send("mousedown", at);
      replacement = main.session;
    });
    port.scrollTop += 144;
    send("mouseup", at);
    assert.ok(replacement);
    assert.equal(main.session, replacement);
    assert.equal(main.dragging, true);
    assert.equal(editor.getCursorCount(), 1);
    replacement.cancel();
  });

  it("leaves a replacement model alone when resolving a pending scroll", async () => {
    const at = await drag();
    const replacement = lumine.workspace.buildTextEditor();
    replacement.setText("other text");
    const subscription = element.onDidChangeScrollTop(() => {
      subscription.dispose();
      element.setModel(replacement);
    });
    try {
      port.scrollTop += 144;
      send("mouseup", at);
      assert.equal(element.getModel(), replacement);
      assert.equal(editor.getCursorCount(), 1);
      assert.equal(replacement.getCursorCount(), 1);
      assert.equal(main.session, null);
      assert.equal(main.dragFrame.pending, false);
      assert.ok(!element.classList.contains("column-selection"));
      assert.equal(editor.component, null);
    } finally {
      subscription.dispose();
      element.setModel(editor);
      replacement.destroy();
    }
  });

  it("preserves edge speed at high refresh rates and never advances on release", async () => {
    const at = await drag();
    const edge = {
      ...at,
      clientY: Math.round(component.refs.contentViewport.getBoundingClientRect().bottom - 5),
    };
    const before = element.getScrollTop();
    send("mousemove", edge);
    main.processDragFrame({ timestamp: 100 });
    const first = element.getScrollTop() - before;
    assert.ok(first > 0);
    main.processDragFrame({ timestamp: 100 + 1000 / 120 });
    const top = element.getScrollTop();
    assert.ok(Math.abs(top - before - 1.5 * first) < 0.001);
    send("mouseup", edge);
    assert.equal(element.getScrollTop(), top);
    assert.equal(main.dragFrame.pending, false);
  });

  it("does not cancel the editor's wheel animation at the bottom edge", async (t) => {
    editor.update({ nativeScrolling: false });
    component.updateSync();
    const at = await drag();
    const edge = {
      ...at,
      clientY: Math.round(component.refs.contentViewport.getBoundingClientRect().bottom - 5),
    };
    const motion = component.scrollAnimator;
    motion.raf = () => 1;
    motion.caf = () => {};
    t.mock.method(component.wheelInput, "reducedMotion", () => false);
    let now = performance.now();
    t.mock.method(window.performance, "now", () => now);
    send("mousemove", edge);
    element.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -144 }),
    );
    motion.advance(16);
    const top = element.getScrollTop();
    assert.ok(top < 240 && top > 168);
    now += 500;
    await frame();
    assert.ok(motion.isAnimating());
    assert.equal(element.getScrollTop(), top);
    motion.finish();
    await frame();
    assert.equal(element.getScrollTop(), 168);
    send("mouseup", edge);
    assert.equal(element.getScrollTop(), 168);
  });

  it("pauses edge motion through an immediate scrollend and resumes after the wheel settles", async (t) => {
    const at = await drag();
    const edge = {
      ...at,
      clientY: Math.round(component.refs.contentViewport.getBoundingClientRect().bottom - 5),
    };
    let now = performance.now();
    t.mock.method(window.performance, "now", () => now);
    send("mousemove", edge);
    port.scrollTop -= 144;
    port.dispatchEvent(new Event("scroll"));
    port.dispatchEvent(new Event("scrollend"));
    assert.equal(component.nativeScroll.active, false);
    await frame();
    assert.equal(element.getScrollTop(), 168);
    assert.deepEqual(main.mouseEnd, element.screenPositionForColumnSelection(edge));
    now += 500;
    await frame();
    const top = element.getScrollTop();
    assert.ok(top > 168);
    send("mouseup", edge);
    assert.equal(element.getScrollTop(), top);
    assert.equal(main.dragFrame.pending, false);
  });
});
