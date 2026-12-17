const path = require("path");

// Activate the checkout these specs live in rather than whichever copy the
// package name resolves to, which for a bundled package is the pinned one.
const packageRoot = path.join(__dirname, "..");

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
    jasmine.attachToDOM(workspaceElement);

    const pack = await lumine.packages.activatePackage(packageRoot);
    mainModule = pack.mainModule;

    editor = await lumine.workspace.open();
    editor.setText("0123456789\nabcdefghij\n");
    element = editor.getElement();
    component = element.getComponent();
    component.updateSync();

    charWidth = editor.getDefaultCharWidth();
    lineHeight = editor.getLineHeightInPixels();
    expect(charWidth).toBeGreaterThan(0);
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

  describe("package lifecycle", () => {
    it("activates and deactivates cleanly", async () => {
      expect(lumine.packages.isPackageActive("column-selection")).toBe(true);
      await lumine.packages.deactivatePackage("column-selection");
      expect(lumine.packages.isPackageActive("column-selection")).toBe(false);
    });

    it("resets the drag-frame state when reactivated", async () => {
      const previous = mainModule.dragFrame;
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      expect(previous.pending).toBeTrue();
      await lumine.packages.deactivatePackage("column-selection");
      expect(previous.pending).toBeFalse();
      mainModule = (await lumine.packages.activatePackage(packageRoot)).mainModule;
      expect(mainModule.dragFrame).not.toBe(previous);
      expect(mainModule.dragFrame.pending).toBeFalse();
      expect(mainModule.dragNeedsSelection).toBeFalse();
    });

    it("keeps no editor subscription after a gesture", () => {
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      expect(mainModule.editorDisposable).toBeTruthy();

      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 5 }, { button: 2 }));
      expect(mainModule.editorDisposable).toBeNull();
      expect(mainModule.editor).toBeNull();
    });

    it("does not start a gesture from a mini editor", () => {
      const miniEditor = lumine.workspace.buildTextEditor({ mini: true });
      const miniElement = lumine.views.getView(miniEditor);
      lumine.workspace.getElement().appendChild(miniElement);

      try {
        expect(mainModule.findEditor({ target: miniElement })).toBeNull();
        expect(mainModule.editor).toBeNull();
      } finally {
        miniEditor.destroy();
      }
    });

    it("disposes every listener it registered", async () => {
      const owner = mainModule.disposables;
      const removed = spyOn(window, "removeEventListener").and.callThrough();
      await lumine.packages.deactivatePackage("column-selection");
      for (const type of ["mousedown", "mouseup", "mousemove", "contextmenu"])
        expect(
          removed.calls
            .allArgs()
            .some((args) => args[0] === type && typeof args[1] === "function" && args[2] === true),
        ).toBeTrue();
      expect(owner.disposables).toBeNull();
      expect(mainModule.disposables).toBeNull();
    });
  });

  describe("the drag frame loop", () => {
    it("finishes a drag released over the status bar without swallowing the release", () => {
      const bar = document.createElement("status-bar");
      jasmine.attachToDOM(bar);
      const atomicTabs = editor.hasAtomicSoftTabs();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 2 }));
      expect(element).toHaveClass("column-selection");
      const release = new MouseEvent("mouseup", { button: 2, bubbles: true, cancelable: true });
      bar.dispatchEvent(release);
      expect(release.defaultPrevented).toBeFalse();
      expect(editor.getSelectedBufferRanges()).toEqual([
        [
          [0, 2],
          [0, 5],
        ],
        [
          [1, 2],
          [1, 5],
        ],
      ]);
      expect(element).not.toHaveClass("column-selection");
      expect(editor.hasAtomicSoftTabs()).toBe(atomicTabs);
      expect(mainModule.editor).toBeNull();
      expect(mainModule.dragFrame.pending).toBeFalse();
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
        expect(ranges.length).toBe(2);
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
        expect(mainModule.dragging).toBeFalse();
        expect(mainModule.dragFrame.pending).toBeFalse();
        expect(element).not.toHaveClass("column-selection");
        expect(editor.hasAtomicSoftTabs()).toBe(atomicTabs);
        expect(mainModule.editor).toBeNull();
        await waitFrames();
        expect(editor.getSelectedBufferRanges()).toEqual(ranges);
      });
    }

    it("ignores the old frame if the next gesture starts before the callback arrives", () => {
      const callbacks = [];
      spyOn(window, "requestAnimationFrame").and.callFake((callback) => callbacks.push(callback));
      spyOn(window, "cancelAnimationFrame");
      const processFrame = spyOn(mainModule, "processDragFrame").and.returnValue(false);
      mainModule.setEditor(editor);
      mainModule.dragging = true;
      mainModule.scheduleDragFrame();
      mainModule.scheduleDragFrame();
      expect(callbacks.length).toBe(1);
      mainModule.resetGesture();
      expect(window.cancelAnimationFrame).toHaveBeenCalledWith(1);
      mainModule.setEditor(editor);
      mainModule.dragging = true;
      mainModule.scheduleDragFrame();
      callbacks[0]();
      expect(processFrame).not.toHaveBeenCalled();
      expect(mainModule.dragFrame.pending).toBeTrue();
      callbacks[1]();
      expect(processFrame).toHaveBeenCalledTimes(1);
      expect(mainModule.dragFrame.pending).toBeFalse();
    });

    it("stops when picker mode takes the mouse up", () => {
      // Sticky mode makes the left button start a drag, which is what puts the
      // release into the picker's `which === 1` branch -- the one path out of
      // a gesture that never reaches resetGesture.
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 0 }));
      expect(mainModule.dragging).toBe(true);

      mainModule.togglePicker();
      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 5 }, { button: 0 }));

      expect(mainModule.dragging).toBe(false);
    });

    it("really stops scheduling frames", async () => {
      const scrolls = spyOn(component, "autoscrollOnMouseDrag");
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mousemove", { row: 1, column: 5 }, { button: 0 }));

      await waitFrames(2);
      expect(scrolls.calls.count()).toBeGreaterThan(0);

      mainModule.togglePicker();
      element.dispatchEvent(eventAt("mouseup", { row: 1, column: 5 }, { button: 0 }));
      const settled = scrolls.calls.count();

      await waitFrames(3);
      expect(scrolls.calls.count()).toBe(settled);
      expect(mainModule.dragFrame.pending).toBeFalse();
    });

    it("starts one loop per gesture, not one per press", () => {
      // Sticky mode accepts the left button and the configured button both, so
      // two presses without a release in between used to arm two loops -- and
      // two loops scroll at twice the speed, which grows the box faster still.
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mousemove", { row: 0, column: 3 }, { button: 0 }));
      expect(mainModule.dragFrame.pending).toBeTrue();

      const schedule = spyOn(mainModule.dragFrame, "schedule").and.callThrough();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 3 }, { button: 2 }));
      expect(schedule).not.toHaveBeenCalled();
      expect(mainModule.dragFrame.pending).toBeTrue();

      element.dispatchEvent(eventAt("mouseup", { row: 0, column: 3 }, { button: 2 }));
      expect(mainModule.dragFrame.pending).toBeFalse();
    });

    it("coalesces moves and resolves the latest pointer after autoscroll", async () => {
      const firstMove = eventAt("mousemove", { row: 1, column: 4 }, { button: 2 });
      const lastMove = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      await waitFrames(1);

      const calls = [];
      const scroll = spyOn(component, "autoscrollOnMouseDrag").and.callFake((event) => {
        calls.push(["scroll", event]);
        return true;
      });
      const select = spyOn(mainModule, "selectBox").and.callFake((event) => {
        calls.push(["select", event]);
      });
      spyOn(component, "updateSync").and.callFake(() => {
        calls.push(["update"]);
      });

      element.dispatchEvent(firstMove);
      element.dispatchEvent(lastMove);
      await waitFrames(1);

      expect(scroll.calls.count()).toBe(1);
      expect(select.calls.count()).toBe(1);
      const scrollIndex = calls.findIndex(([name]) => name === "scroll");
      expect(calls.slice(scrollIndex)).toEqual([
        ["scroll", lastMove],
        ["select", lastMove],
        ["update"],
      ]);
      element.dispatchEvent(release);
    });

    it("does not resolve a stationary pointer while the viewport stands still", async () => {
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      const scroll = spyOn(component, "autoscrollOnMouseDrag").and.returnValue(false);
      const select = spyOn(mainModule, "selectBox").and.callThrough();

      element.dispatchEvent(move);
      await waitFrames(1);
      expect(select.calls.count()).toBe(1);
      expect(mainModule.dragFrame.pending).toBeFalse();

      select.calls.reset();
      const settledScrolls = scroll.calls.count();
      await waitFrames(3);
      expect(select.calls.count()).toBe(0);
      expect(scroll.calls.count()).toBe(settledScrolls);
      element.dispatchEvent(release);
    });

    it("keeps scheduling only while autoscroll advances", async () => {
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      const scroll = spyOn(component, "autoscrollOnMouseDrag").and.returnValues(true, true, false);
      const select = spyOn(mainModule, "selectBox");

      element.dispatchEvent(move);
      await waitFrames(3);

      expect(scroll.calls.count()).toBe(3);
      expect(select.calls.count()).toBe(2);
      expect(mainModule.dragFrame.pending).toBeFalse();
      element.dispatchEvent(release);
    });

    it("resolves an externally scrolled viewport without another mousemove", async () => {
      useLines(200);
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      spyOn(component, "autoscrollOnMouseDrag").and.returnValue(false);
      const select = spyOn(mainModule, "selectBox").and.callThrough();

      element.dispatchEvent(move);
      await waitFrames(1);
      select.calls.reset();

      component.setScrollTop(3 * lineHeight);
      component.updateSync();
      await waitFrames(1);

      expect(select.calls.count()).toBe(1);
      expect(mainModule.mouseEnd.row).toBe(5);
      element.dispatchEvent(release);
    });

    it("does not run a queued drag frame after picker mode takes over", async () => {
      const move = eventAt("mousemove", { row: 2, column: 6 }, { button: 0 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 0 });
      mainModule.toggleSticky();
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0 }));
      const scroll = spyOn(component, "autoscrollOnMouseDrag");
      const select = spyOn(mainModule, "selectBox");

      element.dispatchEvent(move);
      expect(mainModule.dragFrame.pending).toBeTrue();
      mainModule.togglePicker();
      expect(mainModule.dragFrame.pending).toBeFalse();
      await waitFrames(2);
      element.dispatchEvent(release);

      expect(scroll).not.toHaveBeenCalled();
      expect(select).not.toHaveBeenCalled();
      expect(mainModule.dragFrame.pending).toBeFalse();
      expect(mainModule.dragNeedsSelection).toBeFalse();
    });

    it("flushes a pending move when typing beats the first frame", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 2 }));
      await editor.insertText("x");
      expect(mainModule.session).toBeNull();
      expect(mainModule.dragFrame.pending).toBeFalse();
      expect(editor.getCursorCount()).toBe(4);
      expect(editor.lineTextForBufferRow(3)).toBe("01x56789");
    });

    it("owns sticky presses inside a line and frees the preview on deactivation", async () => {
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
      const native = spyOn(component, "handleMouseDragUntilMouseUp").and.callThrough();
      lines.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 0, detail: 1 }));
      lines.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 0 }));
      mainModule.processDragFrame();
      expect(native).not.toHaveBeenCalled();
      expect(editor.getSelectedBufferRanges()).toEqual(old);
      expect(mainModule.session).toBeTruthy();
      await lumine.packages.deactivatePackage("column-selection");
      expect(editor.columnSelection).toBeNull();
      expect(editor.getSelectedBufferRanges()).toEqual(old);
      expect(element).not.toHaveClass("column-selection");
    });

    it("flushes only the latest queued move when mouseup beats the frame", async () => {
      const firstMove = eventAt("mousemove", { row: 1, column: 4 }, { button: 2 });
      const lastMove = eventAt("mousemove", { row: 2, column: 6 }, { button: 2 });
      const release = eventAt("mouseup", { row: 2, column: 6 }, { button: 2 });
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      const scroll = spyOn(component, "autoscrollOnMouseDrag").and.returnValue(false);
      const select = spyOn(mainModule, "selectBox");

      element.dispatchEvent(firstMove);
      element.dispatchEvent(lastMove);
      element.dispatchEvent(release);
      await waitFrames(1);

      expect(scroll.calls.count()).toBe(1);
      expect(select.calls.count()).toBe(1);
      expect(select.calls.argsFor(0)).toEqual([lastMove]);
      expect(mainModule.dragFrame.pending).toBeFalse();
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

      expect(editor.getCursorCount()).toBe(1);
      expect(mainModule.session.rangesForRows(0, 3).length).toBe(4);
      expect(editor.getSelectedBufferRanges()[0]).toEqual([
        [0, 0],
        [0, 0],
      ]);

      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 5 }, { button: 0 }));

      expect(editor.getSelectedBufferRanges()).toEqual([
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
      ]);
      expect(editor.getSelections().map((selection) => selection.isReversed())).toEqual([
        false,
        false,
        false,
        false,
      ]);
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

      expect(editor.getSelectedBufferRanges()).toEqual([
        [
          [1, 0],
          [1, 10],
        ],
      ]);
      expect(mainModule.session.rangesForRows(0, 3).length).toBe(4);

      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 6 }, { button: 2 }));

      // Selections come back in the order they were created, so the preserved
      // one keeps its slot at the front and the box row it swallowed is simply
      // absent -- row 1's [1, 2]-[1, 6] is inside it.
      expect(editor.getSelectedBufferRanges()).toEqual([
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
      ]);
    });
  });

  describe("scrolling", () => {
    it("follows a sticky gesture to the bottom edge", () => {
      useLines(200);
      editor.setCursorScreenPosition([0, 0]);
      mainModule.toggleSticky();
      expect(component.getScrollTop()).toBe(0);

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

      expect(component.getScrollTop()).toBeGreaterThan(0);
    });

    it("cancels a picker whose first corner disappeared between clicks", () => {
      useLines(8);
      mainModule.togglePicker();
      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 2 }, { button: 0 }));
      expect(mainModule.pickerFlag).toBe(1);
      editor.setText("short");
      component.updateSync();
      expect(mainModule.pickerFlag).toBeFalse();
      expect(mainModule.editorDisposable).toBeNull();
      expect(mainModule.session).toBeNull();
      element.dispatchEvent(eventAt("mouseup", { row: 0, column: 3 }, { button: 0 }));
      expect(editor.getCursorCount()).toBe(1);
    });

    it("completes a picker box without moving the viewport", () => {
      useLines(200);
      mainModule.togglePicker();
      const before = component.getScrollTop();

      element.dispatchEvent(eventAt("mouseup", { row: 0, column: 2 }, { button: 0 }));
      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 6 }, { button: 0 }));
      component.updateSync();

      expect(component.getScrollTop()).toBe(before);
      expect(mainModule.pickerFlag).toBe(false);
      expect(editor.getSelectedBufferRanges()).toEqual([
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
      ]);
    });

    it("keeps the box synchronized through diagonal autoscroll into scroll-past-end", async () => {
      useLines(200);
      editor.update({ scrollPastEnd: true });
      component.updateSync();
      const lastRow = editor.getLastScreenRow();
      component.setScrollTop(component.getMaxScrollTop() - 4 * lineHeight);
      component.updateSync();
      expect(component.getContentHeight() - component.getScrollTop()).toBeLessThan(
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

      expect(component.getScrollTop()).toBe(component.getMaxScrollTop());
      expect(mainModule.mouseEnd.row).toBe(lastRow);

      const resolve = spyOn(mainModule, "screenPositionForMouseEvent").and.callThrough();
      await waitFrames(3);
      expect(resolve.calls.count()).toBe(0);
      expect(mainModule.dragFrame.pending).toBeFalse();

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
      expect(component.getScrollTop()).toBe(beforeReturn);
      expect(mainModule.mouseEnd.row).toBe(lastRow);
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
      expect(editor.isFoldedAtBufferRow(4)).toBeTruthy();
      expect(editor.isFoldedAtBufferRow(12)).toBeTruthy();
    }

    it("keeps a fold the box is dragged across", () => {
      foldTwoRegions();

      // Screen row 4 is the folded region; the box runs from above it to below.
      element.dispatchEvent(eventAt("mousedown", { row: 2, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 6, column: 6 }, { button: 2 }));
      element.dispatchEvent(eventAt("mouseup", { row: 6, column: 6 }, { button: 2 }));

      expect(editor.isFoldedAtBufferRow(4)).toBeTruthy();
      expect(editor.isFoldedAtBufferRow(12)).toBeTruthy();
    });

    it("a plain selection still drops the fold it crosses", () => {
      // The control for the spec above: it proves this harness can see a fold
      // die, so asserting that one survived is not vacuous.
      foldTwoRegions();

      editor.setSelectedBufferRange([
        [5, 0],
        [5, 2],
      ]);

      expect(editor.isFoldedAtBufferRow(4)).toBeFalsy();
      expect(editor.isFoldedAtBufferRow(12)).toBeTruthy();
    });

    it("never asks the marker index about folds while dragging", () => {
      // The fold pass costs two marker-index queries per write and per frame,
      // and it can only ever find a fold when a selection endpoint is inside
      // one -- which a box's endpoints, being positions the pointer resolved on
      // screen, never are. So this is what preserving folds actually buys, and
      // a call count is the only way to see it.
      useLines(20);
      const folds = spyOn(editor.displayLayer, "destroyFoldsContainingBufferPositions");

      element.dispatchEvent(eventAt("mousedown", { row: 1, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 8, column: 6 }, { button: 2 }));
      element.dispatchEvent(eventAt("mouseup", { row: 8, column: 6 }, { button: 2 }));

      expect(folds.calls.count()).toBe(0);
    });
  });

  describe("previewing a box", () => {
    // Autoscroll is stubbed inert so nothing moves the viewport between the
    // scripted frames, which is what makes the translation counts exact.
    beforeEach(() => {
      spyOn(component, "autoscrollOnMouseDrag");
    });

    it("checks a sticky anchor without copying the selection list", () => {
      mainModule.setEditor(editor);
      mainModule.stickyFlag = true;
      mainModule.mouseStart = { row: 1, column: 3 };
      spyOn(mainModule, "selectBox");
      const event = eventAt("mousedown", { row: 1, column: 3 }, { button: 0, shiftKey: true });
      const count = spyOn(editor, "getCursorCount").and.callThrough();
      const copy = spyOn(editor, "getSelections").and.callThrough();
      mainModule.mouseDown(event);
      expect(count).toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      expect(mainModule.mouseStart).toEqual(editor.getLastCursor().getScreenPosition());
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
      expect(mainModule.session).toBeNull();
      element.dispatchEvent(eventAt("mouseup", { row: 5, column: 6 }, { button: 2 }));
      expect(editor.getSelectedBufferRanges()).toEqual([replacement]);
      expect(editor.getLastSelection().isReversed()).toBeTrue();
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
        expect(editor.getSelectedBufferRanges()).toEqual(initial);
        expect(mainModule.session.rangesForRows(0, 9).length).toBe(Math.abs(row - 4) + 1);
      }
      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 2 }, { button: 2 }));
      expect(editor.getSelectedBufferRanges()).toEqual([
        [
          [4, 2],
          [4, 4],
        ],
        [
          [3, 2],
          [3, 4],
        ],
      ]);
      expect(editor.getSelections().every((s) => s.isReversed())).toBeTrue();
    });

    it("measures only rendered rows when resizing a tall preview", () => {
      useLines(10000);
      mainModule.setEditor(editor);
      mainModule.dragging = true;
      mainModule.mouseStart = { row: 0, column: 2 };
      const translate = spyOn(editor, "bufferRangesForScreenColumnBlock").and.callThrough();
      const add = spyOn(editor, "addSelectionForBufferRange").and.callThrough();
      for (const column of [2, 6, 3]) {
        mainModule.mouseEnd = { row: 9999, column };
        mainModule.selectBox();
        component.updateSync();
        expect(component.decorationsToRender.cursors.length).toBeGreaterThan(1);
        expect(component.decorationsToMeasure.highlights.length > 0).toBe(column !== 2);
      }
      expect(translate).toHaveBeenCalled();
      for (const [first, last] of translate.calls.allArgs()) {
        expect(last - first).toBeLessThan(
          component.getRenderedEndRow() - component.getRenderedStartRow(),
        );
      }
      expect(add).not.toHaveBeenCalled();
      expect(editor.getCursorCount()).toBe(1);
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
      expect(editor.getCursorCount()).toBe(1);
      expect(component.decorationsToMeasure.highlights.length).toBeGreaterThan(0);
      element.dispatchEvent(eventAt("mouseup", { row: 9999, column: 5 }, { button: 2 }));
      expect(editor.getCursorCount()).toBe(10000);
      expect(editor.getLastCursor().getBufferPosition()).toEqual([9999, 5]);
      expect(editor.getSelections()[5000].getBufferRange()).toEqual([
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
      expect(mainModule.dragging).toBeFalse();
      expect(mainModule.session).toBeNull();
      element.dispatchEvent(eventAt("mouseup", { row: 4, column: 6 }, { button: 2 }));
      expect(editor.getCursorCount()).toBe(4);
      expect(editor.lineTextForBufferRow(3)).toBe("01x56789");
      expect(editor.lineTextForBufferRow(4)).toBe("0123456789");
    });

    it("grows past a preserved selection without rewriting it", async () => {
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

      const preserved = spyOn(editor.getSelections()[0], "setBufferRange").and.callThrough();
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 5 }, { button: 2 }));
      await waitFrames(1);
      expect(preserved.calls.count()).toBe(0);

      element.dispatchEvent(eventAt("mouseup", { row: 3, column: 5 }, { button: 2 }));
      expect(editor.getSelectedBufferRanges()).toEqual([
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
      ]);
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

      expect(mainModule.session.rangesForRows(0, 5)).toEqual([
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
      ]);

      element.dispatchEvent(
        eventAt("mousemove", { row: 3, column: 6, offset: 0.2 }, { button: 2 }),
      );
      await waitFrames(1);
      expect(mainModule.session.rangesForRows(0, 5)).toEqual([
        [
          [3, 0],
          [3, 6],
        ],
      ]);

      element.dispatchEvent(eventAtPixel("mousemove", overEmptyRows, { button: 2 }));
      await waitFrames(1);
      expect(mainModule.session.rangesForRows(0, 5)).toEqual([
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
      ]);
      element.dispatchEvent(eventAtPixel("mouseup", overEmptyRows, { button: 2 }));
    });

    it("cancels the preview when the document changes under the gesture", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 2 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 6 }, { button: 2 }));
      await waitFrames(1);
      expect(mainModule.session).toBeTruthy();
      editor.setTextInBufferRange(
        [
          [1, 0],
          [1, 0],
        ],
        "XX",
      );
      expect(mainModule.session).toBeNull();
      expect(mainModule.dragging).toBeFalse();
      element.dispatchEvent(eventAt("mouseup", { row: 4, column: 6 }, { button: 2 }));
      expect(editor.getCursorCount()).toBe(1);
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
      expect(mainModule.session).toBeTruthy();
      editor.consolidateSelections();
      expect(mainModule.session).toBeNull();
      expect(editor.getCursorCount()).toBe(1);
    });

    it("keeps a leftward box reversed while it grows", async () => {
      useLines(8);
      element.dispatchEvent(eventAt("mousedown", { row: 0, column: 6 }, { button: 2 }));
      element.dispatchEvent(eventAt("mousemove", { row: 3, column: 2 }, { button: 2 }));
      await waitFrames(1);
      element.dispatchEvent(eventAt("mousemove", { row: 5, column: 2 }, { button: 2 }));
      await waitFrames(1);

      element.dispatchEvent(eventAt("mouseup", { row: 5, column: 2 }, { button: 2 }));
      expect(editor.getSelections().length).toBe(6);
      expect(editor.getSelections().every((selection) => selection.isReversed())).toBe(true);
      expect(editor.getSelectedBufferRanges()).toEqual([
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
      ]);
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
        expect(editor.getSelectedBufferRanges()).toEqual([
          [
            [0, 0],
            [0, 0],
          ],
        ]);
        expect(editor.getCursorCount()).toBe(1);
        await waitFrames(1);
      }
      element.dispatchEvent(
        eventAtPixel("mouseup", { top: 2.5 * lineHeight, left: right }, { button: 2 }),
      );
      expect(editor.getSelectedBufferRanges()).toEqual([
        [
          [0, 0],
          [0, 0],
        ],
      ]);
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
        expect(ranges).toEqual(referenceRangesForBox(start, end));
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
      expect(mainModule.editor).toBe(editor);
      editor.destroy();
      return release;
    }

    it("lets go of the editor", () => {
      startGestureAndDestroy();
      expect(mainModule.editor).toBeNull();
      expect(mainModule.session).toBeNull();
      expect(mainModule.editorDisposable).toBeNull();
      expect(mainModule.dragging).toBe(false);
      expect(mainModule.dragFrame.pending).toBeFalse();
    });

    it("leaves the editor's own teardown to finish", () => {
      const restoreCursorLine = spyOn(editor, "decorateCursorLine").and.callThrough();
      startGestureAndDestroy();
      // `component` is nulled on the line after `did-destroy` is emitted, so a
      // handler that threw would leave it set.
      expect(editor.component).toBeNull();
      expect(restoreCursorLine).not.toHaveBeenCalled();
    });

    it("survives the mouse up that follows", () => {
      const release = startGestureAndDestroy();
      // Called rather than dispatched: dispatchEvent swallows a listener's
      // exception into a global error report, so a throw would not be visible.
      expect(() => mainModule.mouseUp(release)).not.toThrow();
      expect(mainModule.editor).toBeNull();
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
      expect(position).toEqual({ row: 0, column: 3 });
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
      expect(position).toEqual({ row: 0, column: 14 });
    });

    it("looks past width that belongs to no column", () => {
      decorateWithHint([
        [0, 5],
        [0, 6],
      ]);

      // Every column from the fifth on is drawn a label's width to the right
      // of where a character count would put it.
      expect(leftOf(0, 7)).toBeGreaterThan(8 * charWidth);

      mainModule.editor = editor;
      const position = mainModule.screenPositionForMouseEvent(
        eventAt("mousemove", {
          row: 0,
          column: 7,
        }),
      );
      expect(position).toEqual({ row: 0, column: 7 });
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
      expect(labelEnd - labelStart).toBeGreaterThan(charWidth);

      mainModule.editor = editor;
      const position = mainModule.screenPositionForMouseEvent(
        eventAtPixel("mousemove", { top: lineHeight / 2, left: (labelStart + labelEnd) / 2 }),
      );
      expect(position).toEqual({ row: 0, column: 5 });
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
      expect(editor.getSelectedBufferRanges()).toEqual([
        [
          [0, 5],
          [0, 8],
        ],
        [
          [1, 5],
          [1, 8],
        ],
      ]);
    });
  });
});
