# AGENTS.md

What you can't tell from the code, for anyone (human or agent) changing this repo. `CLAUDE.md`
imports it. `CONTRIBUTING.md` has the setup, the pinned tools and how to release.

`effect-comfy` is a TypeScript client for [ComfyUI](https://github.com/comfyanonymous/ComfyUI), built
on Effect 4 and published to npm as the `effect-comfy` library and the `effect-comfy-cli` binary
(`comfy`).

## Checking a change

```sh
bun run test <path>                 # the tests in a file or folder (not `bun test`, Bun's own runner)
bunx vitest related --run <files>   # every test that depends on these source files
bun run fix                         # fix lint and formatting
bun run check                       # what CI's `check` job runs: typecheck, lint, tests, build, check:dist
```

- While you work, run the tests for what you changed, and `bun run check` once at the end. The commit
  hook runs typecheck, lint and every test, so running them yourself just before a commit does the same
  work twice.
- To see a change really run, `bun run fake-comfy` serves a fake ComfyUI for the CLI and the examples.
  `.claude/skills/verify/SKILL.md` has the steps.
- Don't commit with `--no-verify`. CI runs the same checks on the pull request, so a failure you skip
  comes back later, further from its cause.
- Don't throw away uncommitted changes (`git reset --hard`, `git checkout -- .`, `git restore`,
  `git clean`). Several agents can share a checkout, so they may not be yours, and git can't bring them
  back. Set your own aside with `git stash push <files>`, and bring them back with
  `git stash apply <hash>`, never `pop`: all worktrees share one stash list, so the newest entry may be
  another agent's.

## Layout

`docs/repo-layout.md` has the map, what may import what, how to add a package or a subpath, and what
to delete to remove one. Lint enforces the imports. Nothing checks the removal lists, so update them
when a subpath gains a user.

- Something becomes its own package only when it brings runtime dependencies a library user must not
  be forced to install (a platform, a UI framework). Otherwise it is a module or a subpath of an
  existing package, the way `effect/rpc` lives in `effect`. Dependencies that need no platform can be
  optional peers of one subpath: only `effect-comfy/draw` imports effect-diagram and resvg.
- A module does one job and is easy to delete: a feature is a new file plus one line in `index.ts`.
- Every public export carries JSDoc with `@since` and `@category`. Nothing checks this either.

## ComfyUI's formats

- When ComfyUI changes a format the library reads (a saved workflow, `/history`, `/object_info`), add
  a file it really exported in the new version next to the old ones, and keep a test for each format
  still in use. People keep workflows from old versions, so editing an old sample drops the only test
  that still reads theirs.
- ComfyUI's frontend is GPL-3.0 and this library is MIT, so copy no code, icon, stylesheet or theme file
  from it. Measure the running editor, or work out from its code what it does (`docs/drawing.md`).
- Record fixtures only from a clean ComfyUI (`bun run fixtures:update`, `docs/fixtures.md`). This repo
  is public, and a recording of a server someone uses would publish their prompts, images and
  workflows.

## Effect

- Before you write Effect code, read `repos/effect/LLMS.md`, then open the guide, example or source it
  points to. `repos/effect` is Effect's source at the version we pin, and Effect 4's API differs from
  Effect 3's, which is what most examples online show. Upstream it is `Effect-TS/effect`; `effect-smol`
  is archived.
- Layers are module-level constants (`export const layer`), not static members of the service class as
  in that guide's example.
- `repos/` is a git subtree, so only `bun run sources:update` changes it: an edit there gets in the
  way of the next update. Import from the `effect` package, never from `repos/`. Typecheck refuses
  that, and leaves build files behind in `repos/`.
- When you adopt or drop an Effect module, update its line in `docs/effect-audit.md`, which says which
  ones we use and why not the others.
- The owner approved Effect's unstable and experimental APIs, so use them without asking.
- Callers choose behaviour by the `Layer` they provide (a server, a fake), not by an option that names
  an implementation. Read a service that may be missing with `Effect.serviceOption`. But what a single layer
  uses, such as the router of a pool, is an option of that layer: provided in the wrong place it would do
  nothing and say nothing.
- Every failure a caller can cause is a `Schema.TaggedError` that carries what they need to act on it.
- Parse everything from outside (HTTP, WebSocket, JSON) with `Schema`, with no type assertions.
- For one operation, call a dual API data-first, `Effect.map(effect, (x) => f(x))`. Inside `pipe`, call
  it data-last.

## Lint

Most conventions here are lint rules, and their messages say what to do. The repo's own are in
`scripts/lint/rules/`, each in a file that explains it. Those see no types, so two of them need your
attention even when they are silent:

- Write `Effect.map((x) => f(x))`, not `Effect.map(f)`. Passed as it is, `f` gets every argument the
  caller gives and loses its generics.
- Read a record or an array by a key that comes from data with `Record.get` or `Array.get`, also when
  you store the value first (`const value = inputs[name]`). On a plain object, `record[key]` also finds
  `Object.prototype`'s keys, so a caller's `"toString"` reads a function.

When lint is wrong or in the way:

- Silence one finding with `// oxlint-disable-next-line <rule> -- <reason>`. `bun run fix` then adds it
  to `docs/suppressions.md`, a list that should only shrink.
- Ask the owner before you loosen `.oxlintrc.json` or `tsconfig.base.json` to get a change through. That
  switches the check off for all code, not only for yours.
- When a bad pattern shows up twice, add a lint rule before you clean it up, so it can't come back.

## Comments and examples

- A comment says what the code cannot: why it is so, what ComfyUI or the editor does, what an edge case
  gives. Instead of repeating a declaration's name and type in words, name it better, or label a
  tuple's elements (`readonly [name: string, value: unknown]`).
- Public functions carry examples the way Effect's do: a `**Example** (What it shows)` heading over a
  fence marked `ts import.meta.vitest`, importing effect-comfy by its entry points. Each fence runs as a
  test, and a trailing `// => value` asserts the expression before it. Keep them short, since they run
  but are not type-checked. They run effects directly (`Effect.runSync`, `await Effect.runPromise`) and
  may use plain globals. Models, schemas, errors and layers rarely need one.

## Releasing

Release only when the owner asks, following `CONTRIBUTING.md`. A version published to npm can't be
replaced.
