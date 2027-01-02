const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const path = require("path");

// Activate the checkout these specs live in rather than whichever copy the
// package name resolves to, which for a bundled package is the pinned one.
const packageRoot = path.join(__dirname, "../..");

// The label an inlay hint draws is the case this package has to survive:
// width inside a line that belongs to no column, which is exactly what makes a
// pixel offset stop counting characters.
const HINT_CLASS = "column-selection-spec-hint";
const HINT_STYLE = `.${HINT_CLASS}::before { content: "HHHHHHHH"; }`;

describe("column-selection", () => {
  let mainModule;
  let editor;
  let element;
  let component;
  let charWidth;
  let lineHeight;
  let styleElement;

  beforeEach(async () => {
    const workspaceElement = lumine.views.getView(lumine.workspace);
    workspaceElement.style.height = "300px";
    workspaceElement.style.width = "1000px";
    globalThis.attachToDOM(workspaceElement);

    const pack = await lumine.packages.activatePackage(packageRoot);
    mainModule = pack.mainModule;

    editor = await lumine.workspace.open();
    editor.setText("0123456789\nabcdefghij\n");
    element = editor.getElement();
    component = element.getComponent();
    component.updateSync();

    charWidth = editor.getDefaultCharWidth();
    lineHeight = editor.getLineHeightInPixels();
    assert.ok(charWidth > 0);
  });

  afterEach(async () => {
    styleElement?.remove();
    styleElement = null;
    await lumine.packages.deactivatePackage("column-selection");
    for (const open of lumine.workspace.getTextEditors()) open.destroy();
  });

  // A pointer over a content pixel, in the client coordinates a real mouse
  // event carries.
  function eventAtPixel(type, { top, left }, properties = {}) {
    const linesRect = element.querySelector(".lines").getBoundingClientRect();
    return new MouseEvent(type, {
      bubbles: true,
      buttons: type === "mouseup" ? 0 : [1, 4, 2][properties.button ?? 0],
      clientX: linesRect.left + left,
      clientY: linesRect.top + top,
      ...properties,
    });
  }

  // A pointer `offset` character widths right of where `column` is drawn,
  // which is not `column * charWidth` once the line carries a label.
  function eventAt(type, { row, column, offset = 0.5 }, properties = {}) {
    const pixel = component.pixelPositionForScreenPosition({ row, column });
    return eventAtPixel(
      type,
      { top: pixel.top + lineHeight / 2, left: pixel.left + offset * charWidth },
      properties,
    );
  }

  function leftOf(row, column) {
    return component.pixelPositionForScreenPosition({ row, column }).left;
  }

  function decorateWithHint(range) {
    styleElement = document.createElement("style");
    styleElement.textContent = HINT_STYLE;
    document.head.appendChild(styleElement);
    const marker = editor.markScreenRange(range);
    editor.decorateMarker(marker, { type: "text", class: HINT_CLASS });
    component.updateSync();
    return marker;
  }

  // A taller buffer than the default, for the specs whose box spans more rows
  // than the fixture has.
  function useLines(count) {
    editor.setText("0123456789\n".repeat(count));
    component.updateSync();
  }

  // `waitForFrames` resolves on a condition; this is the "yield N frames" form,
  // which is what the drag-frame scheduler assertions need.
  async function waitFrames(count = 1) {
    let remaining = count;
    await waitForFrames(() => --remaining <= 0, {
      frames: count + 2,
      description: `${count} animation frames`,
    });
  }

  it("only takes a configured middle drag when editor autoscroll is off", () => {
    lumine.config.set("column-selection.mouseButton", 2);
    lumine.config.set("editor.selectionClipboard", false);
    const start = { row: 0, column: 2 };
    const end = { row: 1, column: 5 };
    const middle = { button: 1, cancelable: true };
    const line = element.querySelector(".line[data-screen-row]");
    lumine.config.set("editor.middleClickScroll", true);
    const scroll = eventAt("mousedown", start, middle);
    line.dispatchEvent(scroll);
    assert.equal(scroll.defaultPrevented, false);
    assert.equal(mainModule.dragging, false);
    line.dispatchEvent(eventAt("mouseup", start, middle));

    lumine.config.set("editor.middleClickScroll", false);
    const down = eventAt("mousedown", start, middle);
    line.dispatchEvent(down);
    assert.equal(down.defaultPrevented, true);
    assert.equal(mainModule.dragging, true);
    line.dispatchEvent(eventAt("mousemove", end, middle));
    line.dispatchEvent(eventAt("mouseup", end, middle));
    assert.equal(mainModule.dragging, false);
    assert.deepEqual(
      editor.getSelectedBufferRanges().map((range) => range.serialize()),
      [
        [
          [0, 2],
          [0, 5],
        ],
        [
          [1, 2],
          [1, 5],
        ],
      ],
    );
  });

  it("leaves middle presses on embedded controls and pending picker corners alone", () => {
    lumine.config.set("column-selection.mouseButton", 2);
    lumine.config.set("editor.middleClickScroll", false);
    // A Linux PRIMARY paste edits the buffer and invalidates the first corner.
    // Exercise the unclaimed button without importing the host selection.
    lumine.config.set("editor.selectionClipboard", false);
    const control = document.createElement("button");
    element.appendChild(control);
    const middle = { button: 1, cancelable: true };
    const at = { row: 0, column: 2 };
    const down = eventAt("mousedown", at, middle);
    control.dispatchEvent(down);
    assert.equal(down.defaultPrevented, false);
    assert.equal(mainModule.editor, null);
    mainModule.togglePicker();
    element.dispatchEvent(eventAt("mousedown", at));
    element.dispatchEvent(eventAt("mouseup", at));
    const corner = mainModule.mouseStart;
    assert.ok(corner);
    const line = element.querySelector(".line[data-screen-row]");
    line.dispatchEvent(eventAt("mousedown", at, middle));
    line.dispatchEvent(eventAt("mouseup", at, middle));
    assert.equal(mainModule.mouseStart, corner);
    assert.equal(mainModule.pickerFlag, 1);
  });

  describe("package lifecycle", () => {
    it("activates and deactivates cleanly", async () => {
      assert.equal(lumine.packages.isPackageActive("column-selection"), true);
      await lumine.packages.deactivatePackage("column-selection");
      assert.equal(lumine.packages.isPackageActive("column-selection"), false);
    });

    it("resets the drag-frame state when reactivated", async () => {
      const previous = mainModule.dragFrame;
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      assert.equal(previous.pending, true);
      await lumine.packages.deactivatePackage("column-selection");
      assert.equal(previous.pending, false);
      mainModule = (await lumine.packages.activatePackage(packageRoot)).mainModule;
      assert.notEqual(mainModule.dragFrame, previous);
      assert.equal(mainModule.dragFrame.pending, false);
      assert.equal(mainModule.dragNeedsSelection, false);
    });

    it("keeps no editor subscription after a gesture", () => {
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      assert.ok(mainModule.editorDisposable);

      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 5 }, { button: 2 }));
      assert.equal(mainModule.editorDisposable, null);
      assert.equal(mainModule.editor, null);
    });

    it("does not start a gesture from a mini editor", () => {
      const miniEditor = lumine.workspace.buildTextEditor({ mini: true });
      const miniElement = lumine.views.getView(miniEditor);
      lumine.workspace.getElement().appendChild(miniElement);

      try {
        assert.equal(mainModule.findEditor({ target: miniElement }), null);
        assert.equal(mainModule.editor, null);
      } finally {
        miniEditor.destroy();
      }
    });

    it("disposes every listener it registered", async (t) => {
      const owner = mainModule.disposables;
      const removed = t.mock.method(window, "removeEventListener");
      await lumine.packages.deactivatePackage("column-selection");
      for (const type of ["mousedown", "mouseup", "mousemove", "contextmenu"])
        assert.equal(
          globalThis
            .callArgs(removed)
            .some((args) => args[0] === type && typeof args[1] === "function" && args[2] === true),
          true,
        );
      assert.equal(owner.disposables, null);
      assert.equal(mainModule.disposables, null);
    });
  });

  describe("the drag frame loop", () => {
    it("finishes a drag released over the status bar without swallowing the release", () => {
      const bar = document.createElement("status-bar");
      globalThis.attachToDOM(bar);
      const atomicTabs = editor.hasAtomicSoftTabs();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      assert.ok(element.classList.contains("column-selection"));
      const release = new MouseEvent("mouseup", { button: 2, bubbles: true, cancelable: true });
      bar.dispatchEvent(release);
      assert.equal(release.defaultPrevented, false);
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [0, 2],
            [0, 5],
          ],
          [
            [1, 2],
            [1, 5],
          ],
        ],
      );
      assert.ok(!element.classList.contains("column-selection"));
      assert.equal(editor.hasAtomicSoftTabs(), atomicTabs);
      assert.equal(mainModule.editor, null);
      assert.equal(mainModule.dragFrame.pending, false);
    });

    for (const reason of ["blur", "lost release"]) {
      it(`stops a column drag on ${reason} without extending it on the next move`, async () => {
        const atomicTabs = editor.hasAtomicSoftTabs();
        element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
        element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
        // Establish the preview before interrupting the queued move.
        // A live window can deliver another pointer event between frames.
        mainModule.processDragFrame();
        const ranges = mainModule.session.rangesForRows(0, 1);
        assert.equal(ranges.length, 2);
        element.dispatchEvent(eventAt("mousemove", { row: 1, column: 7 }, { button: 2 }));
        if (reason === "blur") window.dispatchEvent(new FocusEvent("blur"));
        element.dispatchEvent(
          eventAt(
            "mousemove",
            { row: 1, column: 9 },
            {
              buttons: reason === "blur" ? 2 : 0,
            },
          ),
        );
        assert.equal(mainModule.dragging, false);
        assert.equal(mainModule.dragFrame.pending, false);
        assert.ok(!element.classList.contains("column-selection"));
        assert.equal(editor.hasAtomicSoftTabs(), atomicTabs);
        assert.equal(mainModule.editor, null);
        await waitFrames();
        assert.deepEqual(editor.getSelectedBufferRanges(), ranges);
      });
    }

    it("ignores the old frame if the next gesture starts before the callback arrives", (t) => {
      const callbacks = [];
      t.mock.method(window, "requestAnimationFrame", (callback) => callbacks.push(callback));
      t.mock.method(window, "cancelAnimationFrame", () => {});
      const processFrame = t.mock.method(mainModule, "processDragFrame", () => false);
      mainModule.setEditor(editor);
      mainModule.dragging = true;
      mainModule.scheduleDragFrame();
      mainModule.scheduleDragFrame();
      assert.equal(callbacks.length, 1);
      mainModule.resetGesture();
      globalThis.assertCalledWith(window.cancelAnimationFrame, 1);
      mainModule.setEditor(editor);
      mainModule.dragging = true;
      mainModule.scheduleDragFrame();
      callbacks[0]();
      assert.equal(processFrame.mock.callCount(), 0);
      assert.equal(mainModule.dragFrame.pending, true);
      callbacks[1]();
      assert.equal(processFrame.mock.callCount(), 1);
      assert.equal(mainModule.dragFrame.pending, false);
    });

    it("stops when picker mode takes the mouse up", () => {
      // Sticky mode makes the left button start a drag, which is what puts the
      // release into the picker's `which === 1` branch -- the one path out of
      // a gesture that never reaches resetGesture.
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 0 }));
      assert.equal(mainModule.dragging, true);

      mainModule.togglePicker();
      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 5 }, { button: 0 }));

      assert.equal(mainModule.dragging, false);
    });

    it("really stops scheduling frames", async (t) => {
      const scrolls = t.mock.method(component, "autoscrollOnMouseDrag", () => {});
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 0 }));

      await waitFrames(2);
      assert.ok(scrolls.mock.callCount() > 0);

      mainModule.togglePicker();
      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 5 }, { button: 0 }));
      const settled = scrolls.mock.callCount();

      await waitFrames(3);
      assert.equal(scrolls.mock.callCount(), settled);
      assert.equal(mainModule.dragFrame.pending, false);
    });

    it("starts one loop per gesture, not one per press", (t) => {
      // Sticky mode accepts the left button and the configured button both, so
      // two presses without a release in between used to arm two loops -- and
      // two loops scroll at twice the speed, which grows the box faster still.
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mousemove", { row: 0, column: 3 }, { button: 0 }));
      assert.equal(mainModule.dragFrame.pending, true);

      const schedule = t.mock.method(mainModule.dragFrame, "schedule");
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 3 }, { button: 2 }));
      assert.equal(schedule.mock.callCount(), 0);
      assert.equal(mainModule.dragFrame.pending, true);

      element.dispatchEvent(eventAt("mouseup", { row: 0, column: 3 }, { button: 2 }));
      assert.equal(mainModule.dragFrame.pending, false);
    });

    it("coalesces moves and resolves the latest pointer after autoscroll", async (t) => {
      const firstMove = eventAt("mousemove", { row: 1, column: 4 }, { button: 2 });
      const lastMove = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      await waitFrames(1);

      const calls = [];
      const scroll = t.mock.method(component, "autoscrollOnMouseDrag", (event) => {
        calls.push(["scroll", event]);
        return true;
      });
      const select = t.mock.method(mainModule, "selectBox", (event) => {
        calls.push(["select", event]);
      });
      t.mock.method(component, "updateSync", () => {
        calls.push(["update"]);
      });

      element.dispatchEvent(firstMove);
      element.dispatchEvent(lastMove);
      await waitFrames(1);

      assert.equal(scroll.mock.callCount(), 1);
      assert.equal(select.mock.callCount(), 1);
      const scrollIndex = calls.findIndex(([name]) => name === "scroll");
      assert.deepEqual(calls.slice(scrollIndex), [
        ["scroll", lastMove],
        ["select", lastMove],
        ["update"],
      ]);
      element.dispatchEvent(release);
    });

    it("does not resolve a stationary pointer while the viewport stands still", async (t) => {
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      const scroll = t.mock.method(component, "autoscrollOnMouseDrag", () => false);
      const select = t.mock.method(mainModule, "selectBox");

      element.dispatchEvent(move);
      await waitFrames(1);
      assert.equal(select.mock.callCount(), 1);
      assert.equal(mainModule.dragFrame.pending, false);

      select.mock.resetCalls();
      const settledScrolls = scroll.mock.callCount();
      await waitFrames(3);
      assert.equal(select.mock.callCount(), 0);
      assert.equal(scroll.mock.callCount(), settledScrolls);
      element.dispatchEvent(release);
    });

    it("keeps scheduling only while autoscroll advances", async (t) => {
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      const eventResults = [true, true, false];
      const scroll = t.mock.method(component, "autoscrollOnMouseDrag", () => eventResults.shift());
      const select = t.mock.method(mainModule, "selectBox", () => {});

      element.dispatchEvent(move);
      await waitFrames(3);

      assert.equal(scroll.mock.callCount(), 3);
      assert.equal(select.mock.callCount(), 2);
      assert.equal(mainModule.dragFrame.pending, false);
      element.dispatchEvent(release);
    });

    it("resolves an externally scrolled viewport without another mousemove", async (t) => {
      useLines(200);
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      t.mock.method(component, "autoscrollOnMouseDrag", () => false);
      const select = t.mock.method(mainModule, "selectBox");

      element.dispatchEvent(move);
      await waitFrames(1);
      select.mock.resetCalls();

      component.setScrollTop(3 * lineHeight);
      component.updateSync();
      await waitFrames(1);

      assert.equal(select.mock.callCount(), 1);
      assert.equal(mainModule.mouseEnd.row, 5);
      element.dispatchEvent(release);
    });

    it("does not run a queued drag frame after picker mode takes over", async (t) => {
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 0 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 0 });
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      const scroll = t.mock.method(component, "autoscrollOnMouseDrag", () => {});
      const select = t.mock.method(mainModule, "selectBox", () => {});

      element.dispatchEvent(move);
      assert.equal(mainModule.dragFrame.pending, true);
      mainModule.togglePicker();
      assert.equal(mainModule.dragFrame.pending, false);
      await waitFrames(2);
      element.dispatchEvent(release);

      assert.equal(scroll.mock.callCount(), 0);
      assert.equal(select.mock.callCount(), 0);
      assert.equal(mainModule.dragFrame.pending, false);
      assert.equal(mainModule.dragNeedsSelection, false);
    });

    it("flushes a pending move when typing beats the first frame", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 2 }));
      await editor.insertText("x");
      assert.equal(mainModule.session, null);
      assert.equal(mainModule.dragFrame.pending, false);
      assert.equal(editor.getCursorCount(), 4);
      assert.equal(editor.lineTextForBufferRow(3), "01x56789");
    });

    it("owns sticky presses inside a line and frees the preview on deactivation", async (t) => {
      useLines(8);
      mainModule.toggleSticky();
      editor.setSelectedBufferRanges([
        [
          [0, 0],
          [0, 1],
        ],
        [
          [2, 4],
          [2, 5],
        ],
      ]);
      const old = editor.getSelectedBufferRanges();
      const lines = element.querySelector(".lines");
      const native = t.mock.method(component, "handleMouseDragUntilMouseUp");
      lines.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0, detail: 1 }));
      lines.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 0 }));
      mainModule.processDragFrame();
      assert.equal(native.mock.callCount(), 0);
      assert.deepEqual(editor.getSelectedBufferRanges(), old);
      assert.ok(mainModule.session);
      await lumine.packages.deactivatePackage("column-selection");
      assert.equal(editor.columnSelection, null);
      assert.deepEqual(editor.getSelectedBufferRanges(), old);
      assert.ok(!element.classList.contains("column-selection"));
    });

    it("flushes only the latest queued move when mouseup beats the frame", async (t) => {
      const firstMove = eventAt("mousemove", { row: 1, column: 4 }, { button: 2 });
      const lastMove = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      const scroll = t.mock.method(component, "autoscrollOnMouseDrag", () => false);
      const select = t.mock.method(mainModule, "selectBox", () => {});

      element.dispatchEvent(firstMove);
      element.dispatchEvent(lastMove);
      element.dispatchEvent(release);
      await waitFrames(1);

      assert.equal(scroll.mock.callCount(), 0);
      assert.equal(select.mock.callCount(), 1);
      assert.deepEqual(select.mock.calls[0].arguments, [lastMove]);
      assert.equal(mainModule.dragFrame.pending, false);
    });
  });

  describe("merging", () => {
    it("keeps the sticky anchor until the preview is committed", () => {
      useLines(6);
      editor.setCursorScreenPosition([0, 0]);
      mainModule.toggleSticky();

      element.dispatchEvent(
        eventAt("mousedown", { row: 3, column: 5 }, { button: 0, shiftKey: true }),
      );

      assert.equal(editor.getCursorCount(), 1);
      assert.equal(mainModule.session.rangesForRows(0, 3).length, 4);
      assert.deepEqual(editor.getSelectedBufferRanges()[0].serialize(), [
        [0, 0],
        [0, 0],
      ]);

      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 5 }, { button: 0 }));

      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [0, 0],
            [0, 5],
          ],
          [
            [1, 0],
            [1, 5],
          ],
          [
            [2, 0],
            [2, 5],
          ],
          [
            [3, 0],
            [3, 5],
          ],
        ],
      );
      assert.deepEqual(
        editor.getSelections().map((selection) => selection.isReversed()),
        [false, false, false, false],
      );
    });

    it("merges a preserved selection the box grows into", async () => {
      useLines(6);
      lumine.config.set("editor.multiCursorOnClick", true);
      editor.setSelectedBufferRange([
        [1, 0],
        [1, 10],
      ]);

      element.dispatchEvent(
        eventAt(
          "mousedown",
          { row: 0, column: 2 },
          {
            button: 2,
            ctrlKey: process.platform !== "darwin",
            metaKey: process.platform === "darwin",
          },
        ),
      );
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 6 }, { button: 2 }));
      await waitFrames(1);

      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [1, 0],
            [1, 10],
          ],
        ],
      );
      assert.equal(mainModule.session.rangesForRows(0, 3).length, 4);

      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 6 }, { button: 2 }));

      // Selections come back in the order they were created, so the preserved
      // one keeps its slot at the front and the box row it swallowed is simply
      // absent -- row 1's [1, 2]-[1, 6] is inside it.
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [1, 0],
            [1, 10],
          ],
          [
            [0, 2],
            [0, 6],
          ],
          [
            [2, 2],
            [2, 6],
          ],
          [
            [3, 2],
            [3, 6],
          ],
        ],
      );
    });
  });

  describe("scrolling", () => {
    it("follows a sticky gesture to the bottom edge", () => {
      useLines(200);
      editor.setCursorScreenPosition([0, 0]);
      mainModule.toggleSticky();
      assert.equal(component.getScrollTop(), 0);

      // Well below the editor; the component clamps the pointer to its own
      // scroll container, so this lands on the bottom-most visible row.
      element.dispatchEvent(
        eventAtPixel(
          "mousedown",
          { top: 10000, left: 5 * charWidth },
          { button: 0, shiftKey: true },
        ),
      );
      component.updateSync();

      assert.ok(component.getScrollTop() > 0);
    });

    it("cancels a picker whose first corner disappeared between clicks", () => {
      useLines(8);
      mainModule.togglePicker();
      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 2 }, { button: 0 }));
      assert.equal(mainModule.pickerFlag, 1);
      editor.setText("short");
      component.updateSync();
      assert.equal(mainModule.pickerFlag, false);
      assert.equal(mainModule.editorDisposable, null);
      assert.equal(mainModule.session, null);
      element.dispatchEvent(eventAt("mouseup", { row: 0, column: 3 }, { button: 0 }));
      assert.equal(editor.getCursorCount(), 1);
    });

    it("completes a picker box without moving the viewport", () => {
      useLines(200);
      mainModule.togglePicker();
      const before = component.getScrollTop();

      element.dispatchEvent(eventAt("mouseup", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 6 }, { button: 0 }));
      component.updateSync();

      assert.equal(component.getScrollTop(), before);
      assert.equal(mainModule.pickerFlag, false);
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [0, 2],
            [0, 6],
          ],
          [
            [1, 2],
            [1, 6],
          ],
          [
            [2, 2],
            [2, 6],
          ],
          [
            [3, 2],
            [3, 6],
          ],
        ],
      );
    });

    it("keeps the box synchronized through diagonal autoscroll into scroll-past-end", async (t) => {
      useLines(200);
      editor.update({ scrollPastEnd: true });
      component.updateSync();
      const lastRow = editor.getLastScreenRow();
      component.setScrollTop(component.getMaxScrollTop() - 4 * lineHeight);
      component.updateSync();
      assert.ok(
        component.getContentHeight() - component.getScrollTop() <
          component.getScrollContainerClientHeight(),
      );

      element.dispatchEvent(eventAt("mousedown", { row: lastRow - 6, column: 2 }, { button: 2 }));
      const rect = component.refs.scrollContainer.getBoundingClientRect();
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: rect.right + 80,
          clientY: rect.bottom + 80,
          button: 2,
          buttons: 2,
        }),
      );
      await waitFrames(1);

      assert.equal(component.getScrollTop(), component.getMaxScrollTop());
      assert.equal(mainModule.mouseEnd.row, lastRow);

      const resolve = t.mock.method(mainModule, "screenPositionForMouseEvent");
      await waitFrames(3);
      assert.equal(resolve.mock.callCount(), 0);
      assert.equal(mainModule.dragFrame.pending, false);

      const beforeReturn = component.getScrollTop();
      window.dispatchEvent(
        new MouseEvent("mousemove", {
          bubbles: true,
          clientX: rect.right - 100,
          clientY: rect.bottom - 200,
          button: 2,
          buttons: 2,
        }),
      );
      await waitFrames(1);
      assert.equal(component.getScrollTop(), beforeReturn);
      assert.equal(mainModule.mouseEnd.row, lastRow);
      window.dispatchEvent(
        new MouseEvent("mouseup", {
          bubbles: true,
          clientX: rect.right - 100,
          clientY: rect.bottom - 200,
          button: 2,
        }),
      );
    });
  });

  describe("folds", () => {
    // Row-range folds rather than foldBufferRow: the fixture is plain text with
    // no grammar to say what is foldable.
    function foldTwoRegions() {
      useLines(20);
      editor.foldBufferRowRange(4, 6);
      editor.foldBufferRowRange(12, 14);
      component.updateSync();
      assert.ok(editor.isFoldedAtBufferRow(4));
      assert.ok(editor.isFoldedAtBufferRow(12));
    }

    it("keeps a fold the box is dragged across", () => {
      foldTwoRegions();

      // Screen row 4 is the folded region; the box runs from above it to below.
      element.dispatchEvent(eventAt("mousedown", { row: 2, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 6, column: 6 }, { button: 2 }));
      element.dispatchEvent(eventAt("mouseup", { row: 6, column: 6 }, { button: 2 }));

      assert.ok(editor.isFoldedAtBufferRow(4));
      assert.ok(editor.isFoldedAtBufferRow(12));
    });

    it("a plain selection still drops the fold it crosses", () => {
      // The control for the spec above: it proves this harness can see a fold
      // die, so asserting that one survived is not vacuous.
      foldTwoRegions();

      editor.setSelectedBufferRange([
        [5, 0],
        [5, 2],
      ]);

      assert.ok(!editor.isFoldedAtBufferRow(4));
      assert.ok(editor.isFoldedAtBufferRow(12));
    });

    it("never asks the marker index about folds while dragging", (t) => {
      // The fold pass costs two marker-index queries per write and per frame,
      // and it can only ever find a fold when a selection endpoint is inside
      // one -- which a box's endpoints, being positions the pointer resolved on
      // screen, never are. So this is what preserving folds actually buys, and
      // a call count is the only way to see it.
      useLines(20);
      const folds = t.mock.method(
        editor.displayLayer,
        "destroyFoldsContainingBufferPositions",
        () => {},
      );

      element.dispatchEvent(eventAt("mousedown", { row: 1, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 8, column: 6 }, { button: 2 }));
      element.dispatchEvent(eventAt("mouseup", { row: 8, column: 6 }, { button: 2 }));

      assert.equal(folds.mock.callCount(), 0);
    });
  });

  describe("previewing a box", () => {
    // Autoscroll is stubbed inert so nothing moves the viewport between the
    // scripted frames, which is what makes the translation counts exact.
    beforeEach((t) => {
      t.mock.method(component, "autoscrollOnMouseDrag", () => {});
    });

    it("checks a sticky anchor without copying the selection list", (t) => {
      mainModule.setEditor(editor);
      mainModule.stickyFlag = true;
      mainModule.mouseStart = { row: 1, column: 3 };
      t.mock.method(mainModule, "selectBox", () => {});
      const event = eventAt("mousedown", { row: 1, column: 3 }, { button: 0, shiftKey: true });
      const count = t.mock.method(editor, "getCursorCount");
      const copy = t.mock.method(editor, "getSelections");
      mainModule.mouseDown(event);
      assert.ok(count.mock.callCount() > 0);
      assert.equal(copy.mock.callCount(), 0);
      assert.deepEqual(mainModule.mouseStart, editor.getLastCursor().getScreenPosition());
      mainModule.finishGesture();
    });

    it("leaves a replacement selection alone when another command cancels the preview", async () => {
      useLines(10);
      element.dispatchEvent(
        eventAt("mousedown", { row: 1, column: 2 }, { button: 2, ctrlKey: true, metaKey: true }),
      );
      element.dispatchEvent(eventAt("mousemove", { row: 5, column: 6 }, { button: 2 }));
      await waitFrames(1);
      const replacement = [
        [7, 1],
        [7, 4],
      ];
      editor.setSelectedBufferRange(replacement, { reversed: true });
      assert.equal(mainModule.session, null);
      element.dispatchEvent(eventAt("mouseup", { row: 5, column: 6 }, { button: 2 }));
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [replacement],
      );
      assert.equal(editor.getLastSelection().isReversed(), true);
    });

    it("tracks changes of direction without publishing intermediate selections", async () => {
      useLines(10);
      const initial = editor.getSelectedBufferRanges();
      element.dispatchEvent(eventAt("mousedown", { row: 4, column: 4 }, { button: 2 }));
      for (const [row, column] of [
        [8, 7],
        [6, 7],
        [1, 7],
        [0, 7],
        [3, 2],
      ]) {
        element.dispatchEvent(eventAt("mousemove", { row, column }, { button: 2 }));
        await waitFrames(1);
        assert.deepEqual(editor.getSelectedBufferRanges(), initial);
        assert.equal(mainModule.session.rangesForRows(0, 9).length, Math.abs(row - 4) + 1);
      }
      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 2 }, { button: 2 }));
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [4, 2],
            [4, 4],
          ],
          [
            [3, 2],
            [3, 4],
          ],
        ],
      );
      assert.equal(
        editor.getSelections().every((s) => s.isReversed()),
        true,
      );
    });

    it("measures only rendered rows when resizing a tall preview", (t) => {
      useLines(10000);
      mainModule.setEditor(editor);
      mainModule.dragging = true;
      mainModule.mouseStart = { row: 0, column: 2 };
      const translate = t.mock.method(editor, "bufferRangesForScreenColumnBlock");
      const add = t.mock.method(editor, "addSelectionForBufferRange");
      for (const column of [2, 6, 3]) {
        mainModule.mouseEnd = { row: 9999, column };
        mainModule.selectBox();
        component.updateSync();
        assert.ok(component.decorationsToRender.cursors.length > 1);
        assert.equal(component.decorationsToMeasure.highlights.length > 0, column !== 2);
      }
      assert.ok(translate.mock.callCount() > 0);
      for (const [first, last] of globalThis.callArgs(translate)) {
        assert.ok(last - first < component.getRenderedEndRow() - component.getRenderedStartRow());
      }
      assert.equal(add.mock.callCount(), 0);
      assert.equal(editor.getCursorCount(), 1);
      mainModule.resetGesture();
    });

    it("commits offscreen rows after the viewport moves during a drag", () => {
      element.setUpdatedSynchronously(false);
      useLines(10000);
      component.setScrollTop(0);
      component.updateSync();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      component.setScrollTop(9994 * lineHeight);
      component.updateSync();
      element.dispatchEvent(eventAt("mousemove", { row: 9999, column: 5 }, { button: 2 }));
      mainModule.processDragFrame();
      component.updateSync();
      assert.equal(editor.getCursorCount(), 1);
      assert.ok(component.decorationsToMeasure.highlights.length > 0);
      element.dispatchEvent(eventAt("mouseup", { row: 9999, column: 5 }, { button: 2 }));
      assert.equal(editor.getCursorCount(), 10000);
      assert.deepEqual(editor.getLastCursor().getBufferPosition().toArray(), [9999, 5]);
      assert.deepEqual(editor.getSelections()[5000].getBufferRange().serialize(), [
        [5000, 2],
        [5000, 5],
      ]);
    });

    it("commits once before typing and ignores the remaining drag", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 2 }));
      await waitFrames(1);
      await editor.insertText("x");
      assert.equal(mainModule.dragging, false);
      assert.equal(mainModule.session, null);
      element.dispatchEvent(eventAt("mouseup", { row: 4, column: 6 }, { button: 2 }));
      assert.equal(editor.getCursorCount(), 4);
      assert.equal(editor.lineTextForBufferRow(3), "01x56789");
      assert.equal(editor.lineTextForBufferRow(4), "0123456789");
    });

    it("grows past a preserved selection without rewriting it", async (t) => {
      useLines(10);
      lumine.config.set("editor.multiCursorOnClick", true);
      editor.setSelectedBufferRange([
        [7, 0],
        [7, 3],
      ]);

      element.dispatchEvent(
        eventAt(
          "mousedown",
          { row: 0, column: 1 },
          {
            button: 2,
            ctrlKey: process.platform !== "darwin",
            metaKey: process.platform === "darwin",
          },
        ),
      );
      element.dispatchEvent(eventAt("mousemove", { row: 2, column: 5 }, { button: 2 }));
      await waitFrames(1);

      const preserved = t.mock.method(editor.getSelections()[0], "setBufferRange");
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 2 }));
      await waitFrames(1);
      assert.equal(preserved.mock.callCount(), 0);

      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 5 }, { button: 2 }));
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [7, 0],
            [7, 3],
          ],
          [
            [0, 1],
            [0, 5],
          ],
          [
            [1, 1],
            [1, 5],
          ],
          [
            [2, 1],
            [2, 5],
          ],
          [
            [3, 1],
            [3, 5],
          ],
        ],
      );
    });

    it("flips between bare cursors and real ranges at a content boundary", async () => {
      editor.setText("\n\n\n0123456789\n0123456789\n");
      component.updateSync();

      // The empty rows have nothing rendered to measure against, so the
      // pointer position must come from raw pixels: past the end of the line
      // the package counts character widths itself.
      element.dispatchEvent(
        eventAtPixel("mousedown", { top: lineHeight / 2, left: 0.2 * charWidth }, { button: 2 }),
      );
      const overEmptyRows = { top: 2.5 * lineHeight, left: 6.2 * charWidth };
      element.dispatchEvent(eventAtPixel("mousemove", overEmptyRows, { button: 2 }));
      await waitFrames(1);

      assert.deepEqual(
        mainModule.session.rangesForRows(0, 5).map((range) => range.serialize()),
        [
          [
            [0, 0],
            [0, 0],
          ],
          [
            [1, 0],
            [1, 0],
          ],
          [
            [2, 0],
            [2, 0],
          ],
        ],
      );

      element.dispatchEvent(
        eventAt("mousemove", { row: 3, column: 6, offset: 0.2 }, { button: 2 }),
      );
      await waitFrames(1);
      assert.deepEqual(
        mainModule.session.rangesForRows(0, 5).map((range) => range.serialize()),
        [
          [
            [3, 0],
            [3, 6],
          ],
        ],
      );

      element.dispatchEvent(eventAtPixel("mousemove", overEmptyRows, { button: 2 }));
      await waitFrames(1);
      assert.deepEqual(
        mainModule.session.rangesForRows(0, 5).map((range) => range.serialize()),
        [
          [
            [0, 0],
            [0, 0],
          ],
          [
            [1, 0],
            [1, 0],
          ],
          [
            [2, 0],
            [2, 0],
          ],
        ],
      );
      element.dispatchEvent(eventAtPixel("mouseup", overEmptyRows, { button: 2 }));
    });

    it("cancels the preview when the document changes under the gesture", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 6 }, { button: 2 }));
      await waitFrames(1);
      assert.ok(mainModule.session);
      editor.setTextInBufferRange(
        [
          [1, 0],
          [1, 0],
        ],
        "XX",
      );
      assert.equal(mainModule.session, null);
      assert.equal(mainModule.dragging, false);
      element.dispatchEvent(eventAt("mouseup", { row: 4, column: 6 }, { button: 2 }));
      assert.equal(editor.getCursorCount(), 1);
    });

    it("cancels when an external command consolidates existing cursors", async () => {
      useLines(8);
      editor.setSelectedBufferRanges([
        [
          [0, 1],
          [0, 1],
        ],
        [
          [2, 1],
          [2, 1],
        ],
      ]);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 6 }, { button: 2 }));
      await waitFrames(1);
      assert.ok(mainModule.session);
      editor.consolidateSelections();
      assert.equal(mainModule.session, null);
      assert.equal(editor.getCursorCount(), 1);
    });

    it("keeps a leftward box reversed while it grows", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 6 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 2 }, { button: 2 }));
      await waitFrames(1);
      element.dispatchEvent(eventAt("mousemove", { row: 5, column: 2 }, { button: 2 }));
      await waitFrames(1);

      element.dispatchEvent(eventAt("mouseup", { row: 5, column: 2 }, { button: 2 }));
      assert.equal(editor.getSelections().length, 6);
      assert.equal(
        editor.getSelections().every((selection) => selection.isReversed()),
        true,
      );
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [0, 2],
            [0, 6],
          ],
          [
            [1, 2],
            [1, 6],
          ],
          [
            [2, 2],
            [2, 6],
          ],
          [
            [3, 2],
            [3, 6],
          ],
          [
            [4, 2],
            [4, 6],
          ],
          [
            [5, 2],
            [5, 6],
          ],
        ],
      );
    });

    it("selects nothing while the box is past every line's end", async () => {
      editor.setText("01\n01\n01\n01\n");
      component.updateSync();
      editor.setSelectedBufferRange([
        [0, 0],
        [0, 0],
      ]);

      // No row reaches either edge. The original selection must survive commit.
      const right = 5.2 * charWidth;
      element.dispatchEvent(
        eventAtPixel("mousedown", { top: lineHeight / 2, left: right }, { button: 2 }),
      );
      for (const rows of [1.5, 2.5]) {
        element.dispatchEvent(
          eventAtPixel("mousemove", { top: rows * lineHeight, left: right }, { button: 2 }),
        );
        assert.deepEqual(
          editor.getSelectedBufferRanges().map((range) => range.serialize()),
          [
            [
              [0, 0],
              [0, 0],
            ],
          ],
        );
        assert.equal(editor.getCursorCount(), 1);
        await waitFrames(1);
      }
      element.dispatchEvent(
        eventAtPixel("mouseup", { top: 2.5 * lineHeight, left: right }, { button: 2 }),
      );
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [0, 0],
            [0, 0],
          ],
        ],
      );
    });
  });

  describe("walking the box in bulk", () => {
    // The old loop, kept verbatim as the reference: one translation per row,
    // and two more back for every row whose slice clipped to nothing.
    function referenceRangesForBox(start, end) {
      const zeroRanges = [];
      const realRanges = [];
      const reversed = end.column < start.column;
      const ascending = start.row <= end.row;
      for (let row = start.row; ascending ? row <= end.row : row >= end.row;) {
        const range = editor.bufferRangeForScreenRange([
          [row, start.column],
          [row, end.column],
        ]);
        if (!range.isEmpty()) {
          realRanges.push(range);
        } else {
          let pointStart = editor.screenPositionForBufferPosition(range.start);
          let pointEnd = editor.screenPositionForBufferPosition(range.end);
          if (reversed) [pointStart, pointEnd] = [pointEnd, pointStart];
          if (pointStart.column === start.column || pointEnd.column === end.column) {
            if (pointStart.column === 0 && pointEnd.column === 0) zeroRanges.push(range);
            else realRanges.push(range);
          }
        }
        ascending ? row++ : row--;
      }
      return realRanges.length ? realRanges : zeroRanges;
    }

    it("walks the block exactly as translating row by row would", () => {
      editor.setText("0123456789\n01\n\n0123456789\n0123456789\n\n01\n0123456789\n");
      editor.foldBufferRowRange(3, 4);
      component.updateSync();
      mainModule.editor = editor;

      const boxes = [
        [
          { row: 0, column: 2 },
          { row: 5, column: 6 },
        ],
        [
          { row: 5, column: 6 },
          { row: 0, column: 2 },
        ],
        [
          { row: 0, column: 6 },
          { row: 4, column: 2 },
        ],
        [
          { row: 1, column: 4 },
          { row: 2, column: 4 },
        ],
      ];
      for (const [start, end] of boxes) {
        const session = editor.beginColumnSelection(start);
        session.update(end);
        const ranges = session.rangesForRows(0, editor.getLastScreenRow());
        if (start.row > end.row) ranges.reverse();
        assert.deepEqual(ranges, referenceRangesForBox(start, end));
        session.cancel();
      }
    });
  });

  describe("when the editor is destroyed mid-gesture", () => {
    // Built before the editor dies: the helpers measure through the component,
    // which is gone afterwards.
    function startGestureAndDestroy() {
      const release = eventAt("mouseup", { row: 1, column: 5 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      assert.equal(mainModule.editor, editor);
      editor.destroy();
      return release;
    }

    it("lets go of the editor", () => {
      startGestureAndDestroy();
      assert.equal(mainModule.editor, null);
      assert.equal(mainModule.session, null);
      assert.equal(mainModule.editorDisposable, null);
      assert.equal(mainModule.dragging, false);
      assert.equal(mainModule.dragFrame.pending, false);
    });

    it("leaves the editor's own teardown to finish", (t) => {
      const restoreCursorLine = t.mock.method(editor, "decorateCursorLine");
      startGestureAndDestroy();
      // `component` is nulled on the line after `did-destroy` is emitted, so a
      // handler that threw would leave it set.
      assert.equal(editor.component, null);
      assert.equal(restoreCursorLine.mock.callCount(), 0);
    });

    it("survives the mouse up that follows", () => {
      const release = startGestureAndDestroy();
      // Called rather than dispatched: dispatchEvent swallows a listener's
      // exception into a global error report, so a throw would not be visible.
      assert.doesNotThrow(() => mainModule.mouseUp(release));
      assert.equal(mainModule.editor, null);
    });
  });

  describe("resolving the column under the pointer", () => {
    it("names the column the pointer is over", () => {
      mainModule.editor = editor;
      const position = mainModule.screenPositionForMouseEvent(
        eventAt("mousemove", {
          row: 0,
          column: 3,
        }),
      );
      assert.deepEqual(position, { row: 0, column: 3 });
    });

    it("counts whole characters past the end of the line", () => {
      mainModule.editor = editor;
      // The renderer clamps to the end of the line, so this is the one place
      // the package still counts in character widths — there is nothing drawn
      // out here to measure against.
      const position = mainModule.screenPositionForMouseEvent(
        eventAt("mousemove", {
          row: 0,
          column: 10,
          offset: 4.25,
        }),
      );
      assert.deepEqual(position, { row: 0, column: 14 });
    });

    it("looks past width that belongs to no column", () => {
      decorateWithHint([
        [0, 5],
        [0, 6],
      ]);

      // Every column from the fifth on is drawn a label's width to the right
      // of where a character count would put it.
      assert.ok(leftOf(0, 7) > 8 * charWidth);

      mainModule.editor = editor;
      const position = mainModule.screenPositionForMouseEvent(
        eventAt("mousemove", {
          row: 0,
          column: 7,
        }),
      );
      assert.deepEqual(position, { row: 0, column: 7 });
    });

    it("resolves a pointer on the label itself to the column it decorates", () => {
      decorateWithHint([
        [0, 5],
        [0, 6],
      ]);

      // The label fills the gap between the end of the fourth character and
      // the start of the fifth. No text is drawn there at all.
      const labelStart = leftOf(0, 4) + charWidth;
      const labelEnd = leftOf(0, 5);
      assert.ok(labelEnd - labelStart > charWidth);

      mainModule.editor = editor;
      const position = mainModule.screenPositionForMouseEvent(
        eventAtPixel("mousemove", { top: lineHeight / 2, left: (labelStart + labelEnd) / 2 }),
      );
      assert.deepEqual(position, { row: 0, column: 5 });
    });

    it("drags a rectangle in columns rather than in pixels", () => {
      decorateWithHint([
        [0, 2],
        [0, 3],
      ]);

      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 5 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 8 }, { button: 2 }));
      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 8 }, { button: 2 }));

      // The hinted row and the plain row select the same columns: the label
      // moved where those columns are drawn, not which characters they are.
      assert.deepEqual(
        editor.getSelectedBufferRanges().map((range) => range.serialize()),
        [
          [
            [0, 5],
            [0, 8],
          ],
          [
            [1, 5],
            [1, 8],
          ],
        ],
      );
    });
  });
});
