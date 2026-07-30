# Recommendations

Practical guidance for running FigmaBridge in real projects — for users
integrating it into a design→engine workflow, and for contributors
extending it.

## For users

### Production usage

- **Keep the daemon localhost-bound.** It binds to `127.0.0.1` and has no
  authentication by design (see [SECURITY.md](../SECURITY.md)). Never
  expose port 4300 to a LAN or the internet.
- **One daemon per developer machine**, not a shared team server. The
  patch engine keeps per-document baselines; shared daemons complicate
  state and are untested.
- **Pin the schema version in CI.** Record `schemaVersion` from synced
  documents and fail builds if it drifts from the version your engine
  receiver implements.
- **Put the cache dir on an SSD** (`--cache-dir`). Asset hashing and
  conversion are I/O-bound on large image sets.
- **Unity: one `UIDocument` per Figma frame root.** Don't mix
  FigmaBridge-managed elements with hand-authored UI in the same visual
  tree — the differ owns its subtree and will remove unmatched children.
- **Avoid hot-reload during play-mode input recording or replays** — a
  mid-recording tree sync can shift hit targets.

### Performance tuning

- **Debounce windows**: 150 ms for document changes, 300 ms for
  selection/page changes. Lower values increase extraction frequency;
  on very large pages extraction itself dominates, so raising the
  debounce (in `main.ts`) is the better lever.
- **PATCH beats FULL_SYNC** whenever the daemon holds a baseline — a
  typical single-layer edit produces a patch of a few hundred bytes vs.
  a full tree of hundreds of KB. Force full syncs only for recovery.
- **Texture budget**: the daemon caps payloads at 32 MB and downloads at
  64 MB. Prefer WebP conversion (default on, quality 85 — adjustable in
  `config.ts`) for photographic fills; KTX2 is planned (ROADMAP v2.0).
- **Vector-heavy designs**: vectors ship as inline SVG path strings.
  Extremely complex illustrations inflate every full sync — flatten
  decorative vector groups to images in Figma where possible.

### Design-workflow best practices

- **Use strict auto-layout discipline in Figma.** Absolute-positioned
  children inside auto-layout frames map to engines poorly; prefer pure
  auto-layout trees with explicit sizing modes.
- **Name layers meaningfully and don't rename casually.** Node ids are
  stable, but names surface in the engine tree and in logs; teams debug
  hot reload by name.
- **Avoid `figma.mixed` corner radii and mixed fonts within one text
  node** where you can — the extractor handles them (per-corner values,
  dominant-font fallback), but uniform values produce cleaner engine
  styles.
- **Token hygiene**: define colors/typography as reusable styles (or
  Variables once v1.1 lands) instead of ad-hoc values, so
  `IRDesignTokens` stays a meaningful contract.

### Common pitfalls

| Pitfall | Symptom | Resolution |
|---|---|---|
| Mixed fonts in a text node | Engine shows one family only | Split into separate text nodes per style |
| Font family missing in engine | Fallback font rendering | Add font to `Resources/Fonts/`; check `[FigmaBridge]` warnings |
| `SPACE_BETWEEN` with a single child | Child sticks to start | Expected flex behavior — use `CENTER` if undesired |
| Vector holes filling solid | Winding rule mismatch | Check `windingRule` in `IRVector.fillGeometry`; re-export vector |
| Sync stalls on big pages | Extraction > debounce window | Sync a selected subtree instead of the whole page |
| Images blank after reload | Asset still downloading | Watch daemon logs for ASSET processing; texture swaps in when ready |

## Security recommendations

- Never expose port 4300 beyond localhost; the protocol has no auth/TLS
  by design.
- If you relay IR from untrusted sources, run it through
  `validateIRDocument` (zod) before handing it to any engine receiver —
  the validators are the schema's enforcement point.
- Asset integrity is enforced: the daemon verifies SHA-256 before
  storing, and engines address assets by hash. Do not bypass this with
  raw file paths.
- Remote/team deployments need an authenticated `wss://` front — that's
  a v2.0 roadmap item, not a configuration toggle.

## For contributors

### Adding a new engine receiver

The wire protocol is the only hard boundary. A receiver must:

1. Connect to `ws://127.0.0.1:4300` and send `HELLO` with
   `clientType: "ENGINE"` within 5 seconds (else close code 4001).
2. Handle `FULL_SYNC` (build a complete native tree from `IRDocument`)
   and `PATCH` (apply RFC 6902 ops to the retained document snapshot,
   then reconcile the native tree by node id).
3. Handle `ASSET` (store bytes/hash; resolve textures lazily).
4. Answer `PING` with `PONG`; send `ACK` per processed message; expect
   heartbeat termination after 2 missed pongs.
5. Implement exponential-backoff reconnection
   (`[500, 1000, 2000, 5000, 10000]` ms, ±20% jitter is the reference).

Read [docs/protocol.md](protocol.md) fully before writing code, and use
`FigmaBridgeIR.v1.json` for type codegen rather than re-deriving types by
hand. The Unity receiver (`figmabridge-engine-unity/`) is the reference
implementation — mirror its message dispatch and differ semantics.

### House rules that apply everywhere

- **Zero-stub policy**: no TODOs, no placeholder functions. Ship complete
  code paths or don't ship (CI scans for markers).
- **Lockstep schema changes**: IR changes land in core types, zod
  validators, JSON Schema, plugin vendored types, daemon vendored types,
  and engine POCOs in the same PR (see CONTRIBUTING.md).
- **No new runtime dependencies** without a discussion issue first.
