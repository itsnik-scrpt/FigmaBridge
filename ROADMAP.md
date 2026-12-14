# FigmaBridge Roadmap & TODO

This is the living task list for the project. Items move from **Later** →
**Next** → **Now** as they become actionable. Completed items are checked
and kept for context.

Legend: `[ ]` open · `[~]` in progress · `[x]` done

---

## Now (v1.0.x) — Hardening & tests

- [x] **Automated test suite for `figmabridge-core`**
  vitest suite (`figmabridge-core/test/`) replacing `smoke_test.js`:
  `diffJson`/`applyJsonPatch` roundtrips (nested objects, array
  grow/shrink/reorder, pointer escaping, seeded random pairs), every zod
  validator checked against the same fixtures as the JSON Schema, and
  message envelope serialization. `npm test -w figmabridge-core` enforces
  ≥90% line coverage on `src/diff.ts` and `src/validate.ts`; wired into CI.

- [x] **Daemon integration tests**
  `figmabridge-daemon/test/` starts the daemon on an ephemeral port with
  mock plugin and engine WebSocket clients and asserts the HELLO
  handshake, FULL_SYNC → PATCH conversion, ASSET forwarding with hash
  verification, backpressure drop, and heartbeat termination.
  `npm test -w figmabridge-daemon` runs in CI without manual steps.

- [x] **Unity compile check in CI**
  `figmabridge-engine-unity/Tests~/CompileCheck` builds the runtime sources
  against Unity's reference assemblies with the plain .NET SDK. Limits: the
  published reference assemblies are Unity 2021.3, so code inside
  `#if UNITY_2022_2_OR_NEWER` and the Editor assembly are not compiled.

- [x] **IR conformance fixtures**
  `fixtures/` holds valid documents, invalid documents and patch cases.
  The TypeScript validators and the Unity C# parser both run against them
  in CI; every valid document must survive a parse/write roundtrip in C#
  without losing a field.

- [x] **Plugin↔core type parity**
  `figmabridge-plugin/src/ir-types.ts` (and the daemon's `vendor/diff.ts`)
  are generated from `figmabridge-core` by `scripts/sync-vendored.js`;
  `npm run check:vendored` fails CI when a copy is stale. The plugin's
  extractor is tested against a fake Figma document and its output must
  validate against the zod schemas and the JSON Schema.

- [x] **Browser preview receiver and demo**
  The daemon serves a reference receiver at `http://127.0.0.1:4300/` that
  renders the IR with HTML/CSS and hot-reloads from patches; `npm run demo`
  drives it with a simulated plugin so the pipeline can be tried without
  Figma or an engine.

- [ ] **Verify the Unity receiver inside Unity**
  The parser now reads the canonical IR (proved by the conformance run),
  and layout, positioning, asset loading and hot-reload spacing were
  fixed, but none of the rendering has been run in the Unity editor.
  *Acceptance: the demo design renders in Unity 2022.3 and matches the
  browser preview; hot reload preserves state.*

- [ ] **Verify the plugin inside Figma**
  The extractor is tested against a simulated Figma document only. Follow
  `docs/testing-in-figma.md` on a real file and fix what differs.
  *Acceptance: every row of the "Things to try" table behaves as described.*

- [ ] **Automated browser test for the preview**
  The preview and the plugin panel are verified by hand with Playwright
  today; add a CI job that loads them against a real daemon.
  *Acceptance: CI renders the demo document and asserts on the DOM.*

- [ ] **Publish `figmabridge-core` to npm**
  So external engine receivers can `npm install figmabridge-core` instead
  of vendoring types.
  *Acceptance: `npm view figmabridge-core` resolves; version matches
  schemaVersion policy.*

## Next (v1.1) — New targets & token pipeline

- [ ] **Unreal Engine UMG receiver** (`figmabridge-engine-unreal`)
  C++ editor/runtime plugin: WebSocket client (built-in WebSockets
  module), IR JSON → `UWidget` tree builder (UHorizontalBox /
  UVerticalBox / USizeBox mapping of the flex model), state-preserving
  reconciliation equivalent to `HotReloadDiffer`.
  *Acceptance: FULL_SYNC builds a UMG tree in the editor; PATCH hot-
  reloads without rebuilding unchanged widgets; sample project included.*

- [ ] **Godot 4 receiver** (`figmabridge-engine-godot`)
  C# module (GDExtension or addon) mapping IR → `Control` nodes
  (`HBoxContainer`/`VBoxContainer`, `TextureRect` for images, `Label`
  for text), same wire protocol.
  *Acceptance: FULL_SYNC builds a Control tree; hot reload preserves
  `LineEdit` text and focus; sample scene included.*

- [ ] **Figma Variables → design token export**
  Map Figma Variable collections (colors, numbers, aliases) into
  `IRDesignTokens`, with mode support (light/dark) and token references
  preserved as names rather than resolved values where the engine can
  bind them.
  *Acceptance: documents using Variables export populated `tokens`;
  Unity receiver binds token colors via USS custom properties.*

- [ ] **Font auto-download & atlas generation**
  Daemon detects font families referenced by IR text nodes, downloads
  open-license matches (Google Fonts) or reports proprietary ones, and
  the Unity receiver generates dynamic font assets on arrival.
  *Acceptance: text renders with correct family on a machine without the
  font pre-installed, or a precise actionable warning is emitted.*

- [ ] **Component variants → engine prefab/style mapping**
  Export `componentKey` + `variantProperties` as first-class engine
  concepts (USS class sets in Unity, StyleSets in UMG).
  *Acceptance: switching a variant in Figma toggles the mapped
  prefab/style in-engine without a full rebuild.*

## Later (v2.0) — Ambitious

- [ ] **Animation/timeline export**
  Figma prototype transitions and Smart Animate → engine animation clips
  (Unity Animations, UMG animations, Godot AnimationPlayer).

- [ ] **Bidirectional sync**
  Engine-side edits (annotations, measurements, redlines) flow back as a
  Figma comment layer. Requires a Figma REST API write path and
  conflict-resolution semantics.

- [ ] **Remote daemon mode with auth & TLS**
  Optional `wss://` listener with token auth for remote design reviews.
  Localhost-only remains the default; see SECURITY.md threat model.

- [ ] **KTX2/Basis texture pipeline**
  GPU-compressed asset delivery alongside WebP, with engine-side
  transcoding. The `IRAsset.type` enum already reserves `KTX2`.

- [ ] **Multiplayer design review sessions**
  Multiple engine clients + multiple Figma plugins on one daemon with
  presence, follow-the-designer, and per-client view state.

---

## How to pick up a task

1. Check this file and open issues for a matching item.
2. Open (or comment on) the issue so others know it's claimed — we'll add
   the `[~]` marker here.
3. Read [CONTRIBUTING.md](CONTRIBUTING.md) for branch/commit/PR rules and
   the zero-stub policy.
4. For new engine receivers, read
   [docs/recommendations.md](docs/recommendations.md#for-contributors)
   and [docs/protocol.md](docs/protocol.md) first — the wire contract is
   the hard boundary.
5. When your PR merges, the item gets checked off here with a link to the
   release.
