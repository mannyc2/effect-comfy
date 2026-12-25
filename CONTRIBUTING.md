# Contributing

The rules for changing the code are in [AGENTS.md](./AGENTS.md), for people and coding agents alike.
This page has the setup, the tools, and how to release.

## Setup and commands

```sh
bun install             # install + patch the Effect language service + git hook
bun run typecheck       # tsc -b over every package and the tests (TS 7, patched by @effect/tsgo)
bun run lint            # oxlint (type-aware, Effect rules) + oxfmt --check
bun run fix             # autofix lint + format
bun run test            # vitest, JSDoc examples included (not `bun test`, which is Bun's own runner)
bun run build           # emit each package's dist/ from its src/
bun run check:dist      # pack the published packages, then import and type-check them as a user would
bun run check           # typecheck + lint + test + build + check:dist (CI's gate; the hook runs the first three)
bun run fake-comfy      # a fake ComfyUI on a free port, to run the CLI and the examples against
bun run sources:update  # move repos/effect to the pinned effect version (git subtree pull)
bun run fixtures:update # record a clean ComfyUI in Docker into test/fixtures/comfyui (docs/fixtures.md)
```

`bun install` runs `prepare`, which patches TypeScript and oxlint with the Effect language service
(`effect-tsgo patch --oxlint`) and installs the lefthook pre-commit hook.

After bumping `effect`, run `bun run sources:update` with a clean working tree. It adds one squashed
commit that moves `repos/effect` to the matching `effect@<version>` tag.

## Stack (pinned exactly in the root package.json)

| Tool                              | Version              | Role                                                          |
| --------------------------------- | -------------------- | ------------------------------------------------------------- |
| `effect`                          | 4.2.0                | Runtime (peer dependency `^4.2.0`)                            |
| `typescript`                      | 7.0.2                | Native compiler (tsgo)                                        |
| `typescript-7.1`                  | npm:typescript@7.1.2 | The live types' tests, until `typescript` is 7.1 itself       |
| `@effect/tsgo`                    | 0.74.4               | Effect language service for TS 7, and Effect rules for oxlint |
| `oxlint` + `oxlint-tsgolint`      | 1.95.0 / 7.0.2009    | Type-aware linting                                            |
| `oxfmt`                           | 0.80.0               | Formatting                                                    |
| `vitest` + `@effect/vitest`       | 5.1.2 / 4.2.0        | Tests                                                         |
| `@effect/doctest`                 | 4.2.0                | Runs the examples in the library's JSDoc as tests             |
| `alchemy` + `@alchemy.run/github` | 2.0.0-beta.88        | Release stack                                                 |
| `oxlint-plugin-effect`            | 0.32.4               | Community Effect lint rules (tests, error handling)           |
| `effect-oxlint`                   | 0.5.1                | What the repo's own lint rules are written with               |
| `oxc-parser`                      | 0.164.0              | What those rules and the suppression list read files with     |
| `lefthook`                        | 2.2.4                | Pre-commit gate                                               |
| Bun                               | 1.4.5                | Package manager and script runner                             |

Node: the published packages support Node `>=22.19`. Development uses Bun; tsc, oxlint and vitest
still run on Node underneath, and CI's `check` uses Node 24 (`.nvmrc`) so `npm publish` can use
trusted publishing. CI's `node-22` job runs the tests and `check:dist` on Node 22.19.0, the oldest
the packages support.

Alchemy is in beta; pin it exactly and read its changelog before bumping.

## Where the lint rules come from

- **`effecttsgo/*`**: `@effect/tsgo`'s `recommended` and `effect-native` presets. The second flags
  globals and natives that have an Effect equivalent (`fetch`, `Date`, `console`, `JSON`, `node:*`
  imports, `process.env`). The tsconfig plugin has `"diagnostics": false` so the same findings are not
  reported twice; the editor shows them through the oxlint extension.
- **`effect/*`**: a hand-picked set from [`oxlint-plugin-effect`](https://github.com/cevr/effect-oxlint).
  Its full preset is stricter (no comments, no ternaries), so add its rules one at a time.
  `noPositionalLogArguments` stays off: Effect attaches a `Cause` passed after the message to the log
  entry, as Effect's own code does with `Effect.logWarning("...", cause)`.
- **`effect-comfy/*`**: the repo's own, one file per rule in `scripts/lint/rules/`, which explains it.
  `no-invisible-characters` reads its set of characters from
  `packages/effect-comfy/src/internal/invisible.ts`, which `NodeCodegen` escapes with, so a generated
  module passes the rule.

The repo's own rules are written with [`effect-oxlint`](https://github.com/mpsuesser/effect-oxlint) on
npm. The repository of `oxlint-plugin-effect` has the same name, but is another project.

To add a rule, write its file, add its line to `scripts/lint/plugin.ts`, its cases to
`scripts/lint/plugin.test.ts`, which run through oxlint's own `RuleTester`, and its entry to
`.oxlintrc.json`.

- When what is wrong is wrong wherever it is written, `forbid` (`scripts/lint/forbid.ts`) makes the
  rule from a message and selectors, as in `well-formed`.
- When it depends on what a name is imported from, read `bindings.ts`, as `search-params` does, or
  `callees.ts` to know what a call gives back, as `no-point-free` does. `effect-oxlint`'s `Rule.ban...`
  helpers and `AST` matchers compare names only, so they take a local `Effect` for Effect's.
- Return a visitor built with `Visitor.on` and `Visitor.merge`. The object literal that the package's
  README returns does not type-check under `exactOptionalPropertyTypes`.

## Releasing

Published packages share one version, so bump them together.

1. Bump the version in a PR. Set it in `packages/effect-comfy/package.json`, `apps/cli/package.json` and
   `apps/cli/src/internal/version.ts` (which `comfy --version` prints; a test fails until it matches),
   then run `bun install` with the pinned Bun so `bun.lock` follows. List the breaking changes since the
   last release in the PR's description.
2. After it merges and CI is green on `main`, run the **Release** workflow (Actions → Release → Run
   workflow). It waits for the owner's approval, runs `bun run check`, then `alchemy.run.ts`: every
   workspace package that is not `private` is packed with `bun pm pack` (which turns `workspace:*` into
   real versions) and published with `npm publish` (skipped if npm already has that version), each after
   the packages it depends on (`scripts/publish.ts`), then the `v<version>` tag (the `effect-comfy`
   version) and GitHub Release with generated notes.
3. Wait for npm to show the new version. It took 3 to 5 minutes for 0.0.4, with a 404 until then. Then
   install both packages from npm into an empty folder and run `comfy --version`.
4. Add the breaking changes to the GitHub release. Its generated notes list only the titles of the
   merged PRs.

`bun run release:plan` previews the release stack locally without changing anything.

npm auth is trusted publishing (OIDC), so there is no npm token in the repo or its secrets. Each
published package needs its own trusted publisher on npmjs.com, which only the owner can set up.
npm only accepts a trusted publisher for a package that already exists, so a package's first
version is published by hand from the owner's npm login. Making another app public (dropping
`"private": true`) also means adding it to the root `build` script, which builds `packages/*` and
`apps/cli`.

### Repository settings

`alchemy.repo.ts` holds the GitHub settings the release relies on: merged branches are deleted, the
default branch requires CI's `check` and `node-22` jobs and refuses force pushes and deletion, and the
`npm` environment waits for the owner's approval and only runs from `main`. Change a setting there, not
in the GitHub UI. The owner applies it from their machine, since a workflow token cannot change
repository settings:

```sh
GITHUB_TOKEN=$(gh auth token) bun run repo:plan    # preview
GITHUB_TOKEN=$(gh auth token) bun run repo:drift   # detect out-of-band GitHub UI drift
GITHUB_TOKEN=$(gh auth token) bun run repo:deploy  # apply
```
