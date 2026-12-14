# FigmaBridge — Unity Engine Receiver

Unity-side package for **FigmaBridge**, a Figma-to-game-engine UI pipeline.
It connects to a local FigmaBridge daemon over a WebSocket, receives IR
(Intermediate Representation) documents describing a Figma design, and
renders them live as a UI Toolkit (UIElements) visual tree — with
state-preserving hot reload while you keep editing in Figma.

Requires **Unity 2022.3+** with UI Toolkit / UIElements.

> **Status.** This package is checked in CI without Unity: its runtime
> sources are compiled against Unity's reference assemblies
> (`Tests~/CompileCheck`), and its IR parser and JSON Patch code are run
> against the shared conformance fixtures (`Tests~/Conformance`). It has
> **not yet been run inside the Unity editor** against the current daemon,
> so rendering (layout, text, images, vectors) is unverified. The
> [browser preview](../README.md#try-it-in-a-minute) is the verified receiver.

## Try it

1. Start the daemon and get a design flowing, either with `npm run demo`
   (a simulated plugin, no Figma needed) or with the real plugin as described
   in [Testing with a real Figma file](../docs/testing-in-figma.md). Confirm
   it shows in the browser preview at <http://127.0.0.1:4300/> first.
2. In Unity 2022.3 or newer, open **Window > Package Manager**, click **+**,
   choose **Add package from disk…** and select
   `figmabridge-engine-unity/FigmaBridge/package.json`.
3. Check the Console for compile errors before going further.
4. Open **Window > FigmaBridge > Receiver**, click **Create Receiver**, then
   **Connect**.
5. The current design should appear as a UI Toolkit tree, and update as the
   design changes.

A frame with **Clip content** hides its overflow (`overflow: hidden`). The
`role` a node carries (`BUTTON`) is read into `IRNode.role` but not acted on
yet: buttons are drawn like any other frame. Click actions, logic graphs and
hover/pressed states (`interactions`, `logic`, `stateStyles`) are kept on the
node as read, but Unity does nothing with them yet; the Unreal receiver does.

Run the daemon **without** `--webp`: Unity cannot decode WebP, and SVG image
assets are not supported either (use PNG or JPEG image fills).

If something fails, the most useful things to report are the Unity Console
output and whether the same design looks right in the browser preview.

## Install

### Option A — Package Manager (git URL)

1. Open **Window > Package Manager**.
2. Click the **+** button and choose **Add package from git URL...**
3. Point it at the `FigmaBridge` folder of this repository (the folder that
   contains `package.json`), e.g.:

   ```
   https://github.com/itsnik-scrpt/FigmaBridge.git?path=/figmabridge-engine-unity/FigmaBridge
   ```

### Option B — Copy folder

Copy the `FigmaBridge/` folder (the one containing `package.json`,
`FigmaBridge.asmdef`, `Runtime/`, and `Editor/`) into your project's
`Packages/` or `Assets/` directory.

## Setup

1. Run the FigmaBridge daemon (the companion Node/Electron process that
   talks to the Figma plugin) so it is listening on `127.0.0.1:4300` (default).
2. In Unity, open **Window > FigmaBridge > Receiver**.
3. Click **Create Receiver** to add a `FigmaBridgeReceiver` component to a
   `FigmaBridgeReceiver` GameObject in the current scene (or add the
   component manually to any GameObject).
4. Set **Host** / **Port** if your daemon is not running on the defaults,
   then click **Connect** (or leave `Auto Connect` enabled on the component
   to connect automatically on `Start`).
5. The tree preview in the window shows the last received IR document once
   a `FULL_SYNC` message arrives from the daemon.

## Rendering the UI

Attach a `UIDocument` to a GameObject in your scene and, in your own
bootstrap script, subscribe to the receiver's events to (re)build the
visual tree into that document's `rootVisualElement`:

```csharp
using FigmaBridge.IR;
using FigmaBridge.Net;
using FigmaBridge.UI;
using UnityEngine;
using UnityEngine.UIElements;

public class FigmaBridgeBootstrap : MonoBehaviour
{
    public UIDocument uiDocument;
    public FigmaBridgeReceiver receiver;

    private void OnEnable()
    {
        receiver.OnDocumentReceived += HandleDocument;
        receiver.OnPatchApplied += HandleDocument;
    }

    private void OnDisable()
    {
        receiver.OnDocumentReceived -= HandleDocument;
        receiver.OnPatchApplied -= HandleDocument;
    }

    private void HandleDocument(IRDocument doc)
    {
        HotReloadDiffer.Sync(doc.root, uiDocument.rootVisualElement, new BuildContext());
    }
}
```

`HotReloadDiffer.Sync` preserves focus, `TextField` values, `ScrollView`
offsets, and `Foldout` expansion state across every rebuild, so live edits
in Figma do not disrupt anything the player/user is doing at runtime.

## Package contents

- `Runtime/IR/` — IR POCOs, a hand-rolled JSON parser (`MiniJson` +
  `IRDocumentParser`), and an RFC 6902 JSON Patch applicator.
- `Runtime/Net/FigmaBridgeReceiver.cs` — WebSocket client
  (`System.Net.WebSockets.ClientWebSocket`), reconnect with exponential
  backoff + jitter, and message dispatch (`FULL_SYNC` / `PATCH` / `ASSET`).
- `Runtime/UI/IRToUIElementsParser.cs` — IR → `VisualElement` converter
  (layout, style, text, vector via `Painter2D`, images).
- `Runtime/UI/FontResolver.cs` — Figma font family → Unity `Font` resolution
  with caching and graceful fallback.
- `Runtime/UI/HotReloadDiffer.cs` — state-preserving in-place tree
  reconciliation for hot reload.
- `Runtime/Assets/AssetRegistry.cs` — hash-keyed texture cache backed by
  `Application.persistentDataPath`.
- `Editor/FigmaBridgeWindow.cs` — connection window at
  **Window > FigmaBridge > Receiver**.

## Troubleshooting

- **Nothing connects**: confirm the daemon is running and listening on the
  configured host/port, and that no firewall is blocking local WebSocket
  connections.
- **Fonts look wrong**: place a `Font` asset at `Resources/Fonts/<FontFamily>`
  in your project to have it preferred over OS/dynamic font fallbacks.
- **Images show as blank/transparent**: the asset has not been pushed by the
  daemon yet (an `ASSET` message is pending) — the placeholder texture is
  swapped automatically once it arrives.
