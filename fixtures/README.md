# IR conformance fixtures

Shared test data that every FigmaBridge implementation must agree on. The
TypeScript validators (`figmabridge-core/test/fixtures.test.ts`) and the
Unity C# parser (`figmabridge-engine-unity/Tests~/Conformance`) both run
against these files in CI.

| Directory | Contents | What an implementation must do |
|---|---|---|
| `valid/` | Complete IR documents | Accept them and read every field |
| `invalid/` | `{ "reason", "document" }`: a document with one defect | Reject `document` (validators only) |
| `patch/` | `{ "description", "before", "patch", "after" }` | Applying `patch` to `before` must give `after` |

The files are generated from the core test documents and the demo design:

```bash
npm run fixtures:generate -w figmabridge-core
```

Regenerate and commit them whenever the IR changes.
