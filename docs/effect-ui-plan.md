# Plan: building effect-comfy's apps with Effect UI

Status: **multi-host spike built and passing** (Web/SSR + OpenTUI + Native Fabric sharing one
`ConsoleMonitorLogic` in `packages/console-data`). Read with [architecture.md](architecture.md),
which defines the RPC contract (`ComfyRpcs`) this builds on.

Sources: built-in `effect/ui*` modules shipped in `effect@4.2.0` plus npm `@effect/ui-opentui@4.2.0`
and `@effect/ui-native@4.2.0`, verified against TypeScript 7 (`tsc -b`), `oxlint --type-aware`, and
Vitest across Node 22/24.

## What Effect UI gives us

- **Components** are Elm Architecture programs: a `Schema` for props, Model, messages and events,
  and pure `init`, `update` and `view`. Side effects are `Command`s and `Subscription`s that the
  runtime runs. Services come from `Layer`s.
- **Data** comes from `Query`, in `effect/ui` itself, with a cache keyed by args:
  - `Query.Service` declares `args`, `success` and `error` schemas plus `staleTime`, and gets its
    fetcher from `toLayer`. Components list the queries they show by name and read results as
    `AsyncResult` (from `effect/reactivity`), never copying them into the Model.
  - `Query.StreamService` takes a `Stream` instead. Every watcher of an entry shares one open
    stream, and **each element replaces the entry's value**.
  - `Command.Service` is the mutation side: `args`, `success`, `error`, a `mode` (`concurrent`,
    `switch`, `queue`), and what the run does to the cache (`invalidates` by query, entry or
    `Query.Tag`, optimistic `patch`es, `writes`). Commands can stream (`stream: true`), sending a
    message per element to the component that issued them. A run is owned by the component
    instance that issued it and ends when that instance unmounts.
  - Queries and Commands also speak Effect's `Reactivity` keys (`reactivityKeys`,
    `Reactivity.mutation`), the same keys `AtomRpc` uses. Any app or test running a query with
    `reactivityKeys` must provide `Reactivity.layer` alongside its query cache (`TestHost` and
    `ssr` fail fast with `ReactivityMissing` otherwise). `UiAtom.share` reads and writes an effect
    `Atom` as shared state.
- **Hosts:** `effect/ui/html` renders to the DOM, to server HTML (`effect/ui/html/HtmlServerHttp`'s
  `layerHttp` serves pages through `HttpRouter`, with hydration and prerendering through a Vite
  plugin) and to an in-memory test host. `@effect/ui-opentui` renders to a terminal (Bun 1.3.14+,
  or Node 26.4+ with `--experimental-ffi`; FFI-free `OpenTuiPlay` tests run on Node 22.19+).
  `@effect/ui-native` renders Fabric native views without React for iOS, Android, and macOS
  (`react-native-macos`, shipping `macos/*.mm` and `EffectUINative.podspec`).
- **One shared UI logic, thin per-host views.** `Component.define(...).logic(...)` separates model,
  intent messages, queries, commands, restore rules, and `Head.title` into a host-agnostic module
  with zero host imports (enforced by `.oxlintrc.json` on `packages/console-data/src/**`). Each host
  supplies only a view and host-only gestures/commands (`Html.component(Logic)`,
  `OpenTui.component(Logic, { message })`, `Native.component(Logic)`).
- **Tests:** `Story`, `Scene`, `HtmlScene`, `ssr`, `OpenTuiPlay`, and `Play` + `TestDevice` run in
  Vitest with `@effect/vitest`, and queries and commands are faked by name (`s.resolve(...)`,
  `loaded("name", value)`, `SystemStats.toLayer(...)`).
- **DevTools:** a message log with time travel, and an MCP server so an agent can inspect a
  running app (and, if allowed, send it messages).
- **Packaging:** MIT licensed. Core UI (`effect/ui`, `effect/ui/html`, `effect/ui/testing`,
  `effect/ui/html/testing`, `effect/ui/kit`) ships inside `effect@4.2.0`; host adapters
  `@effect/ui-opentui@4.2.0` and `@effect/ui-native@4.2.0` are published on npm with no
  `pkg.pr.new` snapshots or root `overrides`. It needs `strict` and `exactOptionalPropertyTypes`,
  which our `tsconfig.base.json` already sets.
- **No RPC integration yet.** Nothing in the UI package imports `effect/rpc`. Every query and
  command calls `ComfyClient`, so the provided layer selects direct ComfyUI (`ComfyClient.layer` /
  `layerFromConnection`) vs remote host (`ComfyClient.layerRemote`).

## Apps we would build

1. **ComfyUI console (web, `apps/console`).** A browser app for running and watching ComfyUI work,
   not a node graph editor (ComfyUI already has one). Pages:
   - **Queue:** running prompt with node progress and live previews, pending prompts, interrupt
     and cancel.
   - **History:** a gallery of finished prompts and their output images.
   - **Run:** load a saved workflow (API format), edit the inputs worth changing (seed, prompt
     text, model, size) in a form built from `/object_info`, and queue it.
   - **System:** GPU memory, versions, models and embeddings.
2. **Host (`apps/console/src/server.ts`).** One server process that serves the console's pages
   (server-rendered, then hydrated) and `ComfyHost` (`/rpc` WebSocket, `/images/:filename`,
   `/previews/:promptId`) behind one shared bearer/cookie token. Both `HtmlServerHttp.layerHttp`
   and `ComfyHost.layer` add routes to the same `HttpRouter` and share one `ComfyConnection`.
   `ComfyHost` checks only its own routes, so the pages, which hold what ComfyUI answered in their
   HTML and hydration state, take the same check from `ComfyHost.layerRequireLogin`. `layerServer`
   puts the two together. No layer serves the pages alone, since that would show them to anyone.
3. **Terminal app (OpenTUI, `apps/tui`).** Live queue, progress bars, system stats, interrupt and
   cancel via keyboard shortcuts (`1`/`2`, `i`, `x`, `c`, `q`), talking to ComfyUI directly or to
   a `ComfyHost`. Shares `ConsoleMonitorLogic` from `packages/console-data`. It does not replace
   the scriptable CLI from `RpcCli`, which prints JSON.
4. **Native app (Fabric / macOS / iOS / Android, `apps/native`).** Native Fabric views without
   React (`@effect/ui-native`, targeting `react-native-macos`, iOS, and Android) sharing the exact
   same `ConsoleMonitorLogic` from `packages/console-data` and connecting to `ComfyHost` over
   WebSocket.

Not planned: a node graph editor.

## How components reach the contract

### One data path, two places it runs

Every query and command calls `ComfyClient`, whose shape is derived from the contract
(architecture.md, "Recommended layout"). Which layer provides it decides where calls go:

| Where the code runs     | `ComfyClient` layer                                             |
| ----------------------- | --------------------------------------------------------------- |
| Host, during SSR        | `ComfyClient.layer`: REST and WebSocket straight to ComfyUI     |
| Browser after hydration | `ComfyClient.layerRemote`: `RpcClient` over WebSocket to `/rpc` |
| Terminal app            | either, chosen by a flag                                        |
| Tests                   | `RpcTest` client over fake handlers, as in the PoC              |

So components never know about RPC, and the same query code serves the page render and the live
browser.

### Queries (reads)

One `Query.Service` per read procedure, in a `queries/` folder:

| Query                        | Procedure                  | Notes                                                       |
| ---------------------------- | -------------------------- | ----------------------------------------------------------- |
| `SystemStats`                | `GetSystemStats`           | `staleTime` 5 seconds, `refetchInterval` on the System page |
| `ObjectInfo({ nodeClass? })` | `GetObjectInfo`            | long `staleTime`; too big to embed in a server render       |
| `Models({ folder })`         | `ListModels`               |                                                             |
| `History({ maxItems })`      | `GetHistory`               | tag `HistoryTag`                                            |
| `HistoryItem({ promptId })`  | `GetHistory({ promptId })` | tag `HistoryTag`                                            |

A query declared by hand is about ten lines (see the `domains` example's `SearchDomains`):

```ts
export class SystemStats extends Query.Service<SystemStats>()("comfy/SystemStats", {
  success: ComfyRpcs.SystemStats,
  error: ComfyRpcs.ComfyRequestError,
  staleTime: "5 seconds"
}) {
  static readonly layer = this.toLayer(ComfyClient.useSync((comfy) => () => comfy.GetSystemStats()))
}
```

### Streams (live state)

`Query.StreamService` replaces the entry's value with each element, so a stream query must emit
**snapshots**, not events. The contract keeps emitting events (the CLI and MCP want them), and the
query folds them with a pure reducer that lives next to the contract and is tested once:

```ts
// domain: PromptState.initial, PromptState.reduce(state, event)
export class PromptProgress extends Query.StreamService<PromptProgress>()("comfy/PromptProgress", {
  args: { promptId: Schema.String },
  success: PromptState,
  error: ComfyRequestError
}) {
  static readonly layer = this.toLayer(
    ComfyClient.useSync(
      (comfy) =>
        ({ promptId }) =>
          comfy.WatchPrompt({ promptId }).pipe(Stream.scan(PromptState.initial, PromptState.reduce))
    )
  )
}
```

This needs two contract changes:

- **`WatchPrompt({ promptId })`**, a stream of one prompt's events that does not queue anything.
  `Run` (queue and follow) must not be a query: a query fetches whenever a component mounts, so a
  page load would queue a workflow. The console queues with a command, then watches with
  `PromptProgress`. `Run` stays for the CLI and MCP.
- **`QueueStatus`**, a stream of queue snapshots (running, pending, remaining) built from the
  WebSocket `status` events plus `GET /api/queue`. One `Query.StreamService` with no args, shared by
  every component that shows the queue.

### Commands (writes)

Write procedures become library `Command.Service`s that return their own result, so any component
can issue them and map the result with `Command.match`:

| Command         | Procedure       | Cache effect                                 | Mode         |
| --------------- | --------------- | -------------------------------------------- | ------------ |
| `QueuePrompt`   | `QueuePrompt`   | invalidates `QueueTag`                       | `concurrent` |
| `Interrupt`     | `Interrupt`     | invalidates `QueueTag`                       | `switch`     |
| `CancelQueued`  | `CancelQueued`  | optimistic `patch` removing the ids          | `concurrent` |
| `DeleteHistory` | `DeleteHistory` | optimistic `patch`, invalidates `HistoryTag` | `concurrent` |
| `UploadImage`   | `UploadImage`   | none                                         | `queue`      |

A queued prompt should be issued by a component that outlives the page that started it (the
layout), since a run ends with the instance that issued it. The prompt itself keeps running on
ComfyUI either way; only the reply would be lost.

The contract should also give each write `Reactivity` keys (in the handlers, with
`Reactivity.mutation`), so an `AtomRpc` frontend and an Effect UI frontend invalidate the same
way.

### Images

Query results are written into the server-rendered page, so they must stay small and
JSON-friendly. Images never go through queries:

- **Outputs:** the host serves `GET /images/{filename}?subfolder&type` as a proxy to ComfyUI's
  `/view` (behind the same auth). Queries carry `ImageRef`s; views render `h.img` with that URL.
- **Live previews:** the host keeps the latest preview per running prompt and serves it at
  `GET /previews/{promptId}`. `PromptState` holds a preview counter, and the view adds it to the
  URL so the image refreshes. The terminal app shows progress only.

### Forms from `/object_info`

The Run page builds its input form at run time from ComfyUI's node definitions, not from our
schemas: each node input in `/object_info` has a type (`INT` with min, max and step, `FLOAT`,
`STRING`, `BOOLEAN`, or a list of choices). A small mapper turns that into `@effect/ui-kit`
inputs and validation. This is app code; the contract only needs `GetObjectInfo`. Once
`DescribeTemplate` exists ([workflows.md](workflows.md)), the form comes from its parameters instead.

## A contract-to-Query helper

The two snippets above are the same every time: copy the procedure's payload, success and error
schemas, and call the client by tag. A helper can do it:

```ts
// packages/console-data/src/RpcQuery.ts (sketch)
export const query =
  <Self>() =>
  <R extends Rpc.Any>(rpc: R, options: { readonly staleTime: Duration.Input }) =>
    Query.Service<Self>()(`comfy/${rpc._tag}`, {
      args: argsOf(rpc), // the payload struct, or {} when the procedure has none
      success: rpc.successSchema,
      error: rpc.errorSchema,
      ...options
    })

export class SystemStats extends RpcQuery.query<SystemStats>()(ComfyRpcs.GetSystemStats, {
  staleTime: "5 seconds"
}) {
  static readonly layer = RpcQuery.layer(this, ComfyClient) // calls comfy[rpc._tag](args)
}
```

`streamQuery` and `command` follow the same shape. Answers from the spike:

- **Generic `Rpc` → `Query.Service` helper:** `Query.Service` enforces `Service.NoServices` on
  `args`/`success`/`error` and `NoInfer<Given<"args", Args, {}>>`, while `Rpc.Any` erases schemas
  to `Schema.Top` and uses `Schema.Void` for no-payload RPCs (`GetSystemStats`, `QueueStatus`),
  which does not match `Query.Service`'s omitted-args `{}` contract without casts. Writing
  `SystemStats`, `LiveQueue`, `PromptProgress`, `InterruptPrompt`, `CancelQueued`, and `ClearQueue`
  by hand takes ~10–15 lines each with zero casts and directly plugs in `QueueState.fromStream`,
  `PromptState.fold`, and optimistic patches. Keep them hand-written until 3+ identical unary
  queries appear or Effect UI ships official RPC integration.
- **Hydration of tagged error schemas:** Verified with `ssr` in
  `apps/console/test/ConsoleMonitor.scene.test.ts` — `ComfySchema.SystemStats`,
  `QueueState.QueueState`, and `ComfyError.ComfyRequestError` (a `Schema.TaggedError` carrying a
  nested tagged union `reason`) all round-trip cleanly through `HtmlServer.renderToHtml` and
  `HtmlHydrate`.
- **One `HttpRouter` for SSR + `ComfyHost`:** Verified in `apps/console/test/server.test.ts` —
  `layerServer` mounts `ComfyHost.layer(options)` and the SSR pages on one `HttpRouter` sharing one
  `ComfyConnection` and one `Reactivity.layer`, serving SSR HTML at `/` and `/system`, 404 on
  unknown routes, `/images/:filename`, and `/rpc` WebSocket from one server, all behind the host's
  login (Bearer or cookie). `apps/console/test/login.test.ts` checks that every page answers anyone
  else with the same login page and a 401, without asking ComfyUI, and that logging in there shows
  the page asked for.
- **Lint overrides & Node 22 compatibility:** Zero `.oxlintrc.json` relaxations and zero new
  suppressions were needed (browser hydration exports `layerHydrate` as a `Layer` without touching
  `document`/`JSON.parse` at module load). Keeping `apps/native/src/main.ts` (`NativeApp.register`)
  separate from `apps/native/src/NativeMonitor.ts` (`Native.component` +
  `@effect/ui-native/kit/Pressable`) lets Web, OpenTUI (`OpenTuiPlay`), and Native (`Play` +
  `TestDevice`) tests all run in plain Node 22.19+ without FFI or Flow transforms.

Decision: **keep queries and commands hand-written in `packages/console-data`**, and share UI
behavior across hosts via `Component.define(...).logic(...)`. If Effect UI ships an official RPC
integration later, only `queries.ts` and `commands.ts` change.

Prior art: Alchemy's `@alchemy.run/domain/EffectUI` already derives one `Command.Service` per
command, one query per query and one `Query.StreamService` per view from an API definition, with
per-command `invalidates`, `optimistic` and `writes` options in one config object. When we write
the helper, copy that shape (see "What we take from Alchemy" in
[architecture.md](architecture.md#what-we-take-from-alchemy)). It pins a different Effect UI snapshot
(`9d672ab`) from the commit this plan read; compare the two before the spike. Its paged queries use
`Query.InfiniteService`, which our commit also has and which fits `/history` paging.

## Repository layout

The full layout is in [repo-layout.md](repo-layout.md). For the apps it means: the library in
`packages/effect-comfy` never depends on Effect UI; `packages/console-data` (private) holds the
`PromptState` and `QueueState` folds, queries, commands and tags; `apps/console` (private) holds the
web components, pages and the server entry (pages, `/rpc`, `/images`, `/previews`); `apps/tui`
(private) holds the OpenTUI views. `console-data` imports the library and `@effect/ui` (not `/html`),
so both apps use it. Inside each app we follow Effect UI's guide: `domain/`, `queries/`,
`components/`, `pages/`, `routes.ts`.

Tooling changes this implies, each needing your agreement:

- Bun workspaces as in repo-layout.md, and `bun run check` covering the apps.
- An oxlint override scoped to `apps/*/src/entry.*.ts` and `apps/tui/src/main.ts`: entry files
  touch `document` and parse the hydration state, which the `effect-native` rules flag.
- Effect UI pinned by snapshot URL with one commit SHA across its packages, as its README says.

## What we can build now, and what waits

| Work                                                                               | Needs Effect UI? | When                                |
| ---------------------------------------------------------------------------------- | ---------------- | ----------------------------------- |
| Real `ComfyClient.layer` (REST + one WebSocket), `layerRemote`                     | no               | now                                 |
| Full contract, plus `WatchPrompt` and `QueueStatus` streams                        | no               | now                                 |
| `PromptState` / `QueueState` reducers with tests                                   | no               | now                                 |
| Host: `RpcServer` over WebSocket, auth middleware, image and preview routes        | no               | now                                 |
| Reactivity keys on writes                                                          | no               | now                                 |
| Spike: `apps/console` with `SystemStats` and a live `QueueStatus`, SSR + hydration | yes (snapshot)   | after your yes to snapshot installs |
| Console v1 and the terminal app                                                    | yes (snapshot)   | after the spike                     |
| Make the apps part of the required CI gate                                         | yes              | once Effect UI is on npm            |
| Publish the console or host (package or container)                                 | yes              | once Effect UI is on npm            |
| Drop our helper for an official RPC integration                                    | yes              | when Effect UI ships one            |

Most of the work is in the first five rows, and all of it is useful to the CLI, MCP and any other
frontend too.

## Risks

- **Churn.** Effect UI is days old, versions are `0.0.0`, every export is experimental, and the
  API is still landing (`UiAtom.share` merged on the day of these notes). Expect breaking changes
  with every snapshot bump. Mitigation: confine it to private apps, pin one commit, keep our glue
  (helper, reducers) independent of it.
- **Snapshot installs.** pkg.pr.new is the only source until npm. If a snapshot disappears or the
  service is down, installs and CI fail. Until npm, run the apps' checks in a CI job that does not
  block library releases.
- **Effect version coupling.** Effect UI plans to release in lockstep with Effect; a snapshot may
  demand a newer `effect` than we pin, which drags the library's pin along.
- **Runtime requirements.** The terminal app needs Bun 1.3.14+ (we use 1.4.5) or Node 26.4+ with
  an experimental flag; our library supports Node 22.19+. The terminal app is therefore Bun-only
  for now.
- **Server-rendered state size.** Query results are embedded in the page. `/object_info` (several
  megabytes) and images must stay out of SSR; the plan above keeps them out.
- **Lint friction.** Our `effect-native` rules flag browser and terminal entry code; needs a scoped
  override (above).
- **Security.** The host exposes ComfyUI, which has no auth, and adds image routes. Auth is
  `RpcMiddleware` for `/rpc`, and for images, previews and pages a check of the request's headers. A
  page needs it as much as the rest: rendering it on the server reads ComfyUI for whoever asks. The
  session cookie is `SameSite=Strict`, so someone who is logged in and follows a link from another
  site gets the login page once more.

## Milestones

1. **Done:** contract, handlers, derived CLI and MCP (PR #2).
2. **Done:** real `ComfyClient.layer` and `layerRemote`; full procedure list (`Events`,
   `WatchPrompt`, `QueueStatus`, `Run`); `PromptState` and `QueueState` reducers; `Reactivity`
   invalidation keys on writes.
3. **Done:** `ComfyHost` serving `/rpc` WebSocket, auth-gated `/images/:filename` and
   `/previews/:promptId` (Bearer + cookie), and configurable `serialization`.
4. **Done (spike):** `packages/console-data` (`ConsoleMonitorLogic`, `SystemStats`, `LiveQueue`,
   `PromptProgress`, `InterruptPrompt`, `CancelQueued`, `ClearQueue`) shared across `apps/console`
   (Web + SSR + hydration + `ComfyHost` on one `HttpRouter`), `apps/tui` (OpenTUI terminal monitor),
   and `apps/native` (Fabric native monitor for macOS / iOS / Android without React). Outcome:
   **go** for Effect UI with shared `Component.define(...).logic(...)` and hand-written queries.
5. **Console v1:** Queue (with live previews via `/previews/:promptId`), History (via
   `/images/:filename` + `Query.InfiniteService`), Run (workflow/template form), and System pages.
6. **Terminal & Native v1:** expand shared logic (workflow running, prompt progress, history) so
   `apps/tui` and `apps/native` inherit features automatically from `packages/console-data`.
7. **Packaging & distribution:** unify the CLI, OpenTUI monitor, and embedded console UI into a
   single `comfy` binary distribution (GitHub Releases, Homebrew, PyPI/`uv`, npm).

## Open questions

1. May the apps install Effect UI from pkg.pr.new snapshots, pinned to a commit? Milestone 4 needs
   it; milestones 2 and 3 don't.
2. Repo shape: see the recommendation and its timing in repo-layout.md.
3. Which app first after the spike: the web console or the terminal app?
4. Host auth: one shared token is enough for a home GPU box; anything more (users, per-user
   queues) changes the host's design.
