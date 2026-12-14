# Getting Started with FigmaBridge

This tutorial takes you from a fresh clone to watching a Figma frame
hot-reload inside Unity, in about 15 minutes.

## Prerequisites

| Requirement | Check |
|---|---|
| Node.js ≥ 18 and npm ≥ 9 | `node --version` |
| Figma account (desktop app or browser) | — |
| Unity 2022.3 LTS or newer | Unity Hub |
| Git | `git --version` |

## Step 1 — Clone and build

```bash
git clone https://github.com/itsnik-scrpt/FigmaBridge.git
cd FigmaBridge
npm install
npm run build
```

This builds `figmabridge-core` and `figmabridge-daemon` (TypeScript →
`dist/`). The plugin and Unity module are built separately below.

## Step 2 — Start the daemon

```bash
npm run start:daemon
```

Expected output (banner shows the listen address and cache directory):

```
▶ FigmaBridge daemon listening on ws://127.0.0.1:4300
▶ Asset cache: ~/.figmabridge/cache
```

Leave this terminal open. Useful flags: `--port 4301` (port conflict),
`--webp` (re-encode PNG/JPEG as WebP; off by default), `FIGMABRIDGE_LOG=json`
(structured logs).

## Step 3 — Build and install the Figma plugin

```bash
cd figmabridge-plugin
npm install
npm run build    # produces dist/main.js and dist/ui.html
```

In Figma:

1. Open **Plugins → Development → Import plugin from manifest…**
2. Select `FigmaBridge/figmabridge-plugin/manifest.json`
3. The plugin now appears under **Plugins → Development → FigmaBridge**

Run it. A 340×480 panel opens showing:

- A **connection status dot** — green when connected to the daemon, red
  when disconnected, amber while reconnecting
- **Sync now** button for a manual full sync
- An **auto-reconnect** toggle (on by default)
- A scrolling **log panel** of the last 50 events

If the dot is red, check that the daemon from Step 2 is still running.

## Step 4 — Create a test design

In a Figma file, build a small card to sync:

1. Frame `F`, 320×480, with **vertical auto-layout**
2. Padding 16, item spacing 12
3. Child 1: a text layer, e.g. "Hello, Engine"
4. Child 2: a child frame 100%-width × 48px with horizontal auto-layout,
   a solid fill, 8px corner radius, and a centered label — a button

Select the frame (or leave the page active — the plugin syncs the current
page root by default) and press **Sync now** in the plugin panel, or just
edit the frame: changes stream automatically after a 150 ms debounce.

## Step 5 — Set up Unity

1. Create or open a Unity 2022.3+ project (UI Toolkit runtime is included)
2. Copy `figmabridge-engine-unity/FigmaBridge/` into the project's
   `Packages/` folder
3. Wait for Unity to compile; check the Console is error-free
4. Open **Window → FigmaBridge → Receiver**
5. Press **Connect** (defaults: `127.0.0.1:4300`). The window shows
   connection status, last-sync time, and an indented tree preview of the
   received IR
6. The receiver creates a `FigmaBridgeReceiver` GameObject in the scene
   if none exists; the synced UI tree is built under its `UIDocument`

Your Figma card should now appear as live `VisualElement`s.

## Step 6 — Experience hot reload

1. In Figma, change the button's fill color → the Unity element updates
   in place within ~200 ms
2. Change padding or spacing → layout reflows
3. Add a text layer → a new `Label` appears
4. Delete it → the element is removed

## Step 7 — Verify state preservation

State-preserving reload is the receiver's key feature:

1. At runtime (or in a small test script), add a `TextField` to the
   synced tree and give it the same `name` as a Figma node id
2. Type some text into it
3. Edit the layout in Figma and let it hot-reload
4. The typed text, focus, and any `ScrollView` offsets survive — the
   differ updates matched elements in place instead of rebuilding them

## Troubleshooting

| Symptom | Likely cause | Fix |
|---|---|---|
| Plugin panel dot stays red | Daemon not running | Start it (`npm run start:daemon`) |
| Plugin fails to load: network error | `networkAccess` manifest restriction | Re-import `manifest.json`; ensure it allows `ws://localhost:4300` |
| Daemon says port in use | Another process on 4300 | `--port 4301` and update Unity + plugin UI URLs |
| Unity: nothing appears after Connect | Page never synced | Press **Sync now** in the plugin, or **Force Full Sync** in the Unity window |
| Unity: assembly errors | Wrong Unity version or partial copy | Use 2022.3+; copy the whole `FigmaBridge/` folder including asmdefs |
| Fonts render as fallback | Family not installed / not in Resources | See `FontResolver` chain in [modules.md](modules.md); place fonts under `Resources/Fonts/` |
| Images show as blank/transparent | Asset not yet delivered | Wait for the ASSET message; check daemon cache dir for the hash file |
| Edits not streaming | Selection/page listener debounce | Edits batch at 150 ms; large pages take a moment to re-extract |

## Next steps

- [Architecture deep-dive](architecture.md)
- [IR schema reference](ir-schema.md)
- [Wire protocol](protocol.md)
- [Production recommendations](recommendations.md)
- [Module reference](modules.md)
