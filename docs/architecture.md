# FigmaBridge Architecture

FigmaBridge is a three-tier, decoupled pipeline that turns a live Figma Auto-Layout
document into a running UI tree inside a game engine, and keeps it in sync as the
designer edits. This document explains the system's shape, the reasoning behind
each architectural decision, and the runtime characteristics an integrator needs
to know before deploying it.

All claims below are grounded in the actual source: `figmabridge-core/src/ir.ts`,
`figmabridge-core/src/protocol.ts`, `figmabridge-plugin/src/extractor.ts`,
`figmabridge-plugin/src/main.ts`, `figmabridge-plugin/src/ws-client.ts`,
`figmabridge-daemon/src/server.ts`, `figmabridge-daemon/src/message-router.ts`,
`figmabridge-daemon/src/patch-engine.ts`, `figmabridge-daemon/src/asset-cache.ts`,
and the Unity receiver under `figmabridge-engine-unity/FigmaBridge/Runtime/`.

## 1. The three tiers

FigmaBridge is deliberately split into three independently-deployable processes
that never talk to each other directly:

```
┌─────────────────────────┐        ┌──────────────────────────┐        ┌──────────────────────────────┐
│   EXTRACTOR              │        │   RELAY                  │        │   RECEIVER                    │
│   figmabridge-plugin      │  WS   │   figmabridge-daemon       │  WS   │   figmabridge-engine-unity      │
│   (runs inside Figma)     │──────▶│   (local Node.js process)  │──────▶│   (runs inside Unity Player/   │
│                           │       │   ws://127.0.0.1:4300      │       │    Editor)                     │
│  main thread:             │       │                            │       │                                │
│   - SceneNode walk        │       │  - HELLO handshake         │       │  background thread:            │
│   - IRNode extraction     │       │  - heartbeat (10s)         │       │   - ClientWebSocket recv loop  │
│   - 150ms debounce on     │       │  - message routing         │       │   - reconnect w/ backoff       │
│     documentchange        │       │  - RFC 6902 patch engine   │       │  main thread (marshaled):      │
│                           │       │  - SHA-256 asset cache     │       │   - IR -> VisualElement build  │
│  UI thread (iframe):      │       │  - PNG->WebP (sharp)       │       │   - HotReloadDiffer (state-    │
│   - BridgeSocketClient    │       │                            │       │     preserving reconciliation) │
│   - reconnect w/ backoff  │       │                            │       │                                │
└─────────────────────────┘        └──────────────────────────┘        └──────────────────────────────┘
        ▲ Figma document API                  ▲ filesystem cache                    ▲ UI Toolkit runtime
        │ (figma.* globals,                   │ (~/.figmabridge/cache)              │ (VisualElement tree,
        │  sandboxed iframe)                                                        │  USS-like styles)
```

Each box is a distinct process/runtime with its own failure mode, its own
threading model, and its own deployment lifecycle. The only thing they share is
the **wire protocol** and the **IR schema** (`figmabridge-core`).

## 2. Data flow, end to end

```
 Figma edit
     │
     ▼
 figma.on("documentchange") fires (Figma main thread)
     │  debounce 150ms (main.ts: DOCUMENT_CHANGE_DEBOUNCE_MS)
     ▼
 extractDocument(root)              [extractor.ts, ~1250 lines, recursive SceneNode -> IRNode]
     │  figma.ui.postMessage({type:"extraction", document})
     ▼
 ui.html (iframe, has WebSocket)
     │  BridgeSocketClient.send("FULL_SYNC" | "PATCH", {document})
     ▼  ws://127.0.0.1:4300
 BridgeDaemonServer.handleRawMessage()        [server.ts]
     │  deserializeMessage() -> BridgeMessage
     ▼
 MessageRouter.handleMessage()                [message-router.ts]
     │  classify sender as PLUGIN, store latest FULL_SYNC
     │  PatchEngine.computeDelta(documentId, incoming)   [patch-engine.ts]
     │    -> RFC 6902 ops vs. last snapshot (or needsFullSync on first sync)
     ▼
 MessageRouter.broadcastToEngines(message)
     │  for each ENGINE client: backpressure check -> socket.send(json)
     ▼  ws://127.0.0.1:4300
 FigmaBridgeReceiver (background thread, ClientWebSocket.ReceiveAsync loop)
     │  IRDocumentParser.ParseMessage(json)   [hand-rolled JSON parser]
     │  EnqueueMainThread(...)                [ConcurrentQueue hop]
     ▼
 Unity main thread, Update() pump
     │  HotReloadDiffer.Sync(newRoot, container, ctx)
     ▼
 UI Toolkit VisualElement tree (state preserved: focus, TextField values,
 ScrollView offsets, Foldout expansion)
```

The round trip from "designer nudges a frame" to "Unity re-renders" is: one
150ms debounce, one JSON serialize/parse/route through the daemon, one
JSON-Patch diff, one WebSocket hop, one background-thread parse, and one
main-thread reconciliation pass — no engine restart, no asset re-import, no
manual export step.

## 3. Why each decoupling boundary exists

### 3.1 Extractor ⟷ Relay: the Figma plugin sandbox

The Figma plugin API splits a plugin into two isolated JavaScript contexts:

- **Main thread** — has `figma.*` (document tree, node properties, async font/geometry
  APIs) but runs in a restricted QuickJS-like sandbox **without** `WebSocket`, `fetch`,
  or DOM.
- **UI thread** — an actual sandboxed `<iframe>` created by `figma.showUI()`. It has
  a real browser environment (`WebSocket`, `fetch`, DOM) but **no** access to
  `figma.*`.

This is not a FigmaBridge design choice — it is a Figma platform constraint — but
it dictates the plugin's internal architecture: `extractor.ts` and `main.ts` run
on the main thread and can only communicate outward via
`figma.ui.postMessage()`; `ws-client.ts` / `ui.html` run in the iframe and own the
actual socket (`BridgeSocketClient` in `ws-client.ts`). The comment in
`ws-client.ts` is explicit about this being duplicated as inline JS in `ui.html`
because Figma's iframe cannot load an externally bundled `<script src>`.

Because the plugin cannot reach the network directly from the privileged thread,
**every** design mutation must cross a `postMessage` boundary before it can reach
a socket — this is the first mandatory decoupling point in the pipeline, and it's
also why the debounce lives in `main.ts` (the producer) rather than in the daemon
(the consumer): debouncing at the source avoids serializing full documents on
every keystroke-equivalent Figma internal event.

### 3.2 Relay as a separate local daemon

`figmabridge-daemon` is a standalone Node.js process rather than logic embedded
in the plugin or the engine, for three reasons visible directly in the code:

1. **N:1 fan-out.** A single Figma file may need to drive several engine
   instances simultaneously (e.g. two Unity Editor windows, a build running in
   the Player, and a second engine implementation). `MessageRouter` maintains a
   `Map<string, ClientHandle>` and `broadcastToEngines()` fans a single
   plugin-origin message out to every registered `ENGINE` client — logic that
   belongs in neither endpoint.
2. **Stateful diffing needs a durable middle point.** `PatchEngine` keeps the
   last-synced `IRDocument` **per `documentId`** in memory so it can compute
   RFC 6902 deltas. Neither the Figma plugin (which is not guaranteed to be the
   only writer) nor a specific engine client (which may join mid-session) is a
   correct place to own this canonical "last known state."
3. **Asset processing is expensive and should not block either endpoint.**
   `AssetCache` does SHA-256 verification, on-disk content-addressed storage,
   optional `sharp`-based PNG→WebP transcoding, and out-of-band change detection
   via a `chokidar` watcher. Doing this work in the Figma plugin sandbox is
   impossible (no filesystem, no native modules); doing it per-engine would
   duplicate the transcode/cache cost for every connected client.

Running the daemon as a separate OS process also isolates its crash domain: if
`sharp`'s native binary is missing or a malformed asset causes a decode failure,
`AssetCache.convertToWebP()` catches the error and falls back to the original
bytes rather than taking down the relay — but even if the daemon *did* crash, it
would not take the Figma plugin or a live game process down with it.

### 3.3 Relay ⟷ Receiver: engine threading models

`FigmaBridgeReceiver.cs` runs the entire `ClientWebSocket` connect/receive loop
on a dedicated background `Thread` (`_receiveThread`, `IsBackground = true`).
This is required because:

- Unity's `UnityEngine.Object` APIs (creating/mutating `VisualElement`s, touching
  `Debug.Log`, etc.) are **not thread-safe** and must only be called from the
  main thread.
- Blocking or slow socket I/O on the main thread would stall frame rendering.
- `ClientWebSocket.ReceiveAsync` is inherently asynchronous and long-lived —
  running it on a background thread with `.GetAwaiter().GetResult()` avoids
  fighting Unity's synchronization-context-less `async`/`await` model inside a
  `MonoBehaviour`.

Every piece of state the background thread produces (a parsed `IRDocument`, a
patched document, a connection-state transition) is not applied directly;
instead it's wrapped in an `Action` and pushed onto a `ConcurrentQueue<Action>`
(`_mainThreadQueue`). `Update()` drains up to 256 queued actions per frame,
bounding per-frame cost even if the daemon bursts several PATCH messages in a
row. This queue is the second mandatory thread hop in the pipeline (the first
being the Figma main-thread → iframe hop).

`FigmaBridgeReceiver` also explicitly unhooks itself on Unity Editor domain
reload (`RegisterDomainReloadCleanup`, using `AssemblyReloadEvents.beforeAssemblyReload`)
— without this, every script recompile in the Editor would leak a socket and a
background thread.

### 3.4 Network unreliability as a first-class concern

Both directions of the transport treat disconnection as the expected steady
state, not an edge case:

- **Plugin → daemon:** `BridgeSocketClient` (`ws-client.ts`) reconnects with
  backoff `[500, 1000, 2000, 5000, 10000]` ms plus ±20% jitter, and queues up to
  100 outbound messages (drop-oldest) while disconnected so a designer's edits
  made during a daemon restart are not silently lost — they're flushed once the
  socket reopens.
- **Daemon → engine:** `FigmaBridgeReceiver` uses the same backoff shape
  (`minBackoffSeconds`/`maxBackoffSeconds`, exponential with ±20% jitter,
  `ComputeBackoffSeconds`), reconnecting indefinitely while `reconnectEnabled`
  is true.
- **Daemon itself:** on `SIGINT`/`SIGTERM` the daemon closes every socket with
  close code `1001` ("going away") so clients can distinguish a graceful
  restart from a crash, then stops the asset watcher and closes the HTTP/WS
  server before exiting (`BridgeDaemonServer.stop()`).
- **Stale connections:** a WebSocket ping/pong heartbeat detects half-open TCP
  connections (a laptop sleeping, a dropped Wi-Fi link) that neither endpoint's
  OS would otherwise notice; see [Threading & liveness](#5-threading-model-per-module)
  and `protocol.md` for exact timings.

Because the daemon always holds the last `FULL_SYNC` (`MessageRouter.latestFullSync`),
a newly (re)connected engine client is brought up to date immediately on HELLO
(`handleHello` sends `latestFullSync` to any client that identifies as `ENGINE`)
rather than waiting for the next Figma edit — reconnection is a **replay of known
state**, not a race against the next change event.

## 4. The IR as a contract

`figmabridge-core` exists specifically so the schema is defined exactly once and
consumed identically by three otherwise-unrelated codebases (Figma-sandboxed
TypeScript, Node.js, and C#/Unity):

- `src/ir.ts` — hand-written TypeScript interfaces; the single source of truth
  the README explicitly calls out.
- `src/validate.ts` — zod runtime schemas that mirror `ir.ts` field-for-field,
  used to validate every inbound `BridgeMessage` before it's routed
  (`deserializeMessage` in `protocol.ts` calls `validateBridgeMessage`).
- `FigmaBridgeIR.v1.json` — a JSON Schema (draft 2020-12) rendition of the same
  shape, for consumers outside the TypeScript/Node ecosystem (editors, linting,
  non-JS engine implementations).
- `Runtime/IR/IRModels.cs` + `Runtime/IR/IRJsonParser.cs` — a hand-rolled C#
  POCO/parser pair on the Unity side that must stay behaviorally in sync with
  the same shape (Unity does not have a JSON Schema or zod-equivalent code-gen
  step wired in; this is a manually maintained parallel implementation).

Treating the IR as a contract — rather than passing engine-specific data — is
what allows the README to describe "Unreal UMG and Godot 4 receivers on the same
IR protocol": any receiver that can parse `FigmaBridgeIR.v1.json`-shaped JSON and
speak the wire protocol in `protocol.md` can join the same daemon without any
plugin or daemon changes.

Note: the Figma plugin's internal `ir-types.ts` and inline extraction logic use
field names/enums (e.g. image scale mode `CROP`) that are close to, but not
byte-identical with, the canonical `figmabridge-core` IR (e.g. `TILE`). The
daemon and Unity receiver validate/parse against the canonical schema; any
extractor-side divergence should be treated as a bug against the `figmabridge-core`
contract, not a second dialect. See `ir-schema.md` for the canonical field
tables.

## 5. WebSocket topology

```
                                   ws://127.0.0.1:4300
                                   ┌───────────────────────────────┐
   figmabridge-plugin (N=1..many) │                                 │  figmabridge-engine-* (N=0..many)
   ───────────────────────────▶   │      figmabridge-daemon          │  ◀───────────────────────────
   clientType: "PLUGIN"           │      (single process, single     │  clientType: "ENGINE"
                                   │       WebSocketServer instance)  │
                                   └───────────────────────────────┘
```

- **One daemon per machine (by default).** The daemon binds a single
  `WebSocketServer` on `127.0.0.1:4300` (`DEFAULT_PORT` in `protocol.ts` and
  `config.ts` agree on 4300).
- **N plugin clients, N engine clients.** `MessageRouter` does not special-case
  "the" plugin or "the" engine — it keeps a flat `Map<string, ClientHandle>` and
  filters by `clientType` (`listPluginClients()`, `listEngineClients()`). Any
  number of Figma plugin instances and any number of engine receivers can be
  connected concurrently; a `FULL_SYNC`/`PATCH` from **any** plugin client is
  broadcast to **all** engine clients.
- **No engine → plugin messages are routed.** The protocol and router are
  asymmetric by design: `FULL_SYNC`, `PATCH`, and `ASSET` only flow
  plugin→daemon→engines. `HELLO`/`PING`/`PONG`/`ACK` are peer-to-peer with the
  daemon on both sides of every connection.
- **Multiple documents share one daemon.** `PatchEngine` and `MessageRouter`
  key state by `documentId`, so a single daemon instance can, in principle,
  multiplex several Figma documents' state simultaneously (though
  `latestFullSync` in `MessageRouter` currently tracks only the single most
  recent `FULL_SYNC` seen from any plugin — see `message-router.ts`).

## 6. Threading model per module

| Module | Thread(s) | Notes |
|---|---|---|
| `figmabridge-plugin` main thread | Figma's sandboxed JS main thread | Owns `figma.*` document access; no network/DOM. Runs `extractor.ts`, `main.ts`. Single-threaded, event-driven (`documentchange`, `selectionchange`, `currentpagechange`). |
| `figmabridge-plugin` UI thread | Sandboxed iframe (browser JS) | Owns `BridgeSocketClient` (`ws-client.ts`) and `ui.html`'s inline reimplementation. Single-threaded browser event loop; talks to main thread only via `postMessage`. |
| `figmabridge-daemon` | Single Node.js event loop | Everything (`server.ts`, `message-router.ts`, `patch-engine.ts`, `asset-cache.ts`) runs on one thread. `PatchEngine` comments explicitly rely on this: "no awaits occur between reading and writing `documents`" to guarantee no interleaved partial updates per `documentId`. Filesystem/network I/O (asset downloads, `sharp` conversion) is async but does not require additional synchronization because of the single-threaded execution model. |
| `figmabridge-engine-unity` receiver thread | One dedicated background `Thread` per `FigmaBridgeReceiver` instance | Owns the `ClientWebSocket`, the receive loop, JSON parsing (`IRDocumentParser`), and JSON-Patch application (`JsonPatch.Apply`). Never touches Unity APIs directly. |
| `figmabridge-engine-unity` main thread | Unity's main/player thread | Drains `_mainThreadQueue` in `Update()` (capped at 256 actions/frame), owns all `VisualElement` mutation via `IRToUIElementsParser` and `HotReloadDiffer`. |

## 7. Failure-domain isolation

| Failure | Contained to | Why it doesn't propagate |
|---|---|---|
| A single malformed/unsupported Figma node | One subtree of the extracted IR | `extractor.ts` isolates every per-node conversion in its own try/catch so one bad node cannot abort extraction of the rest of the document. |
| Figma UI iframe not ready / already closed | Plugin main thread's error log | `postToUi()` in `main.ts` catches `postMessage` failures and only logs, never throws into the caller. |
| Malformed JSON or schema-invalid message from any client | That one connection | `BridgeDaemonServer.handleRawMessage()` catches deserialize errors and replies with `ACK {ok:false}`; **the socket is kept open** (see `protocol.md` §Error handling). |
| One engine client is slow/unresponsive | That one engine connection | `MessageRouter.sendTo()` checks `bufferedAmount` per client before every send; a backpressured client is closed (code 1008) individually — it does not block delivery to other engines. |
| `sharp` native module missing | Asset gets skipped conversion, not dropped | `AssetCache.convertToWebP()` catches the require/convert failure and returns the original bytes with a warning log. |
| Asset content doesn't match its declared hash | That one ASSET message | `AssetCache.store()` recomputes SHA-256 and throws before writing; `MessageRouter.handleAsset()` catches this and replies `ACK {ok:false}` to the sending plugin instead of crashing the router. |
| Daemon process crash/restart | All connected clients (by design) | Every client independently reconnects with backoff; on reconnect, `HELLO` triggers a fresh `latestFullSync` push to engines, so state is recovered without operator intervention. This is the one failure that *is* global — the daemon is a single point of coordination for a given machine — but it is stateless-recoverable because canonical state lives in Figma (source of truth) and is always re-derivable from the next extraction. |
| Chokidar filesystem watcher error | Asset cache index staleness only | `AssetCache` logs and emits `"error"`; it does not crash the daemon, since the watcher is only a best-effort index freshness mechanism (`rebuildIndexFromDisk()` is the authoritative path used at startup). |
| Unity Editor domain reload | Old socket/thread only | `RegisterDomainReloadCleanup` disposes every live `FigmaBridgeReceiver` on `beforeAssemblyReload`, preventing leaked native sockets/threads across recompiles. |

## 8. Performance characteristics

### 8.1 Debounce windows

| Event | Debounce | Constant | Rationale |
|---|---|---|---|
| `documentchange` | 150ms | `DOCUMENT_CHANGE_DEBOUNCE_MS` (`main.ts`) | Figma emits `documentchange` at a granularity close to individual property mutations; a drag or type gesture can fire dozens of events per second. 150ms coalesces a burst into one extraction. |
| `selectionchange` / `currentpagechange` | 300ms | `SELECTION_CHANGE_DEBOUNCE_MS` (`main.ts`) | Selection/page changes are lower-frequency and the extraction root itself may change, so a slightly longer window avoids redundant re-extractions while paging through frames. |

Both timers are simple trailing debounces (`clearTimeout` + `setTimeout`), not
throttles — a continuous stream of edits delays extraction until 150ms of
silence, which trades a small amount of latency for a large reduction in
extraction/serialization work during active editing.

### 8.2 Patch vs. full-sync economics

`PatchEngine.computeDelta()` decides per `documentId`:

- **First sync for a document → `needsFullSync: true`.** There is no baseline
  to diff against, so the full `IRDocument` must be sent once.
  Cost: O(document size) — a full JSON payload proportional to the entire tree,
  fills, effects, and text of the current page/selection.
- **Every subsequent sync → RFC 6902 patch.** `diffJson()` (in `diff.ts`) walks
  old vs. new trees and emits only the changed keys/array regions as `add` /
  `remove` / `replace` ops. Cost: O(number of changed fields), independent of
  total document size — moving one button's `x` position produces a single
  `replace` op regardless of how large the rest of the page is.

The array-diff strategy is a deterministic common-prefix/common-suffix trim,
**not** a full LCS/Myers diff (documented explicitly in `diff.ts`). This is a
conscious complexity/correctness trade-off: it is always correct and replayable,
but it will not detect element reordering as a cheap "move" op the way a true
LCS diff would — a reorder deep in a children array can produce more `replace`
ops than a minimal diff would. For typical Figma edits (style tweak, resize,
text edit, single node add/remove) this is close to optimal; for bulk
reordering of many siblings it degrades toward a partial re-send of that
subtree.

Because `PatchEngine.apply()`/`computeDelta()` mutate the stored baseline
synchronously with no `await` in between, there is no possibility of a second
`FULL_SYNC` interleaving with a `PATCH` computation for the same `documentId` —
correctness holds even under concurrent plugin connections, by virtue of
Node's single-threaded execution model (see §6).

### 8.3 8MB backpressure

`MessageRouter.sendTo()` enforces `BACKPRESSURE_LIMIT_BYTES = 8 * 1024 * 1024`
(8MB) against each client socket's `bufferedAmount` **before every send**. If a
client's send queue already exceeds 8MB (meaning the OS/TCP layer hasn't
drained faster than the daemon is producing messages — typically a slow or
stalled receiver), the daemon:

1. Logs an error and emits a router-level `"error"` event.
2. Closes that client with code `1008` (policy violation).
3. Removes it from the routing table.

This protects the daemon's own memory from unbounded growth when one consumer
falls behind, at the cost of that consumer needing a full reconnect + fresh
`FULL_SYNC` to recover — an intentional trade favoring the daemon's stability
and the health of *other* connected clients over a single slow one.

### 8.4 32MB payload cap

`PROTOCOL_CONSTANTS.maxPayloadBytes = 32 * 1024 * 1024` (`protocol.ts`) and the
daemon's `WebSocketServer` is constructed with `maxPayload: this.config.maxPayloadBytes`
(`server.ts`), and `config.ts`'s `defaultConfig()` agrees on 32MB. Any single
inbound frame larger than this is rejected at the `ws` library level and,
redundantly, `BridgeDaemonServer.handleRawMessage()` performs its own
byte-length check and closes the offending connection with code `1009`
("message too big") if exceeded. In practice this cap is sized for a `FULL_SYNC`
of a very large page (deeply nested frames, many gradient stops, embedded vector
path data) — it is not intended to bound asset transport; large binary assets
should be referenced by `url` rather than inlined as `dataBase64` (see
`protocol.md` §ASSET transfer) to stay well under this ceiling.

## 9. Component-responsibility matrix

| Responsibility | figmabridge-core | figmabridge-plugin | figmabridge-daemon | figmabridge-engine-unity |
|---|---|---|---|---|
| Define IR shape (source of truth) | ✅ `ir.ts` | — | — | — |
| Runtime-validate IR / protocol messages | ✅ `validate.ts` (zod) | — | uses core's validators via `vendor/ir.ts` | own parser (`IRJsonParser.cs`), not schema-validated |
| JSON Schema for external consumers | ✅ `FigmaBridgeIR.v1.json` | — | — | — |
| RFC 6902 diff/patch primitives | ✅ `diff.ts` | — | uses core via `vendor/diff.ts` | own applicator (`JsonPatch.cs`) |
| Protocol constants (port, payload cap, heartbeat, backoff) | ✅ `protocol.ts` | consumes via `ws-client.ts` constants (kept in sync manually) | consumes via `config.ts` | consumes via `FigmaBridgeReceiver` fields (kept in sync manually) |
| Walk Figma scene graph → IR | — | ✅ `extractor.ts` | — | — |
| Debounce document/selection changes | — | ✅ `main.ts` | — | — |
| Own the WebSocket client (design side) | — | ✅ `ws-client.ts` / `ui.html` | — | — |
| Accept connections, HELLO handshake, heartbeat | — | — | ✅ `server.ts` | — |
| Route messages plugin→engines | — | — | ✅ `message-router.ts` | — |
| Compute/store canonical last-synced document + diffs | — | — | ✅ `patch-engine.ts` | — |
| Content-addressed asset storage, dedupe, WebP transcode | — | — | ✅ `asset-cache.ts` | — |
| Own the WebSocket client (engine side) | — | — | — | ✅ `FigmaBridgeReceiver.cs` |
| Parse IR JSON into POCOs | — | — | — | ✅ `IRJsonParser.cs` / `IRModels.cs` |
| Apply RFC 6902 patches to local document snapshot | — | — | — | ✅ `JsonPatch.cs` |
| IR → VisualElement / USS-style mapping | — | — | — | ✅ `IRToUIElementsParser.cs` |
| Font fallback resolution | — | — | — | ✅ `FontResolver.cs` |
| State-preserving hot reload reconciliation | — | — | — | ✅ `HotReloadDiffer.cs` |
| Local asset registry / disk cache (engine side) | — | — | — | ✅ `AssetRegistry.cs` |
| Editor UI (connect, status, force full sync) | — | — | — | ✅ `FigmaBridgeWindow.cs` |
| CLI/env configuration | — | — | ✅ `config.ts` | receiver `Inspector` fields (`host`, `port`, backoff) |
| Structured logging | — | console only | ✅ `logger.ts` | `Debug.Log`/`Debug.LogWarning`/`Debug.LogError` |

## 10. Summary

FigmaBridge's architecture follows directly from three external constraints it
cannot change — the Figma plugin sandbox split, game-engine main-thread-only UI
APIs, and unreliable local/dev-machine networking — plus one internal design
goal: letting multiple, independently-versioned engine backends consume the same
design source without bespoke integration work. The IR and wire protocol
(defined once in `figmabridge-core`) are what make that goal achievable; the
daemon is the one piece of shared, stateful infrastructure required to
translate "a designer edited a frame" into "N engines each receive a minimal,
correctly-ordered patch."
