# column-selection

Create rectangular selections across lines by dragging.

## Features

- **Drag selection**: create multiple selections across lines with a mouse gesture.
- **Sticky mode**: keep column selection enabled for repeated selections.
- **Picker mode**: define a rectangular region with two clicks.
- **Edge scrolling**: continue selecting while scrolling near editor edges.
- **Selection preservation**: retain existing selections when adding a new column.

![Select a rectangular column across several lines.](.github/demo.png)

## Installation

To install `column-selection` search for it in the Install pane of the Lumine settings, or run the command `lumine --install lumine-code/column-selection`.

## Commands

Commands available in `lumine-workspace`:

- `column-selection:sticky`: toggle persistent column selection mode,
- `column-selection:picker`: toggle two-click picker mode.

## Usage

To drag with the middle mouse button, turn off **Middle Click Scrolling** in Settings → Editor → Scrolling and set **Mouse button** to **Middle** in the package settings.

While you drag, the editor previews the rectangle and keeps your current selections until you release the mouse. Overview maps show which rows will receive cursors, and the navigation panel highlights the sections containing them. Typing, clipboard actions, Backspace and Delete apply to the preview immediately. An external edit or a change to the editor’s line layout cancels the preview.

Sticky mode applies column selection to mouse gestures until the mode is disabled. Picker mode uses the first click as one corner of the selection and the second click as the opposite corner.

Left-click the status bar icon to toggle sticky mode, or middle-click it to toggle picker mode. Right-click opens a menu with both switches. The tooltip shows the current modes and the primary action.

## Customization

The status bar indicator can be adjusted in your `styles.css`:

```css
.status-bar .column-selection-icon {
  padding-inline: 0.5em;
  opacity: 0.85;
}
```

## Services

- `status-bar`: consumed to show the column-selection mode indicator in the status bar.

## Contributing

Got ideas to make this package better, found a bug, or want to help add new features? Just drop your thoughts on GitHub. Any feedback is welcome!
