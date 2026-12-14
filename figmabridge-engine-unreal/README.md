# FigmaBridge for Unreal Engine

An Unreal Engine plugin that connects to the FigmaBridge daemon and builds
the design it receives as a live UMG widget tree.

> **Status: first version.** It compiles against Unreal Engine 5.5.4 and its
> connection, JSON Patch and widget-tree building have been checked headlessly
> (see [Check it without opening the editor](#check-it-without-opening-the-editor)).
> How the result **looks** in the editor has not been reviewed yet, and nothing
> here runs in CI. Other engine versions are untested.

## What is in this folder

| Path | What it is |
|---|---|
| `FigmaBridgeSample.uproject` | An empty project that loads the plugin, for trying it out |
| `Plugins/FigmaBridge/` | The plugin. Copy this folder into your own project's `Plugins/` to use it there |

The plugin has two modules:

- **FigmaBridge** (runtime): the daemon connection (`UFigmaBridgeSubsystem`),
  RFC 6902 JSON Patch (`FFigmaBridgeJsonPatch`), and the UMG builder
  (`UFigmaBridgeView`, plus the `UFigmaBridgeWidget` palette widget).
- **FigmaBridgeEditor** (editor only): the **FigmaBridge** tab and the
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

The line under the status shows what each update cost, for example
`last update built 3 widgets, kept 12`.

### Import the design into the project

Press **Import to project** in the FigmaBridge tab. It saves the design
under `/Game/FigmaBridge/<Design name>/`:

| Asset | What it is |
|---|---|
| `WBP_<Design>` | A Widget Blueprint laid out like the design, with widgets named after your layers. It opens when the import finishes, previewed at 1920 × 1080 |
| `Textures/T_*` | Every image, icon and emoji picture, set up for UI: UI texture group, no mipmaps, `UserInterface2D` compression, transparency kept |
| `Fonts/FF_*`, `Fonts/Font_*` | A Font Face (with the font file embedded) and a Font for every font face the design uses |

Importing the same design again updates those assets in place.

**Screen size.** The design sits inside a Scale Box named `FitToScreen`
that scales it to the screen, keeping its proportions and centring it. A
frame drawn at 1920 × 1080 in Figma fills a 1080p screen exactly and
scales with it at other resolutions; a frame of another shape (a
1440 × 1024 web page, say) is scaled until it touches two edges. To fill
the width instead, change the Scale Box's Stretch to *Scale to Fit X*.

**Buttons.** Layers the Figma plugin recognised as buttons become UMG
Buttons, named after the layer with `_Button` at the end, so you can bind
**On Clicked** to them in the Widget Blueprint. Their look in Figma is the
normal state; hovered and pressed states are derived from it (lighter or
darker, or a faint wash for outlined buttons).

**Fonts.** Figma uses its own copies of Google fonts, so a font that looks
fine in Figma is often not installed in Windows. The importer looks for
font files in a `Fonts` folder next to the `.uproject` first, then in the
fonts installed in Windows. To get Inter, for example, download it and put
`Inter-Regular.ttf`, `Inter-SemiBold.ttf` and so on in
`figmabridge-engine-unreal/Fonts/`. A font it cannot find is reported in the
import notification, and the engine's default font is used instead.

### Icons and emoji

Unreal's text and brushes cannot draw vector shapes or colour emoji, so the
Figma plugin sends a transparent picture of each icon (vector shape) and of
each text layer that contains an emoji, rendered by Figma at twice its size.
The receiver draws those pictures in place of the shape or text, and the
importer saves them as UI textures.

### In your own UI

Add the **FigmaBridge Design** widget (palette category *FigmaBridge*) to a
Widget Blueprint, and call **Connect To Local Daemon** on the FigmaBridge
engine subsystem, for example from the level Blueprint's BeginPlay.

## Check it without opening the editor

Build the plugin, then run the probe. With the daemon running:

```powershell
& "C:\Program Files\Epic Games\UE_5.5\Engine\Build\BatchFiles\Build.bat" UnrealEditor Win64 Development -Project="$PWD\figmabridge-engine-unreal\FigmaBridgeSample.uproject" -WaitMutex
```

```powershell
& "C:\Program Files\Epic Games\UE_5.5\Engine\Binaries\Win64\UnrealEditor-Cmd.exe" "$PWD\figmabridge-engine-unreal\FigmaBridgeSample.uproject" -run=FigmaBridgeProbe -Fixtures="$PWD\fixtures\patch" -unattended -nullrhi -stdout
```

The probe prints lines starting with `PROBE:` and exits with 0 only if all of
this passed:

- every shared fixture in `fixtures/patch` gives the expected document,
- it connected to the daemon and completed the handshake,
- if the daemon holds a design, the widget tree was built from it, and a
  second refresh of the unchanged design rebuilt nothing,
- with `-Import`, the design was imported into the project and the Widget
  Blueprint compiles.

Options: `-Host=`, `-Port=`, `-Seconds=` (how long to wait, default 10),
`-NoConnect` (fixtures only), `-Import`, and `-Document=<file.json>` to
use a document saved to disk instead of the daemon's.

The probe needs the editor to be closed: Unreal will not compile the plugin
while Live Coding is running in an open editor.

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
| Vector shape (icon) | A Border showing the picture Figma rendered of it |
| Text | Text Block in the design's font: size, weight, italic, colour, alignment, case, letter spacing, wrapping |
| Text with emoji | A Border showing the picture Figma rendered of it |
| Button (recognised by the plugin) | A Button with normal, hovered and pressed styles |
| Clip content | Clip to bounds; a child sitting in a rounded corner is given that rounding |
| Opacity | Render opacity |

Updates are incremental. Applying a patch produces a document that shares
every untouched node with the previous one, so the widget of a node whose
subtree did not change is kept and only re-attached to its parent.

## Not done yet

- **Icons and emoji are pictures**, so their colour cannot be changed in
  Unreal, and text with an emoji cannot be edited there.
- **Gradients** are drawn as a flat colour, using the first stop.
- **Rounded clipping** is approximated: Slate clips to rectangles, so only
  children that sit in a rounded corner get rounded; a child crossing a
  rounded edge elsewhere is cut square.
- **Fonts**: a font that is neither in the project's `Fonts` folder nor
  installed falls back to the engine's default font, so text can wrap
  differently. Line height and vertical text alignment are ignored. Font
  lookup only works on Windows.
- **Shadows and blurs**, blend modes, and strokes aligned outside or centred
  (all strokes are drawn inside) are ignored.
- **Image scale modes** are ignored: images stretch to the node.
- **SVG and WebP** images are skipped; only PNG and JPEG are loaded.
- When an image arrives, every widget is rebuilt once.
- The daemon address is fixed to `127.0.0.1:4300` in the tab; use
  `Connect(Host, Port)` on the subsystem for anything else.
