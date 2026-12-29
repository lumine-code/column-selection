const { AnimationFrame, CompositeDisposable, Disposable } = require("lumine");

const primaryModifier = (event) => (process.platform === "darwin" ? event.metaKey : event.ctrlKey);
const isMacContextClick = (event) =>
  process.platform === "darwin" && event.which === 1 && event.ctrlKey;
// MouseEvent.button orders the middle and secondary buttons differently from buttons.
const buttonMasks = [1, 4, 2];
const WHEEL_QUIET_MS = 160;

module.exports = {
  provideBackgroundTips() {
    return {
      packageName: "column-selection",
      tips: [
        "You can keep rectangular selection on for repeated mouse gestures with {{ 'column-selection:sticky' | keystroke }}",
      ],
    };
  },

  activate() {
    this.editor = null;
    this.editorElement = null;
    this.editorDisposable = null;
    this.context = false;
    this.switch = null;
    this.statusBarConnections = new Map();
    this.session = null;
    this.preserve = false;
    this.mouseStart = null;
    this.mouseEnd = null;
    this.dragging = false;
    this.dragFrame = new AnimationFrame();
    this.dragNeedsSelection = false;
    this.runDragFrame = (timestamp) => {
      if (this.processDragFrame({ timestamp })) this.scheduleDragFrame();
    };
    this.selecting = false;
    this.stickyFlag = false;
    this.pickerFlag = false;
    this.lastMoveEvent = null;
    this.showStatusBar = lumine.config.get("column-selection.statusBar");

    const packageMain = this;
    const ownsWidget = ({ target }) => {
      const widget = target.closest(".column-selection-icon");
      return this.statusBarConnections?.values().some((connection) => connection.widget === widget);
    };

    this.disposables = new CompositeDisposable(
      this.dragFrame,
      lumine.config.observe("editor.multiCursorOnClick", (value) => {
        this.multiCursorOnClick = value;
      }),
      lumine.config.observe("column-selection.mouseButton", (value) => {
        this.mouseButton = value;
      }),
      lumine.config.observe("column-selection.selectKey", (value) => {
        this.selectKey = value;
      }),
      lumine.config.onDidChange("column-selection.statusBar", ({ newValue }) => {
        this.showStatusBar = newValue;
        newValue ? this.activateStatusBar() : this.deactivateStatusBar();
      }),
      lumine.commands.add("lumine-workspace", {
        "column-selection:sticky": {
          description: "Keep column selection on, without holding the modifier.",
          checked: () => Boolean(this.stickyFlag),
          didDispatch: () => this.toggleSticky(),
        },
        "column-selection:picker": {
          description: "Turn on the pointer mode that drags out a column block.",
          checked: () => Boolean(this.pickerFlag),
          didDispatch: () => this.togglePicker(),
        },
      }),
      // The modes are shared across windows. Register the menu once and
      // resolve ownership only when a user opens it on a live widget.
      lumine.contextMenu.add({
        ".column-selection-icon": {
          commandTarget: "focus",
          items: [
            { type: "separator" },
            ...[
              ["Sticky Mode", "sticky", "stickyFlag"],
              ["Picker Mode", "picker", "pickerFlag"],
            ].map(([label, command, state]) => ({
              label,
              command: `column-selection:${command}`,
              type: "checkbox",
              shouldDisplay: ownsWidget,
              created() {
                this.checked = Boolean(packageMain[state]);
              },
            })),
            { type: "separator" },
          ],
        },
      }),
    );

    const owner = this.disposables;
    owner.add(
      lumine.workspace.observeWindows((presentation) => {
        const window = presentation.getDOMWindow();
        const subscriptions = new CompositeDisposable();
        for (const [type, method] of [
          ["mousedown", "mouseDown"],
          ["mouseup", "mouseUp"],
          ["mousemove", "mouseMove"],
          ["contextmenu", "contextMenu"],
        ]) {
          const listener = this[method].bind(this);
          window.addEventListener(type, listener, true);
          subscriptions.add(new Disposable(() => window.removeEventListener(type, listener, true)));
        }
        subscriptions.add(
          presentation.onWillDestroy(() => {
            if (this.editorElement?.ownerDocument === presentation.getDocument()) {
              this.finishGesture();
            }
            owner.remove(subscriptions);
            subscriptions.dispose();
          }),
        );
        owner.add(subscriptions);
      }),
    );
  },

  deactivate() {
    const owner = this.disposables;
    const connections = this.statusBarConnections;
    this.disposables = null;
    this.statusBarConnections = null;
    this.resetGesture();
    owner?.dispose();
    for (const connection of connections?.values() ?? [])
      this.destroyStatusBarConnection(connection);
    connections?.clear();
    this.syncStatusBarFields();
  },

  registerEventListener(element, type, listener, options) {
    element.addEventListener(type, listener, options);
    this.disposables.add(
      new Disposable(() => element.removeEventListener(type, listener, options)),
    );
  },

  toggleSticky() {
    this.stickyFlag = !this.stickyFlag;
    for (const connection of this.statusBarConnections?.values() ?? [])
      connection.widget?.updateSticky();
    lumine.commands.invalidateAvailability();
  },

  togglePicker() {
    this.pickerFlag = this.pickerFlag ? false : true;
    if (this.pickerFlag) {
      if (this.dragging) this.resetGesture();
      this.dragFrame.cancel();
      this.dragNeedsSelection = false;
    } else {
      this.finishGesture();
    }
    this.updatePicker();
  },

  updatePicker() {
    for (const connection of this.statusBarConnections?.values() ?? [])
      connection.widget?.updatePicker();
    lumine.commands.invalidateAvailability();
  },

  findEditor(event) {
    if (!this.editor) {
      const editor = lumine.workspace.getTextEditorForElement(event?.target, {
        includeMini: false,
      });
      if (editor) this.setEditor(editor);
    }
    return this.editor;
  },

  setEditor(editor) {
    this.editor = editor;
    const didScroll = () => {
      if (this.dragging && !this.pickerFlag && this.lastMoveEvent) {
        this.dragNeedsSelection = true;
        this.scheduleDragFrame();
      }
    };
    // Keep the actual gesture surface. A scroll observer can replace its
    // model, and getElement() on the old model would then create a new view.
    const element = editor.getElement();
    this.editorElement = element;
    const owner = element.ownerDocument.defaultView;
    this.wheelUntil = -Infinity;
    this.previousDragFrame = undefined;
    const noteWheel = () => {
      if (!this.dragging || this.pickerFlag) return;
      this.wheelUntil = owner.performance.now() + WHEEL_QUIET_MS;
      this.previousDragFrame = undefined;
    };
    const onBlur = () => {
      if (this.dragging) this.cancelDrag();
    };
    owner.addEventListener("blur", onBlur);
    element.addEventListener("wheel", noteWheel, { passive: true });
    this.editorDisposable = new CompositeDisposable(
      new Disposable(() => owner.removeEventListener("blur", onBlur)),
      new Disposable(() => element.removeEventListener("wheel", noteWheel)),
      element.onDidEndScrollAnimation(noteWheel),
      editor.onDidDestroy(() => this.resetGesture()),
      element.onDidChangeScrollTop(didScroll),
      element.onDidChangeScrollLeft(didScroll),
      element.onDidDetach(() => this.finishGesture()),
    );
  },

  shouldStartSelection(event) {
    if (this.stickyFlag && event.which === 1) return true;
    if (!this.mouseButton || event.which !== this.mouseButton) return false;

    switch (this.selectKey) {
      case 0:
        return true;
      case 1:
        return event.shiftKey;
      case 2:
        return event.altKey;
      case 3:
        return event.ctrlKey;
      default:
        return false;
    }
  },

  screenPositionForMouseEvent(event) {
    return this.editor.getElement().screenPositionForColumnSelection(event);
  },

  mouseDown(event) {
    // Capture runs before the editor and embedded controls. Only claim a
    // configured middle drag on the text surface when autoscroll is off.
    if (event.button === 1) {
      if (
        this.pickerFlag ||
        event.defaultPrevented ||
        lumine.config.get("editor.middleClickScroll")
      )
        return;
      if (
        !event.target?.closest?.(".line[data-screen-row]") &&
        !event.target?.matches?.(".lines, lumine-text-editor")
      )
        return;
    }
    if (isMacContextClick(event)) {
      this.context = false;
      return;
    }
    if (event.target?.closest?.("status-bar, status-bar-tile")) return;
    if (this.pickerFlag) {
      if (!this.findEditor(event)) return;
      event.preventDefault();
      event.stopPropagation();
      return;
    }

    if (this.stickyFlag && event.which === 1 && event.shiftKey) {
      if (!this.findEditor(event)) return;
      if (!this.mouseStart || this.editor.getCursorCount() === 1) {
        this.preserve = true;
        this.mouseStart = this.editor.getLastCursor().getScreenPosition();
      }
      this.selectBox(event);
      this.dragging = true;
      this.dragButtonMask = buttonMasks[event.button];
      this.lastMoveEvent = event;
      this.dragNeedsSelection = false;
      event.stopPropagation();
      return;
    }

    if (!this.shouldStartSelection(event) || !this.findEditor(event)) return;
    if (this.dragging) return;

    this.preserve = this.multiCursorOnClick && primaryModifier(event);
    this.dragging = true;
    this.dragButtonMask = buttonMasks[event.button];
    this.dragNeedsSelection = false;
    this.lastMoveEvent = null;
    this.mouseEnd = null;
    this.mouseStart = this.screenPositionForMouseEvent(event);
    if (!this.mouseStart) return this.resetGesture();
    // Own the left and middle press as well as the drag. The native handler
    // would mutate the old selection and arm its own drag loop.
    if (event.button !== 2) {
      event.preventDefault();
      event.stopPropagation();
      this.editor.getElement().focus();
    }
    this.beginSession();
    if (event.button !== 2) this.session.update(this.mouseStart);
  },

  mouseUp(event) {
    if (this.dragging && (event.buttons & this.dragButtonMask) !== 0) return;
    const passThrough =
      isMacContextClick(event) || event.target?.closest?.("status-bar, status-bar-tile");

    if (this.pickerFlag) {
      if (!passThrough && event.button !== 1) this.finishPickerClick(event);
      return;
    }

    if (this.editor) {
      // The final pointer can arrive without a matching mousemove. A plain
      // right click still has no drag endpoint and keeps its context menu.
      const last = this.lastMoveEvent;
      if (
        !passThrough &&
        last &&
        (last.clientX !== event.clientX || last.clientY !== event.clientY)
      ) {
        this.lastMoveEvent = event;
        this.dragNeedsSelection = true;
      }
      this.finishGesture();
      if (passThrough) return;
      event.preventDefault();
      event.stopPropagation();
    }
  },

  finishPickerClick(event) {
    if (!this.findEditor(event)) {
      this.togglePicker();
      return;
    }

    if (event.which === 1) {
      if (this.pickerFlag === 1) {
        this.preserve = this.multiCursorOnClick && primaryModifier(event);
        this.mouseEnd = this.screenPositionForMouseEvent(event);
        if (this.mouseEnd) this.selectBox();
        if (this.pickerFlag) this.togglePicker();
      } else {
        this.mouseStart = this.screenPositionForMouseEvent(event);
        if (this.mouseStart) {
          this.pickerFlag = 1;
          // The first corner already belongs to this editor layout. A change
          // between clicks must invalidate it just like a drag in progress.
          this.beginSession();
        } else this.togglePicker();
      }
    } else if (event.which === 3) {
      this.context = true;
      this.togglePicker();
    }

    event.preventDefault();
    event.stopPropagation();
  },

  cancelDrag() {
    this.context = false;
    this.dragging = false;
    this.dragNeedsSelection = false;
    this.finishGesture();
  },

  mouseMove(event) {
    if (!this.editor || !this.dragging || this.pickerFlag) return;
    if (!(event.buttons & this.dragButtonMask)) return this.cancelDrag();
    this.lastMoveEvent = event;
    this.dragNeedsSelection = true;
    this.scheduleDragFrame();
    this.addSelectionClass();
    this.context = true;
    event.preventDefault();
    event.stopPropagation();
  },

  scheduleDragFrame() {
    if (!this.editor || !this.dragging || this.pickerFlag) return;
    this.dragFrame.schedule(this.editorElement.ownerDocument.defaultView, this.runDragFrame);
  },

  processDragFrame({ timestamp, final = false } = {}) {
    if (!this.editor || !this.dragging || this.pickerFlag || !this.lastMoveEvent) return false;

    // Match the editor's native drag pipeline: move the viewport first,
    // resolve the pointer against that new viewport second, and render the two
    // changes together. Mousemove and scroll only mark work pending, so however
    // many events arrive between frames, only the newest pointer is resolved
    // and the box is written at most once.
    const { editor, editorElement: element, session } = this;
    if (element.getModel() !== editor) {
      session?.cancel();
      return false;
    }
    const current = () =>
      this.editor === editor && this.session === session && this.dragging && !this.pickerFlag;
    // A single wheel pulse can end before this frame. Keep the pointer
    // current, but do not immediately reverse that pulse at a nearby edge.
    const paused = !final && element.ownerDocument.defaultView.performance.now() < this.wheelUntil;
    if (paused && !this.dragNeedsSelection) return true;
    const elapsed =
      timestamp > this.previousDragFrame ? timestamp - this.previousDragFrame : undefined;
    let shouldSelect = this.dragNeedsSelection;
    this.dragNeedsSelection = false;
    let resolved = false;
    const scrolled = element.updateDragScroll(
      this.lastMoveEvent,
      (moved) => {
        if (!current()) return;
        resolved = true;
        shouldSelect ||= moved || this.dragNeedsSelection;
        this.dragNeedsSelection = false;
        if (shouldSelect) this.selectBox(this.lastMoveEvent);
      },
      { autoscroll: !final && !paused, elapsed },
    );
    if (!current()) return false;
    if (!resolved) {
      session?.cancel();
      return false;
    }
    this.previousDragFrame = scrolled ? timestamp : undefined;
    return !final && (paused || scrolled);
  },

  contextMenu(event) {
    if (event.target?.closest?.("status-bar, status-bar-tile")) {
      this.context = false;
      return;
    }
    if (!this.context) return;
    this.context = false;
    event.preventDefault();
    event.stopPropagation();
  },

  beginSession() {
    this.session = this.editor.beginColumnSelection(this.mouseStart, {
      preserve: this.preserve,
      onWillCommit: () => {
        // Mouseup and typing can both precede the last native scroll event,
        // even after a frame has consumed the latest pointer.
        if (this.dragging && this.lastMoveEvent && this.editorElement?.isConnected)
          this.processDragFrame({ final: true });
      },
      onDidEnd: () => {
        this.session = null;
        this.resetGesture();
      },
    });
  },

  selectBox(event) {
    const { editor, session } = this;
    if (!editor || !this.mouseStart) return;
    if (event) {
      const end = this.screenPositionForMouseEvent(event);
      if (this.editor !== editor || this.session !== session) return;
      this.mouseEnd = end;
    }
    if (!this.mouseEnd) return;
    if (!this.session) this.beginSession();
    this.session.update(this.mouseEnd, { preserve: this.preserve });
    if (!this.dragging && this.editor === editor)
      editor.scrollToScreenPosition(this.mouseEnd, { mode: "nearest" });
  },

  addSelectionClass() {
    if (!this.editor || this.selecting) return;
    this.selecting = true;
    this.editorElement.classList.add("column-selection");
  },

  removeSelectionClass() {
    if (!this.editor || !this.selecting) return;
    this.selecting = false;
    this.editorElement.classList.remove("column-selection");
  },

  finishGesture() {
    if (this.session) this.session.commit();
    else this.resetGesture();
  },

  resetGesture() {
    if (this.session) return this.session.cancel();
    this.removeSelectionClass();
    this.dragFrame.cancel();
    this.editorDisposable?.dispose();
    this.editorDisposable = null;
    this.dragNeedsSelection = false;
    this.editor = null;
    this.editorElement = null;
    this.mouseStart = null;
    this.mouseEnd = null;
    this.lastMoveEvent = null;
    this.preserve = false;
    this.dragging = false;
    this.dragButtonMask = 0;
    if (this.pickerFlag === 1) {
      this.pickerFlag = false;
      this.updatePicker();
    }
  },

  consumeStatusBar(service) {
    return service.observeWindows(
      (scopedStatusBar, context) => this.consumeWindowStatusBar(scopedStatusBar, context),
      { windows: "all", deferUntilVisible: true },
    );
  },

  consumeWindowStatusBar(statusBar, context) {
    const owner = this.disposables,
      connections = this.statusBarConnections;
    if (!connections || !owner || owner.disposed) return new Disposable();
    let connection = connections.get(statusBar);
    if (!connection) {
      connection = {
        statusBar,
        context,
        leases: 0,
        widget: null,
        tile: null,
        tooltip: null,
        creating: false,
      };
      connections.set(statusBar, connection);
    }
    connection.leases++;
    const lease = new Disposable(() => {
      owner.remove(lease);
      if (connections.get(statusBar) !== connection) return;
      connection.leases--;
      if (connection.leases === 0) {
        connections.delete(statusBar);
        this.destroyStatusBarConnection(connection);
      }
      if (this.statusBarConnections === connections) this.syncStatusBarFields();
    });
    owner.add(lease);
    try {
      this.activateStatusBar();
      return lease;
    } catch (error) {
      lease.dispose();
      throw error;
    }
  },
  activateStatusBar() {
    const owner = this.disposables,
      connections = this.statusBarConnections;
    if (!connections) return;
    if (!this.showStatusBar) {
      this.syncStatusBarFields();
      return;
    }
    for (const connection of connections.values()) {
      if (connection.widget || connection.creating) continue;
      connection.creating = true;
      let resources;
      try {
        resources = this.createStatusBarResources(connection.statusBar, connection.context.window);
        if (
          this.disposables !== owner ||
          owner.disposed ||
          this.statusBarConnections !== connections ||
          connections.get(connection.statusBar) !== connection ||
          !this.showStatusBar
        )
          continue;
        Object.assign(connection, resources);
        // The host can toggle a mode while adding the widget. Render once,
        // after the connection owns it, with the latest state of both modes.
        connection.widget.updateSticky();
        connection.widget.updatePicker();
        resources = null;
      } finally {
        connection.creating = false;
        if (resources) this.destroyStatusBarConnection(resources);
      }
    }
    if (this.statusBarConnections === connections) this.syncStatusBarFields();
  },
  createStatusBarResources(statusBar, window = lumine.workspace.getMainWindow()) {
    const widget = this.createSwitch(window);
    let tile, tooltip;
    try {
      tile = statusBar.addRightTile({ item: widget, priority: 220 });
      tooltip = lumine.tooltips.add(widget, {
        title: () =>
          `Sticky ${this.stickyFlag ? "on" : "off"}, picker ${this.pickerFlag ? "on" : "off"}. Click to toggle sticky mode.`,
        html: false,
        keyBindingCommand: "column-selection:sticky",
        keyBindingTarget: window.getElement(),
      });
      return { widget, tile, tooltip };
    } catch (error) {
      this.destroyStatusBarConnection({ widget, tile, tooltip });
      throw error;
    }
  },
  deactivateStatusBar() {
    for (const connection of this.statusBarConnections?.values() ?? [])
      this.destroyStatusBarConnection(connection);
    this.syncStatusBarFields();
  },
  destroyStatusBarConnection(connection) {
    const { widget, tile, tooltip } = connection;
    connection.widget = connection.tile = connection.tooltip = null;
    try {
      tooltip?.dispose();
    } finally {
      try {
        tile?.destroy();
      } finally {
        if (widget) {
          widget.onclick = null;
          widget.onmousedown = null;
          widget.onauxclick = null;
          widget.remove();
        }
      }
    }
  },
  syncStatusBarFields() {
    const latest = Array.from(this.statusBarConnections?.values() ?? []).at(-1);
    this.statusBar = latest?.statusBar ?? null;
    this.switch = latest?.widget ?? null;
    this.statusBarTile = latest?.tile ?? null;
    this.tooltipDisposable = latest?.tooltip ?? null;
  },

  createSwitch(window = lumine.workspace.getMainWindow()) {
    const document = window.getDocument();
    const element = document.createElement("button");
    element.type = "button";
    element.className = "column-selection-icon";
    element.setAttribute("data-context-menu-boundary", "");
    element.setAttribute("aria-label", "Column Selection Sticky Mode");
    const icon = document.createElement("span");
    icon.className = "icon is-icon-only icon-three-bars";
    icon.setAttribute("aria-hidden", "true");
    element.appendChild(icon);
    // Keep the editor focused and prevent the browser's middle-button autoscroll.
    element.onmousedown = (event) => event.preventDefault();
    element.onclick = (event) => {
      if (event.button !== 0 || (process.platform === "darwin" && event.ctrlKey)) return;
      lumine.commands.dispatch(window.getElement(), "column-selection:sticky");
    };
    element.onauxclick = (event) => {
      if (event.button !== 1) return;
      event.preventDefault();
      lumine.commands.dispatch(window.getElement(), "column-selection:picker");
    };
    element.updateSticky = () => {
      icon.classList.toggle("sticky", this.stickyFlag);
      element.setAttribute("aria-pressed", String(Boolean(this.stickyFlag)));
    };
    element.updatePicker = () => icon.classList.toggle("picker", Boolean(this.pickerFlag));
    return element;
  },
};
