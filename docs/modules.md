# Module Reference

Per-module details: purpose, layout, public API surface, configuration,
extension points, and known limitations. For the wire contract see
[protocol.md](protocol.md); for the schema see [ir-schema.md](ir-schema.md).

---

## figmabridge-core

Shared TypeScript contract: IR types, runtime validation, diff/patch,
and protocol envelopes. Everything else depends on these definitions
(directly or via vendored copies).

```
figmabridge-core/
├── FigmaBridgeIR.v1.json   # JSON Schema (draft 2020-12), canonical
├── package.json            # dep: zod
├── tsconfig.json           # strict, ES2020, commonjs, declarations
├── vitest.config.mts        # test runner + coverage thresholds
├── test/                   # vitest suite (diff, validators, protocol)
└── src/
    ├── ir.ts               # all IR interfaces + message envelopes
    ├── validate.ts         # zod schemas + validator functions
    ├── diff.ts             # RFC 6902 diff + apply
    ├── protocol.ts         # constants, ids, (de)serialization
    └── index.ts            # re-exports
```

**Public API (selected):**

| Export | Purpose |
|---|---|
| `IRDocument`, `IRNode`, `IRLayout`, `IRStyle`, `IRPaint`, `IRText`, `IRVector`, `IRAsset`, `IRDesignTokens`, `BridgeMessage`, `JsonPatchOperation` | The IR v1 type system |
| `validateIRDocument(data): IRDocument` | Throws `BridgeValidationError` with issue paths on invalid input |
| `safeValidateIRDocument(data)` | Non-throwing `{success, data/error}` variant |
| `validateBridgeMessage(data): BridgeMessage` | Envelope validation |
| `diffJson(oldDoc, newDoc, options?): JsonPatchOperation[]` | Structural diff (deterministic prefix/suffix array strategy) |
| `applyJsonPatch(doc, patches)` | Pure RFC 6902 applicator |
| `jsonPointer` | Pointer escape/unescape helpers |
| `serializeMessage` / `deserializeMessage` / `isBridgeMessage` | Envelope (de)serialization with validation |
| `PROTOCOL_VERSION`, `DEFAULT_PORT` (4300), `PROTOCOL_CONSTANTS` | Wire constants: 32 MB payload cap, 10 s heartbeat, backoff ladder `[500, 1000, 2000, 5000, 10000]` ms |
| `createMessageId()` | Dependency-free UUID v4 |

**Build:** `npm run build -w figmabridge-core` → `dist/` with type
declarations. **Test:** `npm test -w figmabridge-core` (vitest with
coverage; CI fails below 90% line coverage on `diff.ts` or `validate.ts`).
Every document and message fixture is checked against both the zod
validators and `FigmaBridgeIR.v1.json`, so the two cannot drift apart.

**Known limitations:** array diffing is prefix/suffix-based, not minimal
LCS — patches are correct but occasionally larger than optimal; no JSON
Schema codegen pipeline yet (schema is hand-maintained in lockstep).

---

## figmabridge-plugin

The Figma-side extractor. Runs inside Figma's plugin sandbox: `main.ts`
in the plugin main thread (document access, no DOM/network), `ui.html` in
the sandboxed iframe (DOM + WebSocket, no document access).

```
figmabridge-plugin/
├── manifest.json           # editorType figma+dev; networkAccess → localhost:4300
├── build.js                # esbuild bundler (iife, es2017); inlines ui.ts into ui.html
├── package.json            # devDeps: typescript, @figma/plugin-typings, esbuild
├── tsconfig.json           # strict, ES2017
└── src/
    ├── ir-types.ts         # GENERATED copy of core/src/ir.ts (npm run sync:vendored)
    ├── extractor.ts        # SceneNode → IRNode conversion (~1250 lines)
    ├── ws-client.ts        # BridgeSocketClient (HELLO, reconnect, offline queue)
    ├── ui.ts               # panel logic: sends FULL_SYNC + ASSET messages
    ├── assets.ts           # image sniffing, SHA-256 identity, hash resolution
    ├── sha256.ts           # dependency-free SHA-256
    ├── main.ts             # plugin entry: extraction, debounced listeners
    └── ui.html             # panel markup + CSS; script inlined at build time
```

**Public API (main thread):**

| Export | Purpose |
|---|---|
| `extractDocument(root: BaseNode): Promise<IRDocument>` | Full recursive extraction with per-node try/catch |
| `convertNode`, `extractLayout`, `extractStyle`, `extractText`, `extractVector`, `collectAssets` | Conversion stages (internal pipeline of `extractDocument`) |

**Behavior:** syncs the current page root on `documentchange` (150 ms
debounce) and on selection/page changes (300 ms). The UI panel owns the
socket: reconnecting client with ±20% jittered backoff, 10 s heartbeat,
100-message offline queue, status indicator, manual **Sync now**, event
log.

**Build:** `npm run build` → `dist/main.js` + `dist/ui.html`; import
`manifest.json` via **Plugins → Development**.

**Known limitations:** mixed-style text nodes export their dominant font
(warning logged); `CROP` image scale maps to `STRETCH`; Figma Variables
are not yet exported as tokens (v1.1); sync scope is page-root (subtree
sync is manual via selection heuristics).

---

## figmabridge-daemon

Local relay: the single process every client talks to. Converts full
snapshots into minimal patches, verifies and caches assets, and enforces
the protocol handshake.

```
figmabridge-daemon/
├── package.json            # deps: ws, chokidar, sharp(optional)
├── tsconfig.json           # strict, ES2020, commonjs
├── vitest.config.mts        # test runner
├── test/                   # vitest suite (integration + unit)
├── preview/index.html      # browser preview receiver, served at GET /
└── src/
    ├── index.ts            # CLI entry: config, banner, fatal/non-fatal error policy
    ├── daemon.ts           # createDaemon(): wires cache, patch engine, router, server
    ├── config.ts           # CLI + env configuration
    ├── logger.ts           # leveled logger, JSON-lines mode, 200-entry ring
    ├── server.ts           # BridgeDaemonServer (handshake, heartbeat, limits)
    ├── message-router.ts   # MessageRouter (plugin→engine fan-out)
    ├── patch-engine.ts     # PatchEngine (per-document baselines)
    ├── asset-cache.ts      # AssetCache (hash-verified store + watcher)
    └── vendor/
        ├── ir.ts           # vendored IR types + protocol helpers
        └── diff.ts         # vendored RFC 6902 diff/apply
```

**Public API:**

| Export | Purpose |
|---|---|
| `loadConfig(argv, env): DaemonConfig` | CLI (`--port`, `--cache-dir`, `--webp`) + env (`FIGMABRIDGE_PORT`, `FIGMABRIDGE_CACHE_DIR`) with validation; throws `ConfigError` |
| `createDaemon(config, logger?, serverOptions?): Daemon` | Fully wired daemon (`assetCache`, `patchEngine`, `router`, `server`, `start()`, `stop()`) for embedding or tests; `index.ts` is a thin CLI around it |
| `BridgeDaemonServer` | `ws` server: 5 s HELLO deadline (close 4001), ping/pong heartbeat (terminate after 2 misses), 1009 on oversized payloads, graceful shutdown (1001) |
| `MessageRouter` | Client registry (plugin vs engine), FULL_SYNC/PATCH/ASSET fan-out, 8 MB `bufferedAmount` backpressure drop |
| `PatchEngine` | `computeDelta(documentId, incoming)`, `apply(documentId, patches)`, `getState`, `reset` — per-document baselines |
| `AssetCache` | `store(hash, data, type)` (SHA-256 verified, sharded `objects/<hh>/<hash>.<ext>`), `download(url)` (15 s timeout, 64 MB cap, 3 retries), `convertToWebP` (lazy sharp, graceful fallback), chokidar index watcher, `prune(maxAgeMs)` |
| `Logger` | debug/info/warn/error, ISO timestamps, `FIGMABRIDGE_LOG=json` for JSON-lines |

**Run:** `npm run start -w figmabridge-daemon` (or `node dist/index.js`).
**Known limitations:** single-process, in-memory baselines (restart →
next sync is a FULL_SYNC); no auth/TLS (localhost-only by design);
sharp is a native dependency that may need `--no-webp` on exotic
platforms.

---

## figmabridge-engine-unity

Unity 2022.3+ package (`dev.figmabridge.unity`). Zero external
dependencies; everything (JSON parsing included) is implemented in-package.

```
figmabridge-engine-unity/
└── FigmaBridge/
    ├── package.json              # Unity package manifest
    ├── FigmaBridge.asmdef        # runtime assembly
    ├── Runtime/
    │   ├── IR/
    │   │   ├── IRModels.cs       # POCOs + string-constant classes
    │   │   ├── IRJsonParser.cs   # MiniJson (full JSON parser) + IRDocumentParser
    │   │   └── JsonPatch.cs      # RFC 6902 applicator over MiniJson model
    │   ├── Net/
    │   │   └── FigmaBridgeReceiver.cs  # MonoBehaviour WS client
    │   ├── UI/
    │   │   ├── IRToUIElementsParser.cs # IR → VisualElement (+ SvgPathParser)
    │   │   ├── HotReloadDiffer.cs      # state-preserving reconciliation
    │   │   └── FontResolver.cs         # font fallback chain
    │   └── Assets/
    │       └── AssetRegistry.cs        # hash-keyed Texture2D cache
    └── Editor/
        ├── FigmaBridge.Editor.asmdef
        └── FigmaBridgeWindow.cs        # Window → FigmaBridge → Receiver
```

**Public API:**

| Type | Purpose |
|---|---|
| `FigmaBridgeReceiver : MonoBehaviour, IDisposable` | Inspector-configured client (host/port/autoConnect/reconnect). Background receive thread; Unity calls marshaled via `ConcurrentQueue<Action>` pumped in `Update`. Events: `OnDocumentReceived`, `OnPatchApplied`, `OnConnectionStateChanged` |
| `MiniJson` / `IRDocumentParser` | `Parse(string)` → object model → typed `IRDocument`; tolerant defaults, `IRParseException` with position info |
| `JsonPatch` | `Apply(...)` — full RFC 6902 incl. `move`/`copy`/`test`, `~0`/`~1` unescaping, `-` append; `JsonPatchException` on invalid paths |
| `IRToUIElementsParser` | `Build(IRNode, BuildContext) → VisualElement`; flex mapping, shadow-child drop shadows, text alignment matrix, Painter2D vectors (`#else` solid fallback), image backgrounds via `AssetRegistry` |
| `HotReloadDiffer` | `Sync(IRNode, VisualElement, BuildContext)` — id-matched in-place updates; preserves focus, `TextField` values, `ScrollView` offsets, `Foldout` states; index-correct inserts and reorder via `Insert` |
| `FontResolver` | Cached resolution: `Resources/Fonts/<family>` → name variants → panel settings → OS dynamic font → built-in fallback; one warning per missing family |
| `AssetRegistry` | Singleton; `GetTexture(hash)` (never null — 1×1 transparent substitute on missing/corrupt), disk persistence under `persistentDataPath/FigmaBridge/Assets`, `OnAssetReady` for late-arriving textures |
| `FigmaBridgeWindow` | Editor window: connection controls, status, last-sync time, tree preview, Force Full Sync, receiver GameObject bootstrap |

**Install:** copy `FigmaBridge/` into `Packages/`, or Package Manager →
*Add package from disk*. **Known limitations:** gradients beyond solid
fills are approximated (first-solid fallback on containers); drop shadows
are shadow-child approximations, not true blur; JUSTIFIED text falls back
to left alignment; Painter2D path effects require 2022.2+ (guarded).

---

## Inter-module consistency rules

- Vendored copies (`plugin/src/ir-types.ts`, `daemon/src/vendor/ir.ts`,
  Unity `IRModels.cs`) must mirror `figmabridge-core/src/ir.ts` exactly.
  CI parity testing is a roadmap item; review diffs carefully in the
  meantime.
- `schemaVersion` is `"1.0.0"` everywhere; see the versioning policy in
  [ir-schema.md](ir-schema.md).
- Protocol constants (port 4300, 10 s heartbeat, backoff ladder) are
  defined once in `core/src/protocol.ts` and mirrored per module.
