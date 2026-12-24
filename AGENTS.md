# AGENTS.md

Rules for anyone (human or agent) changing this repo. `CLAUDE.md` points here.

## What this is

`effect-comfy`: a TypeScript client for [ComfyUI](https://github.com/comfyanonymous/ComfyUI),
built on Effect 4 and published to npm as the `effect-comfy` library and `effect-comfy-cli` binary
(`comfy`).

## Stack (pinned exactly in the root package.json)

| Tool                              | Version           | Role                                                          |
| --------------------------------- | ----------------- | ------------------------------------------------------------- |
| `effect`                          | 4.2.0             | Runtime (peer dependency `^4.2.0`)                            |
| `typescript`                      | 7.0.2             | Native compiler (tsgo)                                        |
| `@effect/tsgo`                    | 0.74.4            | Effect language service for TS 7, and Effect rules for oxlint |
| `oxlint` + `oxlint-tsgolint`      | 1.95.0 / 7.0.2009 | Type-aware linting                                            |
| `oxfmt`                           | 0.80.0            | Formatting                                                    |
| `vitest` + `@effect/vitest`       | 5.1.2 / 4.2.0     | Tests                                                         |
| `@effect/doctest`                 | 4.2.0             | Runs the examples in the library's JSDoc as tests             |
| `alchemy` + `@alchemy.run/github` | 2.0.0-beta.88     | Release stack                                                 |
| `oxlint-plugin-effect`            | 0.32.4            | Community Effect lint rules (tests, error handling)           |
| `lefthook`                        | 2.2.4             | Pre-commit gate                                               |
| Bun                               | 1.4.5             | Package manager and script runner                             |

Node: the published packages support Node `>=22.19`. Development uses Bun; tsc, oxlint and vitest
still run on Node underneath, and CI's `check` uses Node 24 (`.nvmrc`) so `npm publish` can use
trusted publishing. CI's `node-22` job runs the tests and `check:dist` on Node 22.19.0, the oldest
the packages support.

## Commands

```sh
bun install            # install + patch the Effect language service + git hook
bun run sources:update # move repos/effect to the pinned effect version (git subtree pull)
bun run typecheck      # tsc -b over every package and the tests (TS 7, patched by @effect/tsgo)
bun run lint           # oxlint (type-aware, Effect rules) + oxfmt --check
bun run fix            # autofix lint + format
bun run test           # vitest, JSDoc examples included (not `bun test`, which is Bun's own runner)
bun run build          # emit each package's dist/ from its src/
bun run check:dist     # pack the published packages, then import and type-check them as a user would
bun run check          # typecheck + lint + test + build + check:dist (CI's gate; the hook runs the first three)
bun run fixtures:update # record a clean ComfyUI in Docker into test/fixtures/comfyui (docs/fixtures.md)
```

`bun install` runs `prepare`, which patches TypeScript and oxlint with the Effect
language service (`effect-tsgo patch --oxlint`) and installs the lefthook pre-commit hook.
Do not bypass the hook with `--no-verify`; fix what it reports.

## Layout

A Bun workspace. Libraries live in `packages/`, composition roots (anything with a `main` that
picks a platform) in `apps/`. Apps depend on packages, never the reverse (a lint rule enforces it).
`docs/repo-layout.md` explains the split.

```
package.json         private workspace root: scripts, pinned dev tools, `workspaces`
tsconfig.base.json   shared compiler options (composite; each project emits to its own dist/)
tsconfig.json        project references: every package, plus tsconfig.tests.json (`tsc -b`)
tsconfig.tests.json  tests, scripts and root config files (no emit)
vitest.config.ts     one vitest project per package or app (each has its own vitest.config.ts),
                     one for examples/, one for the library's JSDoc examples
                     (packages/effect-comfy/vitest.docs.config.ts) and one for scripts/**/*.test.ts
packages/
  effect-comfy/      the library, published to npm as `effect-comfy`
    src/             public modules, one namespace per file (PascalCase, Effect style)
      index.ts       barrel for "effect-comfy": `export * as Module from "./Module.ts"`
      internal/      private implementation, never exported from a barrel
      workflow/      "effect-comfy/workflow": the two workflow formats, node specs, templates
      graph/         "effect-comfy/graph": the typed builder and its code generator
      pool/          "effect-comfy/pool": several ComfyUI servers as one client, in process
      host/          "effect-comfy/host": a pool served over HTTP and WebSocket (MultiHost)
      cli/  mcp/     "effect-comfy/cli", "effect-comfy/mcp": any RpcGroup as commands or tools
      eval/          "effect-comfy/eval": compare prompts, workflows and models (docs/evals.md; not
                     published yet: its entry in `exports` has only the source condition)
      testing/       "effect-comfy/testing": a fake ComfyUI and sample data for tests
    test/            vitest tests, `<Module>.test.ts`, mirroring src/ (`test/workflow/...`)
      recorded/      the library and FakeComfy against recordings of a real ComfyUI
      fixtures/comfyui/<version>/  those recordings (docs/fixtures.md)
apps/
  cli/               the `comfy` binary, published to npm as `effect-comfy-cli`
    src/             main.ts (platform), Cli.ts (the command tree), commands/, internal/
examples/            runnable examples for library users, each tested against FakeComfy (README.md)
docs/                design notes (architecture.md, effect-audit.md, effect-ui-plan.md, evals.md, fixtures.md, repo-layout.md, workflows.md)
scripts/             repo scripts (shell or TS run directly by Node)
  update-sources.sh  updates the repos/effect subtree
  check-dist.ts      `bun run check:dist`: the built packages as npm users get them
  entry-points.ts    which entries of a package's `exports` that check imports
  publish.ts         how `alchemy.run.ts` publishes each package, and in what order
  comfyui/           Dockerfile and compose.yaml: a clean, pinned ComfyUI and headless Chrome
  fixtures/          the recorder behind `bun run fixtures:update`
  docs-pins.test.ts  fails when a doc names a version the package files do not pin
repos/               vendored upstream source (git subtree, read-only)
alchemy.run.ts       release stack (npm publish + GitHub Release)
alchemy.repo.ts      repository settings stack (branch cleanup, ruleset on main, `npm` environment)
```

- A new package is a folder under `packages/` with `package.json`, `tsconfig.json`
  (`extends ../../tsconfig.base.json`, `include: ["src"]`) and `vitest.config.ts`, plus a
  reference in the root `tsconfig.json` and `tsconfig.tests.json`.
- A package's `exports` list the `@effect-comfy/source` condition first, pointing at `src/`, so
  workspace code type-checks against source; npm users get `dist/`.
- Something becomes its own package only when it brings runtime dependencies a library user must
  not be forced to install (a platform, a UI framework). Otherwise it is a module or subpath of an
  existing package, the way `effect/rpc` lives in `effect`.
- A subpath is a folder under `src/` with an `index.ts` barrel and its own entry in `exports`
  (`"./workflow": { "@effect-comfy/source": "./src/workflow/index.ts", ... }`), the way
  `effect/rpc` is `src/rpc/index.ts`. Private code of one subpath lives in its own `internal/`.
  Besides the root's `internal/`, whose pure helpers every subpath may use, `host` is the one
  subpath that reads another's `internal/`: it serves the pool over the network, so it uses
  `pool/internal/` (the dispatcher, the runtime, the scatter reads) rather than a public copy of them.
- Subpaths depend in one direction, and lint enforces it: `workflow` uses nothing above it but
  the root's pure helpers (`internal/nullAsMissing.ts`); `graph` and the root (the client) use `workflow`; `pool` uses the root and `workflow`; `host`
  uses `pool` too; `cli`, `mcp`, `eval` and `testing` sit on top, `cli`, `mcp` and `eval` without `pool` or
  `host`. In `eval`, only `ComfyEval.ts` uses the client and `workflow`, and nothing in
  `src/` imports `eval`. No other code in `src/` imports `testing`, except JSDoc examples: they run as tests, and tests may
  use `effect-comfy/testing`. Apps import a package by its entry points
  (`effect-comfy/workflow`), never by a path into it.
- Relative imports use the `.ts` extension; `tsc` rewrites them to `.js` in `dist/`.
- Each public module carries JSDoc with `@since` and `@category`.
- A module does one job and is easy to delete: adding a feature is a new file plus one line
  in `index.ts`. `docs/repo-layout.md` lists what to delete to remove each optional subpath; keep
  that list true when a subpath gains a user.
- When ComfyUI changes a format the library reads (a saved workflow, `/history`, `/object_info`),
  add a file ComfyUI really exported in the new version as a new sample or fixture, next to the old
  ones, rather than editing an old one. Each format still in use keeps a test that reads it.
  `bun run fixtures:update` records a new version from a clean ComfyUI. Never record from a
  server that holds someone's own prompts, images or workflows (`docs/fixtures.md`).

## Vendored repositories

This project vendors external repositories under @repos/ with `git subtree --squash`.
@repos/effect is pinned to the `effect@<version>` tag matching the root package.json; after bumping
`effect`, run `bun run sources:update` (one squashed commit, clean working tree required).

- Use vendored repositories as read-only reference material when working with related libraries.
- Prefer examples and patterns from the vendored source over generated guesses or web search
  results.
- Do not edit files under @repos/ unless explicitly asked.
- Do not import from @repos/; code keeps importing from normal package dependencies.

`docs/effect-audit.md` records, for every module Effect exports, whether this repo uses it and why
not; update its line when you adopt or drop a module.

When writing Effect code, always read @repos/effect/LLMS.md first, then inspect @repos/effect/
for idiomatic usage, tests, module structure and API design. Treat it as the source of truth for
Effect patterns. Effect 4 lives in `Effect-TS/effect`; `effect-smol` is archived.

## Effect conventions

- Services: `class X extends Context.Service<X, Shape>()("effect-comfy/X")`, with layers as
  module-level `layer` constructors. Configure behaviour by which layer is provided, not by
  string flags.
- Errors: `Schema.TaggedError` classes; handle with `Effect.catchTag`. No `throw`, no `try/catch`
  inside `Effect.gen`.
- Parse every external input (HTTP, WebSocket, JSON) with `Schema`; no type assertions.
- Use Effect's `HttpClient` (`effect/http`), `Clock`, `Random` and `Console`, never the globals
  (`fetch`, `Date`, `Math.random`, `console`, timers). The lint rules enforce this.
- Tests use `it.effect` / `layer(...)` from `@effect/vitest`. Running an Effect by hand
  (`Effect.runPromise`, `ManagedRuntime.make`) in a test is a lint error.
- The owner approved every unstable and experimental API, so `.oxlintrc.json` turns off
  `effecttsgo/unstable-api-usage` and `effecttsgo/experimental-api-usage`. Any module marked
  `@stability unstable` or `@stability experimental` may be used without asking.

### Design patterns

Patterns from Harry Solovay's talk "Advanced Effect Design Patterns" (Effect Miami 3,
<https://www.youtube.com/watch?v=_tSGby_q890>) that apply to a client library. These come from
secondhand notes on the talk, not its transcript; check the talk before treating them as settled.

- **Configure with layers.** Callers pick behaviour by providing a `Layer` (e.g. a ComfyUI
  server, a mock server), not by passing implementation names.
- **Optional services.** Code that can work without a service reads it with
  `Effect.serviceOption`, so the provided layers are the configuration.
- **Errors that describe themselves.** Every failure a caller can cause is a tagged error that
  carries what the caller needs to act on it.

## Comments and examples

- A comment says what the code cannot: why it is so, what ComfyUI or the editor does, what an
  edge case gives. Do not write one that repeats a declaration's name and type in words; name the
  declaration better, or label a tuple's elements (`readonly [name: string, value: unknown]`).
- Public functions carry examples the way Effect's do: a `**Example** (What it shows)` heading over
  a fence marked `ts import.meta.vitest`, importing effect-comfy by its entry points. Each fence is a
  test (`@effect/doctest`, in the `effect-comfy:docs` project), and a trailing `// => value`
  asserts the expression before it. Lint does not read examples, so, like Effect's own, they run
  effects directly (`Effect.runSync`, `await Effect.runPromise`) and may use plain globals.
  Examples run but are not type-checked, so keep them short.
  As in Effect, models, schemas, errors and layers rarely need one.

## Lint and type rules

- Effect rules run in oxlint through the `effecttsgo` plugin, using `@effect/tsgo`'s
  `recommended` and `effect-native` presets (the latter flags globals and natives that have an
  Effect equivalent: `fetch`, `Date`, `console`, `JSON`, `node:*` imports, `process.env`, ...).
  The community plugin [`oxlint-plugin-effect`](https://github.com/cevr/effect-oxlint) adds a
  hand-picked set of its rules (`effect/*` in `.oxlintrc.json`): no `Effect.run*` or
  `ManagedRuntime.make` in tests, no mocks, fixed waits or lifecycle hooks in tests, no
  `throw`/`try`/silent catch-alls, no module-level mutable state, no unbounded concurrency or
  retry, no `Effect.Do`/`Effect.bind` and no directly nested `Effect.gen`, no `typeof` where a
  `Predicate` guard does it, no `new Error` except straight into `Effect.die`, `Cause.die` or
  `Exit.die`, a `forceKillAfter` on every child process, a fiber forked once and joined rather than
  `Effect.cached`, and the others `.oxlintrc.json` lists. Its full preset is stricter (no comments, no ternaries); add more
  rules one at a time. `noPositionalLogArguments` stays off: Effect attaches a `Cause` passed after
  the message to the log entry, as Effect's own code does with `Effect.logWarning("...", cause)`.
- The repo's own rules live in `scripts/lint/plugin.ts`, tested in `scripts/lint/plugin.test.ts`.
  `effect-comfy/no-point-free` asks for a lambda, `Effect.map((x) => f(x))`, wherever a known
  function would be passed point-free, `Effect.map(f)`, and forbids `flow`: a function passed
  point-free gets every argument the caller passes and loses its generics. The arguments of
  `pipe` and `.pipe` stay point-free. A call of one of Effect's functions is a function when its
  overloads in effect's published `.d.ts` say so: a dual called data-last
  (`Array.map(xs, String.split(","))` asks for `(s) => String.split(s, ",")`) or a curried one
  (`String.toLocaleLowerCase("tr")`). So are the members of a `Schema.TaggedUnion` or `Data.taggedEnum`
  value, or of a pipe whose last step is `Schema.toTaggedUnion(tag)` (on one line or, as oxfmt
  writes a long pipe, over several), that are functions, read through any chain of members:
  `ComfySchema.RunEvent.guards.Started` asks for `(event) => ComfySchema.RunEvent.guards.Started(event)`,
  which keeps the narrowing, and `Problem.match({...})` gives a function. The repo's own modules are
  read too, through `export { ... }` lists and `export *`: an export declared as a function, or made
  by a call of Effect's that gives one (`Schema.decodeUnknownResult(X)`, `Effect.fn(...)(...)`), is a
  function. An Effect module imported by its own path (`effect/http/HttpServerRequest`) is read as
  one imported from its entry point is. Without types the rule still cannot see every function
  (what another library's call returns, say), so write lambdas whether or not it complains.
  `effect-comfy/data-first` asks for a dual of Effect's called data-last and applied at once,
  `String.endsWith(".png")(name)`, to be called data-first, `String.endsWith(name, ".png")`, which
  `bun run fix` writes. It knows a dual by the same overloads: one that takes the arguments given,
  its first not named `self`, gives back a function, and one that takes one more, the first named
  `self`, gives back the result. A curried function with no data-first form
  (`String.normalize("NFC")(s)`, `Schema.decodeUnknownSync(schema)(input)`) is left alone, and so
  are `Layer.effect(tag)(effect)`, whose other form takes the tag first too, and
  `Semaphore.withPermit(lock)(effect)`, whose two forms both take the semaphore first. Moving the
  data first evaluates it before the other arguments, so the fix is left to you when one side does
  something as it is evaluated (a call, `yield*`, an assignment, or reading a member, which can run
  a getter) and the other is not stable. Stable means literals, functions, a `const`, a parameter
  never assigned, a namespace import, and an import whose export the plugin sees is a `const` or a
  function (in effect's `.d.ts` or a file of this repo); a template, a sign (`-n`) or a computed
  key counts only when it holds literals alone, since turning a name into a string or a number
  calls its `toString` or `valueOf`. A `let`, a member (`options.limit`) and any other import,
  which its module can assign, are not.
  `effect-comfy/record-get` (in the `src/` of packages and apps) asks for `Record.get` where
  `record[key]`, with a key from data, is followed by `??`, `||` or `?.`, and for a `Record.has`
  check before it is assigned with `??=` or `||=`: on a plain object it also finds
  `Object.prototype`'s keys, so a caller's `"toString"` reads a function, and `??=` keeps that
  function and sets nothing. A cast, a `!` or an optional step before the key (`record?.[key]`)
  does not hide the lookup. Read an array by a variable index with `Array.get` too; without types
  the rule cannot tell the two apart. Nor can it see a read stored first and used later
  (`const value = inputs[name]`), so read any key from data with `Record.get`.
  `effect-comfy/no-invisible-characters` asks for the `\u` escape of any character Unicode calls
  default-ignorable (zero-width and direction-changing characters, fillers such as U+3164,
  variation selectors) typed raw anywhere in the source, so an emoji built with U+FE0F or a
  zero-width joiner is written with escapes too. It reads the set from
  `packages/effect-comfy/src/internal/invisible.ts`, which `NodeCodegen` escapes with, so a
  generated module passes it.
  `effect-comfy/well-formed` asks for `String.isWellFormed` and `String.toWellFormed` where a
  regex literal or `new RegExp(...)` uses `\p{Surrogate}` (or `\p{Cs}`, `\p{gc=Cs}`, ...) to find
  lone surrogates: Effect's `String` already does that.
  `effect-comfy/search-params` (same scope) asks for `UrlParams.getFirst` (or `getAll`) to read
  a request's query, never `HttpServerRequest.ParsedSearchParams` or `searchParamsFromURL`: they
  give a repeated parameter as an array, which a read expecting a string takes for absent, where
  aiohttp's `query.get` reads the first value.
- Call a dual API data-first for one operation, `Effect.map(effect, f)`, and data-last inside
  `pipe` (`effect-comfy/data-first` reports one called data-last and applied at once). Most
  `effect` `String` functions are dual; the curried-only ones (`normalize`,
  `toLocaleLowerCase`, `toLocaleUpperCase`) are always data-last.
  The tsconfig plugin has
  `"diagnostics": false` so the same findings are not reported twice; the editor shows them through
  the oxlint extension.
- Lint warnings fail the gate (`--deny-warnings`). To silence one occurrence, use
  `// oxlint-disable-next-line <rule> -- <reason>`; never loosen `.oxlintrc.json` or
  `tsconfig.base.json` to get a change through without the owner agreeing.
- Every suppression carries a reason, and `docs/suppressions.md` lists them all.
  `bun run lint` fails on a suppression without a reason, one that no longer
  suppresses anything, or a stale list; `bun run fix` rewrites the list. It should only shrink.
- When a bad pattern shows up twice, add a lint rule for it before cleaning it up.

## Releasing

1. Bump the version in a PR:
   `npm version <patch|minor|major> --no-git-tag-version --workspace packages/effect-comfy --workspace apps/cli`.
   Published packages share one version; bump them together. Set the same version in
   `apps/cli/src/internal/version.ts`, which `comfy --version` prints; a test fails until you do.
2. After it merges, run the **Release** workflow (Actions → Release → Run workflow).
   It runs `bun run check`, then `alchemy.run.ts`: every workspace package that is not `private` is
   packed with `bun pm pack` (which turns `workspace:*` into real versions) and published with
   `npm publish` (skipped if npm already has that version), each after the packages it depends
   on (`scripts/publish.ts`), then the `v<version>` tag (the `effect-comfy` version) and GitHub
   Release with generated notes.
3. `bun run release:plan` previews the stack locally without changing anything.

npm auth is trusted publishing (OIDC), so there is no npm token in the repo or its secrets. Each
published package needs its own trusted publisher on npmjs.com, which only the owner can set up.
npm only accepts a trusted publisher for a package that already exists, so a package's first
version is published by hand from the owner's npm login. Making another app public (dropping
`"private": true`) also means adding it to the root `build` script, which builds `packages/*` and
`apps/cli`.
Alchemy is in beta; pin it exactly and read its changelog before bumping.

### Repository settings

`alchemy.repo.ts` holds the GitHub settings the release relies on: merged branches are deleted, the
default branch requires CI's `check` and `node-22` jobs and refuses force pushes and deletion, and the `npm`
environment waits for the owner's approval and only runs from `main`. Change a setting there, not in
the GitHub UI. The owner applies it from their machine, since a workflow token cannot change
repository settings:

```sh
GITHUB_TOKEN=$(gh auth token) bun run repo:plan    # preview
GITHUB_TOKEN=$(gh auth token) bun run repo:drift   # detect out-of-band GitHub UI drift
GITHUB_TOKEN=$(gh auth token) bun run repo:deploy  # apply
```
