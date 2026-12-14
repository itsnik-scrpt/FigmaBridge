# FigmaBridge for Unreal Engine

An Unreal Engine plugin that connects to the FigmaBridge daemon, shows the
design live as UMG widgets, and imports it into your project as Widget
Blueprints, with real Blueprint logic generated from the logic you draw in
Figma.

> **Status.** It compiles against Unreal Engine 5.5.4, and connecting,
> JSON Patch, the live widget tree and the whole import (screens,
> components, logic graphs, textures, re-import) are checked headlessly
> (see [Check it without opening the editor](#check-it-without-opening-the-editor)).
> Whether the generated logic **runs** correctly in Play In Editor, and how
> everything **looks** in the editor, has not been checked yet. Nothing here
> runs in CI. Other engine versions are untested.

## What is in this folder

| Path | What it is |
|---|---|
| `FigmaBridgeSample.uproject` | An empty project that loads the plugin, for trying it out |
| `Plugins/FigmaBridge/` | The plugin. Copy this folder into your own project's `Plugins/` to use it there |

The plugin has two modules:

- **FigmaBridge** (runtime): the daemon connection (`UFigmaBridgeSubsystem`),
  RFC 6902 JSON Patch, the UMG builder, generated gradients and shadows,
  and `UFigmaBridgeUserWidget`, the parent class of imported widgets.
- **FigmaBridgeEditor** (editor only): the **FigmaBridge** tab, the
  importer, the Blueprint logic generator, the settings and the
  `FigmaBridgeProbe` commandlet.

## Try it

You need Unreal Engine 5.5 and a C++ toolchain (Visual Studio 2022 or its
Build Tools), because the plugin is compiled on your machine.

1. Start the daemon from the repository root and leave it running:

   ```bash
   npm run start:daemon
   ```

   To have a design without opening Figma, run `npm run demo` instead.

2. Open `FigmaBridgeSample.uproject`. Unreal offers to build the missing
   modules; accept.
3. In the editor menu choose **Tools → FigmaBridge**. The tab connects to
   `ws://127.0.0.1:4300` by itself and shows the design, scaled to fit.
4. Run the FigmaBridge plugin in Figma (see
   [`docs/testing-in-figma.md`](../docs/testing-in-figma.md)) and edit the
   design. The tab updates as you go.
5. Press **Import to project** to make it a Widget Blueprint.

## Import to project

**Import to project** in the FigmaBridge tab saves the design under
`/Game/FigmaBridge/<Design name>/`:

| Asset | What it is |
|---|---|
| `WBP_<Design>` | The design as a Widget Blueprint, previewed at 1920 × 1080. It opens when the import finishes |
| `Components/WBP_<Component>_<id>` | One Widget Blueprint per Figma component, used by every instance of it |
| `Textures/T_*` | Every image, icon and emoji picture, plus generated gradients (`T_G_*`) and shadows (`T_S_*`), set up for UI: UI texture group, no mipmaps, `UserInterface2D` compression, transparency kept |
| `Fonts/FF_*`, `Fonts/Font_*` | A Font Face (with the font file embedded) and a Font for every font face the design uses |

Importing again updates everything in place, and is safe to do after you
have added your own logic:

- **Widget names stay the same.** Each widget remembers which Figma layer
  it came from, so renaming a layer in Figma does not rename the widget or
  break what you bound to it.
- **Your graphs are left alone.** Only the *FigmaBridge Logic* graph page
  is rebuilt. Custom Events FigmaBridge added to the Event Graph, and your
  logic after them, stay.
- What you change by hand in the **Designer** (widget layout, styles) is
  replaced, since the design comes from Figma.

### Logic: Figma graphs become Blueprint nodes

The **logic editor** in the Figma plugin (see the testing guide) draws, per
layer, what happens on click, press, release, hover and unhover. On import
every graph becomes real Blueprint nodes, in a graph page called
**FigmaBridge Logic**:

| In Figma | In the Blueprint |
|---|---|
| On Clicked, On Pressed, On Released, On Hovered, On Unhovered | The button's bound event: **On Clicked (Play_Button)** and so on |
| Call Blueprint Event "StartGame" | A call to the **StartGame** Custom Event, which is added to the Event Graph for your logic |
| Go to Screen, Open Overlay, Go Back, Close Overlay | **Go To Screen**, **Open Overlay**, **Go Back**, **Close Overlay** |
| Set Layer Visibility | **Set Layer Visibility** (Show, Hide, Toggle) |
| Open Level, Open URL, Quit Game | **Open Level By Name**, **Open Web Page**, **Quit The Game** |
| Delay, Sequence, Print String | The engine's own **Delay**, **Sequence** and **Print String** |

Nodes are laid out as in Figma, and each layer's nodes sit in a comment box
titled with the layer's name. Figma **prototype links** (Prototype tab, On
click) come across the same way. If you already handle a button's event in
your own graph, FigmaBridge leaves it to you and says so in the notification.

The functions above belong to `UFigmaBridgeUserWidget`, the parent class of
every imported widget, so you can call them from your own Blueprints too.

### Screens

When the buttons of a design navigate between top-level frames (sync the
whole page, not one frame), those frames become **screens**: children of a
Widget Switcher named `Screens`, one per frame, each fitted to the screen.
The first frame shows first; **Go To Screen** switches, **Go Back** returns.

### Components

Each Figma component becomes its own Widget Blueprint, made from its first
instance. Every instance in the screen uses it, showing its own label
through **Text Overrides** (editable per instance in the Details panel).
An instance whose layers differ from the component's (an extra or missing
layer) is built in place instead.

A component whose root is a button passes its clicks on: bind **On
Clicked** (or Pressed, Released, Hovered, Unhovered) on the instance.

When a component has **Hover**, **Pressed** or **Disabled** variants
(`State=Hover`, ...), the button uses their look for those states;
otherwise the states are derived from the normal look.

### Variables

Only what you would script is a Blueprint variable: buttons, component
instances, the `Screens` switcher, and text layers whose Figma name starts
with `$`. A layer named `$Score` gives a Text Block named `Score`, ready for
**Set Text**. Button instances are named after their label
(`Play_Button`, `Settings_Button`).

### Screen size

A single screen sits inside a Scale Box named `FitToScreen` that scales it
to the screen, keeping its proportions and centring it. A frame drawn at
1920 × 1080 in Figma fills a 1080p screen exactly and scales at other
resolutions; other shapes are scaled until they touch two edges. To fill
the width instead, set the Scale Box's Stretch to *Scale to Fit X*.

### Fonts

Figma ships its own copies of Google Fonts, so a font that looks fine in
Figma is often not installed in Windows. The importer looks for font files:

1. in a `Fonts` folder next to the `.uproject` (`Inter-SemiBold.ttf`, ...);
2. in the fonts installed in Windows;
3. on Google Fonts, if you switch on **Project Settings → Plugins →
   FigmaBridge → Download missing Google Fonts**. It is off by default; when
   on, it downloads the exact faces the design uses into the `Fonts` folder.
   Only font family names are sent to Google.

A font that is still missing is reported in the import notification, and
the engine's default font is used instead.

### Icons, emoji, gradients and shadows

- Unreal cannot draw vector shapes or colour emoji, so the Figma plugin
  sends a transparent picture of each icon and of each text containing an
  emoji, rendered by Figma at twice its size.
- **Gradients** (linear and radial) and **drop shadows** are generated as
  small textures, matching Figma's gradient placement and blur. Gradients
  keep the node's rounded corners; shadows are drawn behind the node,
  offset and spread as in Figma.

### In your own UI

For a live view without importing, add the **FigmaBridge Design** widget
(palette category *FigmaBridge*) to a Widget Blueprint and call **Connect To
Local Daemon** on the FigmaBridge engine subsystem.

## Check it without opening the editor

Close the editor (Unreal will not compile the plugin while Live Coding is
running), build, then run the probe. With the daemon running:

```powershell
& "C:\Program Files\Epic Games\UE_5.5\Engine\Build\BatchFiles\Build.bat" UnrealEditor Win64 Development -Project="$PWD\figmabridge-engine-unreal\FigmaBridgeSample.uproject" -WaitMutex
```

```powershell
& "C:\Program Files\Epic Games\UE_5.5\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "$PWD\figmabridge-engine-unreal\FigmaBridgeSample.uproject" -run=FigmaBridgeProbe -Fixtures="$PWD\fixtures\patch" -Import -unattended -nullrhi -stdout
```

The probe prints lines starting with `PROBE:` and exits with 0 only if all of
this passed:

- every shared fixture in `fixtures/patch` gives the expected document;
- it connected to the daemon and completed the handshake;
- if the daemon holds a design, the widget tree was built from it, and a
  second refresh of the unchanged design rebuilt nothing;
- with `-Import`: the design was imported, the Widget Blueprint compiles
  and fits the screen, and a second import keeps every widget name, does
  not duplicate Custom Events and generates the same graphs. The probe
  lists the generated graphs and the variables.

Options: `-Host=`, `-Port=`, `-Seconds=` (how long to wait, default 10),
`-NoConnect` (fixtures only), `-Import`, `-Document=<file.json>` to use a
document saved to disk instead of the daemon's, and `-DumpTextures=<folder>`
to write the generated gradient and shadow textures out as PNG files.

## How the design is mapped

| In the design | In UMG |
|---|---|
| Auto-layout frame | Horizontal Box or Vertical Box; Wrap Box when wrapping |
| Frame without auto-layout | Canvas Panel, children at their offsets |
| Fixed width or height | Size Box |
| Fill container | A `Fill` slot (primary axis) or a stretched slot (counter axis) |
| Start, center, end, space-between | Stretching Spacers around or between the children |
| Padding and item spacing | Border padding and slot padding |
| Fill, stroke, corner radius | A rounded-box brush on a Border |
| Image fill | The same brush with the image as its texture |
| Gradient fill | The same brush with a generated gradient texture |
| Drop shadow | A generated shadow image behind the node |
| Vector shape (icon) | A Border showing the picture Figma rendered of it |
| Text | Text Block in the design's font: size, weight, italic, colour, alignment, case, letter spacing, wrapping |
| Text with emoji | A Border showing the picture Figma rendered of it |
| Button (recognised, or with logic) | A Button with normal, hovered, pressed and disabled styles; a clickable text becomes a bare Button around it |
| Component instance (import) | An instance of the component's Widget Blueprint |
| Clip content | Clip to bounds; a child sitting in a rounded corner is given that rounding |
| Opacity | Render opacity |

The live view updates incrementally: applying a patch produces a document
that shares every untouched node with the previous one, so the widget of a
node whose subtree did not change is kept.

## Not done yet

- **Overlays** are shown as screens: Open Overlay replaces the screen
  instead of drawing on top of it.
- **Component overrides** other than text (a different fill, a swapped
  icon) are not carried; such instances keep the component's look.
- **Icons and emoji are pictures**, so their colour cannot be changed in
  Unreal, and text with an emoji cannot be edited there.
- **Rounded clipping** is approximated: Slate clips to rectangles, so only
  children that sit in a rounded corner get rounded.
- **Inner shadows, blurs**, blend modes, and strokes aligned outside or
  centred (all strokes are drawn inside) are ignored.
- **Fonts**: line height and vertical text alignment are ignored. Font
  lookup only works on Windows.
- **Image scale modes** are ignored: images stretch to the node.
- **SVG and WebP** images are skipped; only PNG and JPEG are loaded.
- The daemon address is fixed to `127.0.0.1:4300` in the tab; use
  `Connect(Host, Port)` on the subsystem for anything else.
