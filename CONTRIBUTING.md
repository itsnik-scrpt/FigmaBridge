# Contributing to FigmaBridge

Thanks for your interest in contributing. FigmaBridge is a four-module
monorepo bridging Figma with game engines, and contributions of every size
are welcome — from typo fixes to entire engine receivers.

Please read the [Code of Conduct](CODE_OF_CONDUCT.md) before participating.

## Ways to contribute

- **Bug reports** — use the bug report issue template; include the affected
  module, environment, and minimal reproduction.
- **Engine receivers** — the highest-impact contribution. Unreal UMG and
  Godot 4 receivers are on the [roadmap](ROADMAP.md). See
  [docs/recommendations.md](docs/recommendations.md) for the receiver
  implementation contract.
- **Tests** — the diff engine, validators, and patch engine all need proper
  test suites (see ROADMAP.md "Now" section).
- **Documentation** — corrections, tutorials, translations, diagrams.
- **Design tokens / Figma Variables support** — see ROADMAP.md v1.1 items.

## Development setup

Prerequisites: Node.js ≥ 18, npm ≥ 9, and Unity 2022.3 LTS (only for the
Unity module).

```bash
git clone https://github.com/itsnik-scrpt/FigmaBridge.git
cd FigmaBridge
npm install

# Build everything
npm run build

# Or per module
npm run build -w figmabridge-core
npm run build -w figmabridge-plugin   # produces dist/main.js + dist/ui.html
npm run build -w figmabridge-daemon

# Typecheck without emitting
npx tsc --noEmit -p figmabridge-plugin/tsconfig.json
npx tsc --noEmit -p figmabridge-daemon/tsconfig.json

# Typecheck the test suites
npm run typecheck

# Run all tests (core + daemon)
npm test

# Or per module / in watch mode
npm test -w figmabridge-core          # includes coverage thresholds
npm test -w figmabridge-daemon
npm run test:watch -w figmabridge-daemon
```

The Unity module has no build step — copy
`figmabridge-engine-unity/FigmaBridge/` into a Unity project's `Packages/`
folder and let Unity compile it. Verify in the Console that no errors
appear, then open **Window → FigmaBridge → Receiver**.

## Branch & commit model

- `main` is protected; all changes arrive via pull request.
- Branch naming: `feat/<area>-<slug>`, `fix/<area>-<slug>`,
  `docs/<slug>`. Area is one of `core`, `plugin`, `daemon`, `unity`.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org/):

```
feat(plugin): export Figma Variables as design tokens
fix(daemon): terminate clients missing two consecutive pongs
docs(ir-schema): clarify gradientTransform matrix order
refactor(unity): extract shadow-child builder from style applier
```

Keep PRs focused — one concern per PR. Large features should land as a
series of reviewable PRs rather than one 3,000-line diff.

## Coding standards

### TypeScript (core, plugin, daemon)

- `strict: true` everywhere. No `any` without a one-line justification
  comment; prefer `unknown` + narrowing.
- No runtime dependencies beyond those already declared — ask before adding
  one (the daemon's `sharp` is optional/lazy-required for a reason).
- All I/O errors must be handled: network, filesystem, and parse failures
  degrade gracefully and log through the module's logger.

### C# (Unity module)

- Unity **2022.3 LTS** API baseline. Guard anything newer with
  `#if UNITY_2023_X_OR_NEWER` and provide a fallback.
- Zero external dependencies — the module must compile in a fresh project
  with no NuGet/UPM additions.
- All logging via `UnityEngine.Debug` with the `[FigmaBridge]` prefix.
- No Unity API calls off the main thread — marshal via the receiver's
  `ConcurrentQueue<Action>` pump.

### Zero-stub policy (project-wide rule)

No `TODO:` comments, no `NotImplementedException`, no placeholder
functions. If a feature isn't ready, it doesn't merge. Graceful
degradation (fallback textures, font fallback chains, optional sharp) is
fine — unimplemented code paths are not. CI enforces this with a marker
scan.

### IR schema & protocol changes

The IR (`FigmaBridgeIR.v1.json`) and the wire protocol are contracts
consumed by independent implementations. Any change must:

1. Follow the versioning policy in [docs/ir-schema.md](docs/ir-schema.md)
   (additive changes → minor bump; breaking changes → major bump and
   `FigmaBridgeIR.v2.json`).
2. Update the zod validators, the JSON Schema, the plugin's vendored
   `ir-types.ts`, the daemon's vendored types, and the Unity POCOs in the
   same PR — all four implementations must stay in lockstep.
3. Update `docs/ir-schema.md` and/or `docs/protocol.md`.

## Testing expectations

- **core / daemon**: `npm test` must pass. Add vitest specs for any new
  diff/validator/protocol/routing behavior, next to the existing ones in
  each module's `test/` directory. Core enforces 90% line coverage on
  `src/diff.ts` and `src/validate.ts`. Daemon behavior that crosses the
  wire belongs in `test/daemon.integration.test.ts`, which runs a real
  server on an ephemeral port against mock plugin/engine clients (see
  `test/helpers.ts`); prefer `flush()`/`roundtrip()` over sleeps when
  asserting that something was *not* sent.
- **plugin**: typecheck clean + `node build.js` bundles successfully.
- **unity**: manual checklist — package compiles in an empty 2022.3
  project; receiver connects to a local daemon; a FULL_SYNC builds a tree;
  a Figma edit hot-reloads without losing TextField content.

## Good first issues

Look for issues labeled `good first issue`, or pick an unchecked item from
the "Now (v1.0.x)" section of [ROADMAP.md](ROADMAP.md) and comment on the
corresponding issue (or open one) so work isn't duplicated.
