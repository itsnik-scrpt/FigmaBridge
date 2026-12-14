# FigmaBridge

[![CI](https://github.com/itsnik-scrpt/FigmaBridge/actions/workflows/ci.yml/badge.svg)](https://github.com/itsnik-scrpt/FigmaBridge/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![IR Schema](https://img.shields.io/badge/IR%20Schema-v1.0.0-blue)](figmabridge-core/FigmaBridgeIR.v1.json)
[![Stars](https://img.shields.io/github/stars/itsnik-scrpt/FigmaBridge?logo=github)](https://github.com/itsnik-scrpt/FigmaBridge/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/itsnik-scrpt/FigmaBridge)](https://github.com/itsnik-scrpt/FigmaBridge/commits/main)

**Figma-to-Engine UI Pipeline Engine** — bridges Figma Auto-Layout design files directly with native game engines (Unity UI Toolkit, with Unreal UMG and Godot 4 receivers on the same IR protocol) via real-time WebSocket hot-reloading and an Intermediate Representation (IR) layout compiler.

## Architecture

```
┌──────────────────┐   FULL_SYNC / PATCH    ┌───────────────────┐   FULL_SYNC / PATCH / ASSET   ┌─────────────────────────┐
│  figmabridge-    │ ─────────────────────▶ │  figmabridge-     │ ───────────────────────────▶ │  figmabridge-engine-    │
│  plugin (Figma)  │   ws://localhost:4300  │  daemon (Node.js) │      ws://localhost:4300      │  unity (C#, UI Toolkit) │
└──────────────────┘                        └───────────────────┘                               └─────────────────────────┘
       ▲                                            │
       │ documentchange (150ms debounce)            ├── SHA-256 asset cache (chokidar watcher)
       │                                            ├── RFC 6902 JSON-Patch delta engine
       │                                            └── PNG→WebP conversion (sharp, optional)
  Figma Auto-Layout AST → IR JSON (FigmaBridgeIR.v1)
```

## Modules

| Module | Path | Description |
|---|---|---|
| **figmabridge-core** | `figmabridge-core/` | Shared TypeScript IR types, `FigmaBridgeIR.v1.json` JSON Schema, zod runtime validators, RFC 6902 diff/patch utilities, WebSocket protocol envelopes. |
| **figmabridge-plugin** | `figmabridge-plugin/` | Figma plugin (main thread + UI). Recursive `SceneNode` → `IRNode` extractor (auto-layout, styles, effects, typography, vectors, variants), delta streaming on `documentchange` with 150ms debounce, reconnecting WebSocket client in the plugin UI. |
| **figmabridge-daemon** | `figmabridge-daemon/` | Local relay server (`ws`, port 4300). Client handshake/routing, structural diffing to minimal JSON-Patch payloads, SHA-256-verified asset cache with chokidar watcher, optional PNG→WebP via sharp, heartbeat + graceful shutdown. Also serves the **browser preview receiver** at `http://127.0.0.1:4300/` and cached assets at `/assets/<sha256>`. |
| **demo** | `demo/` | `npm run demo`: the daemon plus a simulated plugin streaming a sample design, for trying the pipeline without Figma. |
| **figmabridge-engine-unity** | `figmabridge-engine-unity/` | Unity 2022.3+ package. Thread-safe `ClientWebSocket` receiver, hand-rolled JSON parser + IR POCOs, `IRNode` → `VisualElement`/USS-style converter, font resolution with fallback chain, and **state-preserving hot-reload differ** (preserves event handlers, text input values, focus, scroll offsets across live layout updates). |

## Try it in a minute

No Figma and no game engine needed:

```bash
npm install
npm run demo
```

Then open <http://127.0.0.1:4300/>. The demo starts the daemon and a simulated Figma plugin that keeps editing a sample game menu; the page is the **browser preview receiver**, hot-reloading every change from the daemon's patches.

![The browser preview showing the sample game menu, with the activity panel listing each patch](docs/images/preview.png)

- Blue outlines flash on whatever just changed; unchanged elements are reused, not rebuilt.
- The activity panel lists every message and how many bytes the patches saved compared with re-sending the whole design.
- **Fit**, **Highlight changes**, **Light backdrop** and **Activity** toggle the view.

The preview is a real receiver: it speaks the same wire protocol as an engine. Run the actual Figma plugin (below) instead of the demo and the same page shows your own design.

## Quick Start

### 1. Build the shared core + daemon

```bash
npm install
npm run build
```

### 2. Run the local daemon

```bash
npm run start:daemon
# ▶ FigmaBridge daemon listening on ws://127.0.0.1:4300
# ▶ Asset cache: ~/.figmabridge/cache
```

Options: `--port 4300`, `--cache-dir <path>`, `--webp` (or env `FIGMABRIDGE_PORT`, `FIGMABRIDGE_CACHE_DIR`).

`--webp` re-encodes PNG/JPEG images as WebP before forwarding them. It is off by default because Unity cannot decode WebP with `Texture2D.LoadImage`; turn it on for receivers that can.

### 3. Install the Figma plugin

`npm run build` in step 1 already built it (`figmabridge-plugin/dist/main.js` + `dist/ui.html`).

In Figma: **Plugins → Development → Import plugin from manifest…** and select `figmabridge-plugin/manifest.json`. Run the plugin — the panel shows the daemon connection status and streams updates automatically.

<img src="docs/images/plugin-panel.png" alt="The FigmaBridge plugin panel connected to the daemon, having sent a document and an edit" width="340">

Select a single frame to sync just that frame; with nothing (or several things) selected, the whole current page is synced. Image fills are sent along with the document.

Development plugins need the **Figma desktop app**. For a full walkthrough, a checklist of things to try, what is and is not carried across, and troubleshooting, see **[Testing with a real Figma file](docs/testing-in-figma.md)**.

### 4. Watch it in the browser

Open <http://127.0.0.1:4300/> while the daemon is running. Whatever the plugin syncs appears there and updates as you edit in Figma.

### 5. Add the Unity receiver

> **Status:** the Unity package is checked in CI without Unity: it is compiled against Unity's reference assemblies, and its IR parser and JSON Patch code pass the shared conformance fixtures. It has **not yet been run inside the Unity editor** against the current daemon, so rendering is unverified. The browser preview is the verified receiver. Steps to try it are in [`figmabridge-engine-unity/README.md`](figmabridge-engine-unity/README.md#try-it).

Copy `figmabridge-engine-unity/` into your project's `Packages/` folder (or add via Package Manager → "Add package from disk"). Open **Window → FigmaBridge → Receiver**, press **Connect**, and the current Figma page appears as a live UI Toolkit tree. Edit in Figma — layout hot-reloads in Unity while preserving runtime state (input values, focus, scroll positions, event bindings).

## IR Schema

`figmabridge-core/FigmaBridgeIR.v1.json` (JSON Schema draft 2020-12) is the single source of truth:

- **Hierarchy** — tree of `IRNode` with layer order, component variants, constraints, an optional `role` (`BUTTON` for interactive layers) and `clipsContent`.
- **Layout (Flexbox-equivalent)** — `HORIZONTAL`/`VERTICAL` direction, `START`/`CENTER`/`END`/`SPACE_BETWEEN` alignment, `FIXED`/`HUG_CONTENT`/`FILL_CONTAINER` sizing, padding, item spacing, wrap.
- **Styling** — solid + linear/radial gradient fills, borders with per-corner radii, drop/inner shadows, blurs, blend modes, opacity.
- **Typography** — family, numeric weight, size, line height, letter spacing, alignment, truncation, decoration, case transforms.
- **Assets** — SVG vector paths inline; raster images by SHA-256 hash + URL, cached locally by the daemon.

## Wire Protocol

All messages are JSON envelopes `{id, timestamp, type, ...}` over `ws://localhost:4300`:

| Type | Direction | Payload |
|---|---|---|
| `HELLO` | client → daemon | `{clientType: "PLUGIN"\|"ENGINE", clientName, protocolVersion}` |
| `ACK` | daemon → client | `{messageId, ok, error?}` |
| `FULL_SYNC` | plugin → daemon → engines | complete `IRDocument` |
| `PATCH` | plugin → daemon → engines | RFC 6902 ops against the last synced document |
| `ASSET` | plugin → daemon → engines | asset metadata + optional base64 bytes |
| `PING`/`PONG` | both | heartbeat (10s interval) |

The plugin always sends a full snapshot; the daemon diffs it against the previous one. An engine that already holds the previous snapshot receives only a `PATCH` (and nothing at all if the document did not change), while an engine that just connected receives the full document. Assets are identified by the SHA-256 of their bytes, which the daemon verifies before caching.

## State-Preserving Hot Reload (Unity)

`HotReloadDiffer.Sync()` matches the existing `VisualElement` tree to incoming IR nodes by node id:

- **Matched nodes** are updated in place (styles only) — runtime event registrations survive.
- **New nodes** are built and inserted at the correct index; **removed nodes** are detached.
- **Reorders** are applied via `Insert` without recreation.
- Focused element, `TextField` values, `ScrollView` offsets, and `Foldout` states are captured before sync and restored after.

## Development

```bash
npm test             # all suites: core, daemon, plugin
npm run typecheck    # sources and tests
npm run check:vendored   # generated copies of core files must be up to date
npm run check:demo       # every demo document must be valid IR
```

| Module | What the tests cover |
|---|---|
| **figmabridge-core** | JSON diff/patch, every validator against both zod and the JSON Schema, message envelopes. Coverage floor of 90% on `diff.ts` and `validate.ts`. |
| **figmabridge-daemon** | A real daemon on an ephemeral port driven by mock plugin and engine clients: handshake, patch-vs-full-sync routing, asset verification and forwarding, backpressure, heartbeat, shutdown. |
| **figmabridge-plugin** | The extractor run against a fake Figma document (its output must be valid IR), the WebSocket client against the real daemon, image hashing and asset resolution. |

| **figmabridge-engine-unity** | No Unity needed: `dotnet build figmabridge-engine-unity/Tests~/CompileCheck` compiles the runtime against Unity's reference assemblies, and `dotnet run --project figmabridge-engine-unity/Tests~/Conformance` runs the IR parser and JSON Patch code against the shared fixtures. Rendering inside Unity is not tested. |

`fixtures/` holds the documents and patch cases that the TypeScript and C# implementations must both read identically.

## Documentation

| Document | Contents |
|---|---|
| [Testing with a real Figma file](docs/testing-in-figma.md) | Step-by-step: load the plugin in Figma, what to try, what is carried across, troubleshooting |
| [Getting Started](docs/getting-started.md) | 15-minute tutorial: clone → daemon → plugin → Unity hot reload |
| [Architecture](docs/architecture.md) | 3-tier design, threading models, failure isolation, performance |
| [IR Schema Reference](docs/ir-schema.md) | Every IR type, field tables, engine mappings, versioning policy |
| [Wire Protocol](docs/protocol.md) | Message lifecycle, PATCH semantics, heartbeat, error contract |
| [Module Reference](docs/modules.md) | Per-module API surfaces, configuration, extension points |
| [Recommendations](docs/recommendations.md) | Production usage, performance tuning, pitfalls, receiver guide |
| [Roadmap & TODO](ROADMAP.md) | Now/Next/Later task list with acceptance criteria |
| [Contributing](CONTRIBUTING.md) | Setup, branch model, coding standards, zero-stub policy |
| [Security](SECURITY.md) | Threat model and private vulnerability reporting |

## Community

- **Bugs & features** — use the [issue templates](../../issues/new/choose)
- **Questions & show-and-tell** — [Discussions](../../discussions)
- **Pick up work** — unchecked items in [ROADMAP.md](ROADMAP.md); `good first issue` labels for newcomers
- Highest-impact contribution areas: Unreal UMG receiver, Godot 4 receiver, test suites (see roadmap)

## Requirements

- Node.js ≥ 18
- Figma desktop or browser (plugin runs in development mode)
- Unity 2022.3 LTS or newer (UI Toolkit runtime)
- Optional: `sharp` native module for PNG→WebP conversion (daemon degrades gracefully without it)

## License

MIT — see [LICENSE](LICENSE).
