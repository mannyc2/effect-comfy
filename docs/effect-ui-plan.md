# Plan: building effect-comfy's apps with Effect UI

Status: plan, nothing built yet. Read with [architecture.md](architecture.md), which defines the
RPC contract (`ComfyRpcs`) this plan builds on.

Sources: the `Effect-TS/ui` repository at commit `1b89db4` (November 29, 2026): its `README.md`,
`LLMS.md` guide, `packages/ui/src/Query.ts`, `Command.ts`, `UiAtom.ts`, `html/HtmlServerHttp.ts`,
the `ui-opentui` README, and the `domains`, `routing` and `snake-tui` examples. Nothing was
installed or run; every API below is as the source declares it, not as tested here.

## What Effect UI gives us

- **Components** are Elm Architecture programs: a `Schema` for props, Model, messages and events,
  and pure `init`, `update` and `view`. Side effects are `Command`s and `Subscription`s that the
  runtime runs. Services come from `Layer`s.
- **Data** comes from `Query`, in `@effect/ui` itself, with a cache keyed by args:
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
    `Reactivity.mutation`), the same keys `AtomRpc` uses. `UiAtom.share` (added the day these notes
    were written) reads and writes an effect `Atom` as shared state.
- **Hosts:** `@effect/ui/html` renders to the DOM, to server HTML (`HtmlServerHttp.layerHttp`
  serves pages through `HttpRouter`, with hydration and prerendering through a Vite plugin) and to
  an in-memory test host. `@effect/ui-opentui` renders to a terminal (Bun 1.3.14+, or Node 26.4+
  with `--experimental-ffi`). `@effect/ui-native` renders React Native views.
- **Views are per host.** A web component draws with `h.div`, a terminal component with OpenTUI's
  `box` and `text`. What the `snake-tui` example shares with the web `snake` is its domain modules,
  not its components. So web and terminal apps share schemas, queries, commands and pure logic,
  and each has its own views.
- **Tests:** `Story`, `Scene` and `Play` harnesses run in Vitest with `@effect/vitest`, and
  queries and commands are faked by name (`s.resolve(...)`, `loaded("name", value)`).
- **DevTools:** a message log with time travel, and an MCP server so an agent can inspect a
  running app (and, if allowed, send it messages).
- **Packaging:** MIT licensed. All packages are `0.0.0` and not on npm; installs come from
  pkg.pr.new snapshot URLs pinned to a commit. Peer dependency `effect ^4.1.4`, so our pinned
  4.2.0 fits. Every export is `@stability experimental`. It needs `strict` and
  `exactOptionalPropertyTypes`, which our `tsconfig.base.json` already sets.
- **No RPC integration yet.** Nothing in the repository imports `effect/rpc`; the launch article
  lists RPC as planned. The `domains` example calls an `HttpApi` through a service with two layers
  (sample data or HTTP), which is the pattern we follow with `ComfyClient`.

## Apps we would build

1. **ComfyUI console (web).** A browser app for running and watching ComfyUI work, not a node
   graph editor (ComfyUI already has one). Pages:
   - **Queue:** running prompt with node progress and live previews, pending prompts, interrupt
     and cancel.
   - **History:** a gallery of finished prompts and their output images.
   - **Run:** load a saved workflow (API format), edit the inputs worth changing (seed, prompt
     text, model, size) in a form built from `/object_info`, and queue it.
   - **System:** GPU memory, versions, models and embeddings.
2. **Host.** One server process that serves the console's pages (server-rendered, then hydrated)
   and the RPC contract over WebSocket at `/rpc`, proxies output images, and adds auth in front of
   ComfyUI. Both `HtmlServerHttp.layerHttp` and `RpcServer.layerHttp` add routes to the same
   `HttpRouter`, so the host is one `Layer.mergeAll` of the two.
3. **Terminal app (OpenTUI).** Live queue, progress bars, run a workflow file, interrupt. It talks
   to ComfyUI directly or to a host. It reuses the console's queries and commands with its own
   views. It does not replace the scriptable CLI from `RpcCli`, which prints JSON.

Not planned: a React Native app, and a node graph editor.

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
  WebSocket `status` events plus `GET /queue`. One `Query.StreamService` with no args, shared by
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

`streamQuery` and `command` follow the same shape. Unknowns that the spike has to answer:

- Whether `Query.Service`'s type parameters (`NoServices` constraints, `NoInfer<Given<...>>`
  options) accept schemas taken from an `Rpc` generically, without casts.
- How to map a procedure with no payload (`Schema.Void`) to a query with no args.
- Whether error schemas with tagged errors round-trip through hydration.

Decision: **write the first queries by hand, and add the helper once three of them look the same**
(the repo's "when a pattern shows up twice" rule, applied to boilerplate). The helper stays small
on purpose: if Effect UI ships its own RPC integration, we delete it.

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
- **Security.** The host exposes ComfyUI, which has no auth, and adds image routes. Auth goes in
  as `RpcMiddleware` plus an `HttpRouter` middleware before anything listens beyond localhost.

## Milestones

1. **Done:** contract, handlers, derived CLI and MCP (PR #2).
2. **Client and contract, mostly done:** real `ComfyClient.layer` and `layerRemote`; the full
   procedure list; `WatchPrompt`, `QueueStatus`, `Run`; tested against a fake ComfyUI. Left: the
   `PromptState` and `QueueState` reducers and reactivity keys, which the console needs first.
3. **Host, mostly done:** `RpcServer` over WebSocket at `/rpc` with the bearer token, run by
   `comfy serve` (Node or Bun). Left: the image and preview routes (browsers cannot send the
   token header on `<img>`; `GetImage` works over RPC meanwhile). Still no Effect UI.
4. **Spike (needs your yes to install snapshots):** `apps/console` with the System page and a live
   queue. Answers: helper typing, hydration of our schemas, one `HttpRouter` for pages and RPC,
   lint override shape. Outcome: go or no-go for Effect UI, and helper or hand-written queries.
5. **Console v1:** Queue, History, Run (with the `/object_info` form) and System pages, with Story
   and Scene tests.
6. **Terminal app:** queue, progress, run a workflow file, interrupt, on `console-data`.
7. **After npm release:** switch to npm versions, make the apps part of the gate, decide how to
   ship the console and host.

## Open questions

1. May the apps install Effect UI from pkg.pr.new snapshots, pinned to a commit? Milestone 4 needs
   it; milestones 2 and 3 don't.
2. Repo shape: see the recommendation and its timing in repo-layout.md.
3. Which app first after the spike: the web console or the terminal app?
4. Host auth: one shared token is enough for a home GPU box; anything more (users, per-user
   queues) changes the host's design.
