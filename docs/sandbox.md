# Template logic sandbox

Status: draft. This spec is for [#228](https://github.com/accordproject/template-engine/issues/228).
The engine enforces it when the opt-in `sandbox` option is on (see
[Enforcement on this engine](#enforcement-on-this-engine)). Without it, template logic is
deterministic only by convention.

Template logic must give the same result, byte for byte, on any engine and on replay.
This page lists what template logic may not use, and how an engine shows that it
enforces the list. Each rule has a conformance vector in
[`test/determinism/vectors`](../test/determinism/vectors). The
[Agreement 1.0 draft](https://docs.accordproject.org/agreement-quarter) defines the
vector format and the execution model, and leaves enforcement to this spec.

## The rule

A template handler that uses a denied global ends the execution attempt in a **Fault**.
Here, using a global means calling it, constructing it, or reading a property of it.

The rule covers all template logic code, not only `trigger`:

| Where the global is used | Vector |
| --- | --- |
| In `init` | [`init-date-now`](../test/determinism/vectors/init-date-now.json) |
| At module scope, when the logic is loaded | [`module-date-now`](../test/determinism/vectors/module-date-now.json) |
| In `trigger` | every vector below |

How an engine enforces the rule is its own choice, for example SES compartments or an
embedded interpreter. An engine may remove the binding, so that using it throws a
`ReferenceError`, or replace it with a function that throws. Either way the outcome is
a Fault. What the Fault looks like is not part of this page; until stable Fault kinds
land, a vector expects only `"result": "Fault"`.

**Fail fast.** Template logic cannot recover from a denial. If the logic catches the
error and carries on, the attempt still ends in a Fault. The vector
[`caught-denial`](../test/determinism/vectors/caught-denial.json) covers this case.
This is the default proposed in #228. How it interacts with composed clauses, whose
failures a parent can catch, is still open there.

## Denied globals

### Clocks

Time comes from the host: the `now` argument of `init` and `trigger` today, and
`inputs.now` (`self.now`) in Agreement 1.0. The engine has no clock of its own.

| Global | Vector |
| --- | --- |
| `Date.now()` | [`date-now`](../test/determinism/vectors/date-now.json) |
| `new Date()` | [`date-constructor`](../test/determinism/vectors/date-constructor.json) |
| `Date` with an argument, including parsing | [`date-parse`](../test/determinism/vectors/date-parse.json) |
| `performance.now()` | [`performance-now`](../test/determinism/vectors/performance-now.json) |
| `process.hrtime()` | [`process-hrtime`](../test/determinism/vectors/process-hrtime.json) |
| `dayjs()` | [`dayjs-now`](../test/determinism/vectors/dayjs-now.json) |
| `dayjs(instant).format()` | [`dayjs-format`](../test/determinism/vectors/dayjs-format.json) |
| `Temporal.Now` | [`temporal-now`](../test/determinism/vectors/temporal-now.json) |

All of `Date` is denied, not only the calls that read the clock: its local-time methods
use the host's time zone, and its string parsing is partly implementation-defined. The
stdlib will provide instants and dates with explicit zones. `dayjs` is denied for the
same reasons: `dayjs()` reads the clock, and `format()` uses the host's time zone even
when given a fixed instant. `Temporal.Now` reads the clock and the host's time zone on
runtimes that have `Temporal` (Node 26 and later, current browsers). The rest of
`Temporal` takes explicit instants and zones, so only `Temporal.Now` is denied.

### Randomness

| Global | Vector |
| --- | --- |
| `Math.random()` | [`math-random`](../test/determinism/vectors/math-random.json) |
| `crypto.randomUUID()` | [`crypto-random-uuid`](../test/determinism/vectors/crypto-random-uuid.json) |
| `crypto.getRandomValues()` | [`crypto-get-random-values`](../test/determinism/vectors/crypto-get-random-values.json) |

### Timers

Handlers are synchronous in Agreement 1.0, so nothing may run after the handler returns.

| Global | Vector |
| --- | --- |
| `setTimeout`, `clearTimeout` | [`set-timeout`](../test/determinism/vectors/set-timeout.json) |
| `setInterval`, `clearInterval` | [`set-interval`](../test/determinism/vectors/set-interval.json) |
| `setImmediate`, `clearImmediate` | [`set-immediate`](../test/determinism/vectors/set-immediate.json) |

### Garbage-collector observation

| Global | Vector |
| --- | --- |
| `WeakRef` | [`weak-ref`](../test/determinism/vectors/weak-ref.json) |
| `FinalizationRegistry` | [`finalization-registry`](../test/determinism/vectors/finalization-registry.json) |

### Shared memory

| Global | Vector |
| --- | --- |
| `SharedArrayBuffer` | [`shared-array-buffer`](../test/determinism/vectors/shared-array-buffer.json) |
| `Atomics` | [`atomics`](../test/determinism/vectors/atomics.json) |

### I/O and host access

Facts come from the host in `inputs.facts`; template logic does no I/O of its own.

| Global | Vector |
| --- | --- |
| `fetch` | [`fetch`](../test/determinism/vectors/fetch.json) |
| `XMLHttpRequest` | [`xml-http-request`](../test/determinism/vectors/xml-http-request.json) |
| `process` | [`process-env`](../test/determinism/vectors/process-env.json) |

Dynamic `import()` is I/O too: logic loaded as a module can `await import('node:fs')`
and read the file system. It is syntax, not a global, so removing bindings does not
cover it. See the open questions.

### Implementation-approximated maths

ECMA-262 lets engines approximate these functions, so results can differ in the last
bits from one engine to the next. Any that templates need will come from the stdlib, on
decimals.

| Global | Vector |
| --- | --- |
| `Math.acos` | [`math-acos`](../test/determinism/vectors/math-acos.json) |
| `Math.acosh` | [`math-acosh`](../test/determinism/vectors/math-acosh.json) |
| `Math.asin` | [`math-asin`](../test/determinism/vectors/math-asin.json) |
| `Math.asinh` | [`math-asinh`](../test/determinism/vectors/math-asinh.json) |
| `Math.atan` | [`math-atan`](../test/determinism/vectors/math-atan.json) |
| `Math.atanh` | [`math-atanh`](../test/determinism/vectors/math-atanh.json) |
| `Math.atan2` | [`math-atan2`](../test/determinism/vectors/math-atan2.json) |
| `Math.cbrt` | [`math-cbrt`](../test/determinism/vectors/math-cbrt.json) |
| `Math.cos` | [`math-cos`](../test/determinism/vectors/math-cos.json) |
| `Math.cosh` | [`math-cosh`](../test/determinism/vectors/math-cosh.json) |
| `Math.exp` | [`math-exp`](../test/determinism/vectors/math-exp.json) |
| `Math.expm1` | [`math-expm1`](../test/determinism/vectors/math-expm1.json) |
| `Math.hypot` | [`math-hypot`](../test/determinism/vectors/math-hypot.json) |
| `Math.log` | [`math-log`](../test/determinism/vectors/math-log.json) |
| `Math.log1p` | [`math-log1p`](../test/determinism/vectors/math-log1p.json) |
| `Math.log10` | [`math-log10`](../test/determinism/vectors/math-log10.json) |
| `Math.log2` | [`math-log2`](../test/determinism/vectors/math-log2.json) |
| `Math.pow` | [`math-pow`](../test/determinism/vectors/math-pow.json) |
| `Math.sin` | [`math-sin`](../test/determinism/vectors/math-sin.json) |
| `Math.sinh` | [`math-sinh`](../test/determinism/vectors/math-sinh.json) |
| `Math.tan` | [`math-tan`](../test/determinism/vectors/math-tan.json) |
| `Math.tanh` | [`math-tanh`](../test/determinism/vectors/math-tanh.json) |

The exact `Math` functions stay allowed: `abs`, `ceil`, `clz32`, `floor`, `fround`,
`imul`, `max`, `min`, `round`, `sign`, `sqrt` and `trunc`.

## Controls

These vectors use only what the spec allows. They must give the same result on every
engine, sandboxed or not.

| Case | Expected | Vector |
| --- | --- | --- |
| Arithmetic on template data | Committed | [`control-arithmetic`](../test/determinism/vectors/control-arithmetic.json) |
| Exact `Math` functions | Committed | [`control-math-exact`](../test/determinism/vectors/control-math-exact.json) |
| Time from the host's `now` | Committed | [`control-host-time`](../test/determinism/vectors/control-host-time.json) |
| An error thrown by the logic | Fault | [`control-uncaught-error`](../test/determinism/vectors/control-uncaught-error.json) |

## Vectors

The vectors follow the format in the
[Agreement 1.0 draft](https://docs.accordproject.org/agreement-quarter):

```text
test/determinism/
  archives/<template hash>/   the probe template, stored by its hash
  vectors/<id>.json           { id, semantics, archives, agreement, steps }
  vectors.test.ts             the runner for this engine
```

Step 0 instantiates the agreement (`request` is `null`). Step 1 sends a `ProbeRequest`
naming the probe, and expects `Fault` for a denied global. A vector for `init` names
its probe in the template data instead (`initProbe`), and expects `Fault` at step 0. The template hash is
`sha256` of the canonical JSON (RFC 8785) list of `{ path, sha256 }` for each file in
the archive, sorted by path. The runner checks it, so a change to the probe template
means renaming its directory and updating the vectors.

The vectors share one probe template, whose logic maps each probe name to a single use
of a global. The exception is `module-date-now`, whose template is a copy that also
reads the clock at module scope. The vectors are plain JSON, so another engine can run them with its own
runner.

On this engine the vectors differ from the Agreement 1.0 draft in three ways, because
the 1.0 runtime is not on `main` yet:

- The agreement has no `agreementHash` or `documentHash`.
- A Committed step's `body` gives only the fields that the current
  `init` and `trigger` return (`response` and `state`), and the runner checks only
  those fields.
- The probe logic is a `TemplateLogic` class with async handlers, rather than
  `defineLogic` with synchronous ones.

### Running them

`npm test` runs every vector twice, with the other tests.

- **With the sandbox**, every vector must conform. A step is a Fault when it ends in a
  `SandboxFault` for a denial, or for the logic's own error that the vector provokes.
- **Without the sandbox**, the engine runs logic in the host, so most hostile vectors are
  listed in `KNOWN_GAPS` in the runner. For those, the test passes while the gap remains,
  and fails once the engine conforms, so that the vector can be taken off the list.

Without the sandbox, the runner counts a thrown error as a Fault only when it is the
error the vector provokes (`FAULT_CAUSES` in the runner). That is only the logic's
own error in `control-uncaught-error`. Any other error, such as a misspelt probe name
or a compilation or validation error, fails the test as a harness error instead
of passing for a denial.

Without the sandbox, a vector whose probed global does not exist on the runtime says
nothing about the engine, so it is skipped there: `xml-http-request` on Node, which has no
`XMLHttpRequest`, and `temporal-now` on runtimes without `Temporal`. Where the runtime
has `Temporal`, `temporal-now` is a known gap.

## Enforcement on this engine

`TemplateArchiveProcessor` runs TypeScript logic in a sandbox when it is given the
`sandbox` option:

```ts
const processor = new TemplateArchiveProcessor(template, undefined, undefined, { sandbox: true });
await processor.trigger(data, request, state, now); // throws a SandboxFault on a denial
```

- **Mechanism.** Each `init` and `trigger` runs in a fresh runtime of
  [QuickJS](https://github.com/justjake/quickjs-emscripten) compiled to WASM, with the
  denied globals replaced by stand-ins that record the use and throw. The same
  interpreter runs in Node and in browsers, and the host's own globals are never changed.
  The comparison with SES compartments that led to this choice is on #228.
- **Dependency.** `quickjs-emscripten` is an optional peer dependency, loaded only when
  the option is on, and left out of the browser bundle. A browser build passes
  `sandbox: { loadQuickJS: () => import('quickjs-emscripten') }` so its own bundler
  resolves it.
- **Modules.** The logic module is loaded as a script, with a `require` that gives a
  stand-in for `dayjs` and refuses every other module. TypeScript compiles a dynamic
  `import()` to the same `require`, so dynamic `import()` cannot reach the host either.
  An import the logic never uses is dropped when the module is compiled.
- **Faults.** A sandboxed step that faults throws a `SandboxFault` with a `kind`:
  `DENIED` (with the denied names in `denials`), `LIMIT` or `UNCAUGHT`. These follow the
  proposal in #228, but they are this engine's own until stable Fault kinds land.
- **Limits.** Each step has a deadline (1 s), a heap limit (32 MiB) and a stack limit
  (256 KiB), all configurable through `sandbox.limits`. Going past one is a `LIMIT` Fault.
  The stack limit has to stay below the native stack that the host leaves for WASM, or
  deep recursion overflows the host before QuickJS can stop it.
- **Differences from the host.** QuickJS has no `Intl`, so logic that uses it ends in an
  `UNCAUGHT` Fault, and `toLocaleString` ignores its locale argument
  (`(1234.5).toLocaleString('fr')` gives `1234.5`). The explicit-pattern formatters
  proposed in #228 are the way out. Handlers may still be `async`, but an `await` on
  anything that never resolves is an `UNCAUGHT` Fault.
- **Formulas** in template text and the LLM executor are not sandboxed.

## Lint

In Agreement 1.0, template code keeps to these rules by convention and lint. The engine's
lint is `TemplateArchiveProcessor.lintLogic()` (or `lintLogic(source)` for one file). It
reads the logic's syntax tree and warns, with a line and column, about:

| Rule | Finds |
| --- | --- |
| `denied-global` | a global this page denies, used directly (`Date.now()`, `new Date()`) or through `globalThis`, `window` or `self` |
| `denied-math` | `Math.random` and the implementation-approximated `Math` functions |
| `denied-module` | an import of `dayjs` |
| `dynamic-import` | `import()` |
| `locale-dependent` | `Intl`, `toLocale*` and `localeCompare`, whose output depends on the engine's locale data |

The findings are warnings: a template still runs. A name the file declares itself, such
as a parameter called `process`, isn't a finding, and neither are types (`d: Date`) or
property names. The lint has no type information, so a global reached through an alias
(`const g = globalThis; g.fetch()`) needs the sandbox. Generated model code isn't checked.

Run over cicero-template-library (`89d82ef`), it finds something in all 51 templates
with logic: 113 uses of `Date`, mostly `$timestamp: new Date().toISOString()`, which
the `now` argument replaces, and 6 of `Math.pow`.

## Not covered here

- **Fault shape.** Stable Fault kinds (`UNCAUGHT`, `DENIED`, `INVALID_STATE`, `LIMIT`)
  and the provenance envelope are tracked separately in #228.
- **Resource limits in vectors.** A `LIMIT` Fault is transient and is never recorded,
  so it does not appear in the vectors. The sandbox's own tests cover it.
- **Decimals and locale formatting.** `Intl` and `toLocale*` are linted first, and are
  removed from the sandbox only in a major version.
- **Synchronous handlers.** No vector checks this until the `defineLogic` runtime is
  on `main`.
- **Formulas.** Formulas in template text run code too. This version covers logic
  handlers only.

## Open questions

- The `**` operator is approximated like `Math.pow`, but it is syntax, not a global, so
  a sandbox cannot deny it. Should lint flag it when the exponent is not an integer,
  or should the engine reject it?
- Should `eval` and the `Function` constructor be denied, or only made unable to reach
  denied globals?
- Dynamic `import()` cannot be denied by removing a binding. Should the engine reject
  logic that contains it, or load logic where module resolution always fails? This
  engine's sandbox does the second, through `require`.
- Should a denial that the logic catches always be a Fault, given that a parent clause
  may catch a child's failure (#228)?
