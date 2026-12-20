# Template engine, next major release (prototype)

A working prototype of the next major release of the Accord Project template
engine, built from the Agreement 1.0 draft. It is a **draft**: the package is
private, nothing here is published, and the `@1.0.0` base models and the API
can still change.

## What it does

- **An agreement** holds documents, and a document can be built from clauses.
  Each document and clause is a template archive, named by the hash of its
  contents.
- **`trigger(agreement, state, request, inputs)`** is a pure, synchronous
  function. It returns `Committed`, `Rejection` or `Fault`. Time, the caller
  and the facts a template reads all arrive in `inputs`, so any run can be
  replayed.
- **Logic** is `defineLogic().init().on().provide().onOutcome()`. A clause call
  that declines is a savepoint: its writes are discarded and its parent goes on.
- **Effects** ask the host to do something, and their outcomes come back as
  requests. Timers do too.
- **Slots** take a template, or an interface that any template can implement.
- **Facts** are values a template reads but does not own. They come from the
  nearest ancestor that provides them, or else from the host.

## Layout

| Path | What it holds |
| --- | --- |
| `src/engine/` | The engine. `index.ts` is the public API. `testing.ts` is a test host with in-memory records, and `trust.ts` verifies passkeys and signed statements |
| `src/stdlib/` | Exact money arithmetic, hashing, bytes and calendar helpers |
| `src/generated/` | Types generated from `models/` (`npm run compile`) |
| `src/tooling/` | The types generator, for any repository of templates. The conformance runner and the runtime-text lint in `scripts/` also take another repository's folders |
| `models/accordproject/` | The base models. Money and crypto (content hashes) are the published Accord Project models; agreement, runtime, template, template data and party are drafts |
| `models/assurance/` | A draft extension package: what the trust layer attests |
| `samples/` | The copyright licence agreement (a licence with a late payment clause, and a schedule) and its late payment clause. Adapted from the Accord Project template library |
| `conformance/` | Vectors and primitive suites another engine can run, with the archives they use |
| `test/` | Engine tests |

## Running it

```sh
npm install
npm run typecheck
npm test                # engine tests, and the licence sample's own
npm run conformance     # session vectors and primitive suites
npm run compile         # regenerate types after a model change
npm run record          # re-record the recorded vectors, then review the diff
```

Run these from this folder. It is not part of the `@accordproject/template-engine`
package, and the repository's lint, Jest and CI leave it out.

## Known limits

- **No sandbox.** Logic runs in the host's process. Only load templates you trust.
- **English month names.** Drafting has no locale yet.
- **"Decision N"** in comments cites design notes that are not in this repository.
  Each comment states the rule it relies on.

## Known changes to come

- **Function signatures.** `@Returns`, `@Declines` and `@Emits` take one type
  each, as proposed in
  [accordproject/concerto#1737](https://github.com/accordproject/concerto/issues/1737),
  which is still open. They are planned to move out of the runtime namespace.
- **Base models.** `PartyRef` and `TemplateReference` have the shapes proposed
  in [accordproject/models#200](https://github.com/accordproject/models/pull/200),
  which is not published yet. The agreement and runtime models are drafts.
  Here `agreementHash` is still required in `AgreementState` and `Instantiated`;
  models#200 now makes it optional.
- **Hashes.** Hashes in modelled values are the published `ContentHash`, but
  the engine supports only SHA-256, written as lowercase hex.
