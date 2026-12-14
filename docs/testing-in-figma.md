# Testing FigmaBridge with a real Figma file

This walks through running the plugin inside Figma and watching your design
appear in the browser preview. Allow about ten minutes.

> **Status.** The plugin is tested against a simulated Figma document and its
> panel has been driven in a real browser against the real daemon, but at the
> time of writing it has **not been run inside Figma itself**. If a step below
> does not behave as described, the [troubleshooting](#troubleshooting)
> section says what to capture so it can be fixed.

## What you need

- **The Figma desktop app.** Figma only loads development plugins in the
  desktop app, not in the browser.
- **Node.js 18 or newer.**
- Any Figma file you can edit. A frame that uses auto-layout shows the
  pipeline off best.

## 1. Build and start the daemon

In the repository root:

```bash
npm install
```

```bash
npm run build
```

```bash
npm run start:daemon
```

Leave that terminal open. It should print `listening on : ws://127.0.0.1:4300`.

## 2. Open the preview

Open <http://127.0.0.1:4300/> in a browser. It shows **Waiting for a design**
and a green **Connected** dot. Keep it next to Figma so you can see both.

## 3. Load the plugin into Figma

1. Open the Figma desktop app and open a design file.
2. In the menu: **Plugins → Development → Import plugin from manifest…**
3. Choose `figmabridge-plugin/manifest.json` from this repository.

You only do this once; Figma remembers the plugin.

## 4. Run it

In the menu: **Plugins → Development → FigmaBridge**.

The panel should show a green dot and **Connected to daemon**, then a log
line such as `Sent "Page 1" (42 nodes) – initial`.

<img src="images/plugin-panel.png" alt="The plugin panel after connecting and syncing" width="340">

The browser preview now shows your design.

## 5. Things to try

Work through these and compare the preview with Figma each time. Blue
outlines in the preview flash on whatever changed, and the **Activity** panel
lists each update.

| Try this in Figma | What should happen in the preview |
|---|---|
| Select one frame | Only that frame is shown, at the origin |
| Click empty canvas (select nothing) | The whole page is shown, frames in their canvas positions |
| Edit a text layer | The text updates; activity shows a small `PATCH` |
| Change a fill colour or gradient | The colour updates |
| Change auto-layout spacing, padding or direction | The layout reflows |
| Add, delete or reorder layers | Elements appear, vanish or move without the rest rebuilding |
| Give a rectangle an image fill (PNG or JPEG) | The image appears; activity shows an `ASSET` |
| Add a drop shadow or change a corner radius | The effect updates |
| Stop the daemon (Ctrl+C), then start it again | The panel shows *Disconnected*, then reconnects and resends by itself |

Press **Sync now** in the panel at any time to force a fresh sync.

## Logic: what a layer does when clicked

Select one layer and press **Edit logic** in the panel. The plugin window
grows into a Blueprint-style editor for that layer:

- **Events** (red): On Clicked, On Pressed, On Released, On Hovered, On
  Unhovered.
- **Actions** (blue): Go to Screen, Open Overlay, Go Back, Close Overlay,
  Set Layer Visibility (show, hide or toggle a layer of the same screen),
  Call Blueprint Event, Open Level, Open URL, Quit Game.
- **Flow** (grey): Delay, Sequence. **Debug** (purple): Print String.

How to use it:

| To | Do |
|---|---|
| Add a node | Right-click the canvas, or press **+ Add node**, and type to search |
| Wire two nodes | Drag from an output pin to an input pin (or the other way) |
| Add the next node | Drag a wire from an output and drop it on empty canvas |
| Break wires | Alt-click a pin |
| Move a node | Drag its title |
| Delete a node | Select it and press Delete |
| Pan and zoom | Drag the canvas; scroll |

Changes are saved on the layer as you go; **Done** closes the editor. Back
in the panel, the **Logic** section lists what each event does. A layer
with logic is treated as a button.

Figma **prototype links** on click (Prototype tab) are carried too: they
run after the layer's On Clicked chain. In Unreal, the graph becomes real
Blueprint nodes; see
[`figmabridge-engine-unreal/README.md`](../figmabridge-engine-unreal/README.md#logic-figma-graphs-become-blueprint-nodes).
For navigation between screens to work there, sync the whole page (select
nothing), so every screen is included.

## Anchoring a panel

By default the plugin syncs whatever is selected: one selected frame, or the
whole page when nothing (or more than one thing) is selected. To keep one
panel in sync while you click around, **anchor** it. While a panel is
anchored:

- only that panel is sent, whatever you select;
- only edits inside it trigger a sync; edits elsewhere on the page are
  ignored.

Three ways to anchor, all under **Plugins → Development → FigmaBridge**, and
in quick actions (Ctrl+K or ⌘K, then type "FigmaBridge"):

| Command | What it does |
|---|---|
| **Anchor panel by name…** | Type part of a frame's name and pick it from the list |
| **Anchor selected panel** | Anchors the one frame you have selected |
| **Clear anchor** | Goes back to following the selection |

The panel also has an **Anchor selection** button, which becomes **Clear
anchor** while something is anchored, and shows the anchored panel's name.

Frames, components, instances, sections and groups can be anchored. The
anchor is remembered per page, in the file, so it is still there the next
time you run the plugin. If the anchored panel is deleted, the plugin says
so and goes back to following the selection.

## What is and is not carried across

The preview is a faithful view of what the IR contains, so differences from
Figma usually mean the IR does not carry that property yet.

**Carried:** frames, groups, components and instances; auto-layout
(direction, alignment, spacing, padding, wrap, hug/fill/fixed sizing);
absolute positions inside frames without auto-layout; solid, linear and
radial fills; image fills; strokes; corner radii; drop and inner shadows;
layer and background blur; opacity and blend modes; text (font, weight,
size, line height, letter spacing, alignment, case, decoration); vector
shapes as filled paths.

**Buttons** are recognised and marked, so engines can make them clickable:
a frame, component or instance holding one short label (and at most a
couple of icons) that is filled or outlined and button-sized, or any such
layer named like a button ("Cart button", "Filter chip", "btn-primary").
Cards, lists and navigation bars are not. The preview gives buttons a
pointer cursor and hover and press feedback. **Clip content** is carried
too.

Vector shapes and text layers that contain an emoji also travel as a
transparent picture rendered by Figma, for engines that cannot draw them
(Unreal uses it). A picture is only rendered again when the layer's look
changes, not when it moves.

**Not carried yet:**

- rotation and flips
- masks
- layers set to *absolute position* inside an auto-layout frame (they are
  laid out in the flow instead)
- several text styles inside one text layer (the first character's style is
  used for the whole layer)
- angular and diamond gradients (shown as radial), per-side stroke weights
  (the heaviest is used), gradient fills on vector shapes (first stop colour)
- GIF image fills, video fills
- fonts: the preview uses the named font if your machine has it, otherwise
  a fallback, so text may wrap differently

## Troubleshooting

**The panel says "Disconnected: is the daemon running?"**
Check the daemon terminal is still running and shows port 4300. The plugin
always connects to `ws://localhost:4300`, so the daemon must use the default
port.

**Figma shows a generic `</>` icon instead of the FigmaBridge logo.**
That is expected. Figma has no manifest setting for a plugin's icon: a
development plugin always gets the generic one. The logo is set when the
plugin is published, on the publish page; use
`figmabridge-plugin/assets/icon-128.png`. The panel itself shows the logo.

**The panel never opens, or closes immediately.**
Open the plugin console with **Plugins → Development → Open Console** and
look for an error. `dist/main.js` and `dist/ui.html` must exist in
`figmabridge-plugin/`; run `npm run build` again if they do not.

**Figma rejects the manifest.**
Note the exact message. The manifest declares
`"documentAccess": "dynamic-page"` and lists `http://localhost:4300` and
`ws://localhost:4300` under `networkAccess.devAllowedDomains`.

**The console shows a content-security-policy error for localhost.**
Figma blocked the WebSocket. Confirm the plugin was imported from this
repository's `manifest.json` (re-import it after pulling changes).

**The panel logs "Daemon rejected …".**
The message after it is the daemon's reason; copy it.

**The preview shows the design but something looks wrong.**
First check the list above. Otherwise note which layer and which property.

### Reporting a problem

Include:

1. the lines from the plugin panel's log,
2. any red errors from **Plugins → Development → Open Console**,
3. the last lines printed in the daemon terminal,
4. what you did just before, and a screenshot of Figma next to the preview.

## Next: Unity

With the daemon and plugin running, the Unity receiver can connect to the
same daemon. See [`figmabridge-engine-unity/README.md`](../figmabridge-engine-unity/README.md).
