# Architecture: one contract, many surfaces

Status: proposal with a working proof of concept in `packages/effect-comfy` (`src/ComfyRpcs.ts`,
`src/ComfyHandlers.ts`, `src/RpcCli.ts`, `src/RpcMcp.ts`, `test/RpcSurfaces.test.ts`). Everything here was checked against
the vendored Effect source at `repos/effect` (effect@4.1.7).

## The idea

Define each ComfyUI operation once, as an Effect RPC (`Rpc.make` with payload, success and error
schemas), and derive every way of calling it from that definition:

```
                         ComfyRpcs (RpcGroup: schemas + annotations)
                                        │
             ┌──────────────────────────┼───────────────────────────┐
             │                          │                           │
     ComfyHandlers (REST + WS      RpcClient (any transport)    OpenRpc.fromRpcGroup
     calls to a ComfyUI server)         │                       (spec for non-TS clients)
             │             ┌────────────┼─────────────┬─────────────────┐
             │          in-process   HTTP / WS     RpcCli.make      RpcMcp.layer
             │          RpcTest /    to a host     (CLI)            (MCP tools)
             │          NoSerialization
     RpcServer.layerHttp ── serves the same group to browsers (AtomRpc), workers, stdio
```

The CLI and the MCP server are _clients_ of the group, so each can either run the handlers
in-process (talk to ComfyUI directly) or talk to a remote effect-comfy host. Which one is a layer
choice, not a code change.

## What the Effect pieces are (4.1.7)

Effect 4 ships these inside the `effect` package itself; there is no separate `@effect/rpc`,
`@effect/cli` or `@effect/ai` to install. All of them are marked `@stability unstable` (the
`AgUi*` modules are `experimental`), so `tsconfig.base.json` now allows them by name.

| Module                                                         | What it gives us                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effect/rpc`                                                   | `Rpc`, `RpcGroup`, `RpcServer`, `RpcClient`, `RpcSerialization` (JSON, NDJSON, JSON-RPC, and a schema-driven binary format), `RpcTest` (in-memory client), `OpenRpc` (OpenRPC 1.3.2 document + `Description`/`Summary` annotations), `RpcWorker`. Transports: HTTP, WebSocket, sockets, stdio, workers. Streams are first class (`Rpc.make(..., { stream: true })`). |
| `effect/cli`                                                   | `Command`, `Flag`, `Argument`; `Flag.withSchema` decodes a flag with any schema. No "command from schema" constructor.                                                                                                                                                                                                                                               |
| `effect/ai`                                                    | `McpServer` (stdio and HTTP, protocol revisions 2024-11-05 through 2026-07-28), `Tool`/`Toolkit` (tools are schema-defined; JSON Schema is generated), `McpTest`, plus `AgUi`/`AgUiServer` (Agent-User Interaction protocol over SSE). `McpServer` is itself built on `effect/rpc`.                                                                                  |
| `effect/reactivity` + `@effect/atom-react` / `-vue` / `-solid` | `Atom`, `AsyncResult`, and `AtomRpc`: turns an RPC client into query and mutation atoms (streams become pull atoms), with reactivity keys for invalidation and hydration.                                                                                                                                                                                            |

### What "Effect UI" is

[Effect UI](https://ui.effect.website) (repo `Effect-TS/ui`) is the Effect team's own frontend
framework, announced on November 26, 2026 and in public preview. What the launch article says
(I have read the article, not the source):

- **Elm Architecture on Effect.** Components (`Html.component`) have a model, messages
  (`UiSchema.TaggedEnum`), commands and subscriptions. It has its own renderer (not React), no
  third-party runtime dependencies, and a headless component kit (`@effect/ui-kit`).
- **One component tree, several hosts:** browser DOM, server HTML (SSR through a Vite plugin), an
  in-memory test host, a terminal host (`@effect/ui-opentui`) and React Native views without React
  (`@effect/ui-native`).
- **Data through queries.** `Query.Service` and `Query.StreamService` declare a named query with
  `args`, `success` and `error` schemas plus caching options (`staleTime`, `debounce`, polling,
  refetch on focus and reconnect), implemented with `toLayer`. Results are `AsyncResult` from
  `effect/reactivity`.
- **Devtools with an MCP server**, so an agent can read a running app's message log and state.
- **Not on npm yet** (snapshot builds from pkg.pr.new only). The site states no license and no
  Effect version (its docs link points at Effect v4). It lists RPC as a planned integration; today
  it names a shared `HttpApi` for server rendering.

What it changes here (the full plan is in [effect-ui-plan.md](effect-ui-plan.md)):

- **Frontend: a consumer of the contract, not a replacement.** Queries and commands call
  `ComfyClient`: `ComfyClient.layer` during server rendering, `ComfyClient.layerRemote` (RPC over
  WebSocket) in the browser. Reads become `Query.Service`s, writes `Command.Service`s.
- **Two contract additions.** A stream query must not queue work and must emit snapshots, so the
  contract gains `WatchPrompt({ promptId })` and `QueueStatus` streams, and a pure `PromptState`
  reducer folds events into snapshots. `Run` stays for the CLI and MCP.
- **Terminal app.** The OpenTUI host makes an interactive terminal app practical. Views are per
  host, so it shares queries, commands and reducers with the web app, not components. It is a
  different tool from `RpcCli` (scriptable, JSON output), so the CLI verdict below stands.
- **MCP: different job.** Effect UI's MCP server inspects a running UI; it does not expose
  operations as tools. `RpcMcp` is still what turns the contract into tools.
- **`AtomRpc` stays the option for React, Vue or Solid.** Both use `AsyncResult` and `Reactivity`
  keys, so the same writes invalidate both.

## Verdict on "CLI, MCP and any frontend for free"

| Surface                          | Free?                                                                                                 | What it actually takes                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend host (HTTP / WebSocket) | **Yes.**                                                                                              | `RpcServer.layerHttp({ group, path, protocol: "websocket" })` + a serialization layer + a platform HTTP server. Browser side: `RpcClient` over `BrowserSocket` or `FetchHttpClient`, and `AtomRpc.Service` for React/Vue/Solid, or Effect UI queries and commands that call the client ([effect-ui-plan.md](effect-ui-plan.md)). Streams, typed errors, interrupts and tracing go over the wire unchanged. JSON-RPC serialization and `OpenRpc.fromRpcGroup` cover non-TypeScript clients.          |
| In-process library               | **Yes.**                                                                                              | `RpcTest.makeClient(group)` or `RpcClient.makeNoSerialization`.                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| MCP server                       | **No, but one generic adapter (about 200 lines, plus a shared 150-line helper) gets you most of it.** | Effect has no `RpcGroup → Toolkit` bridge. `RpcMcp.layer` builds one `Tool.make` per procedure from its schemas and annotations and registers it with `McpServer.toolkit`. Gaps it has to fill: a procedure without payload needs `Tool.EmptyParams`; streams have no MCP equivalent (it runs the stream, sends each element as a progress notification, returns `{ count, last }`); binary results need an image content mapper (not in the PoC).                                                  |
| CLI                              | **No, but the same kind of adapter (about 270 lines) gets you most of it.**                           | No schema-to-command derivation in `effect/cli`. `RpcCli.make` walks each payload struct: plain fields (string, number, boolean, literal) become `--flag value` decoded with `Schema.toCodecStringTree`; anything else takes JSON. Output is JSON (one line per element for streams). Good enough for scripting; a pleasant human CLI (positional arguments, `--front` as a bare boolean, progress bars, `--out file.png` for images) still needs per-command annotations or hand-written commands. |

The adapters are generic over any `RpcGroup`; nothing in them is ComfyUI-specific.

Caveats:

- **Instability.** Every module above is `unstable` in 4.1.7. The package already pins `effect`
  exactly; expect to touch the adapters on Effect upgrades.
- **Type erasure inside the adapters.** They walk the group at runtime, so internally they treat
  calls as `unknown` and re-check everything with the procedure's schemas. The one unchecked cast
  is in `src/internal/erasedRpc.ts` and is documented there. Adapters only support schemas that need
  no services to encode or decode.
- **The contract imports `effect/ai`** for the MCP hint annotations (`Tool.Readonly`,
  `Tool.Destructive`). If that coupling matters, we can define our own annotation keys and map them
  in `RpcMcp`.
- **Security.** A host exposes ComfyUI (which has no auth) to whoever reaches it. Before serving
  anything beyond localhost, add `RpcGuards.BearerToken` and `RpcGuards.HideDefects` to the group
  the host serves (see the Proof of concept). The host itself is not built yet.

## Mapping ComfyUI onto an RpcGroup

ComfyUI's API (also served under `/api/...`):

| ComfyUI                                          | Procedure                                                                     | Notes                                                                       |
| ------------------------------------------------ | ----------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /system_stats`                              | `GetSystemStats`                                                              | in the PoC                                                                  |
| `GET /object_info`, `/object_info/{class}`       | `GetObjectInfo({ nodeClass? })`                                               | big; MCP should get a summarised variant                                    |
| `GET /models`, `/models/{folder}`, `/embeddings` | `ListModels({ folder? })`, `ListEmbeddings`                                   |                                                                             |
| `POST /prompt`                                   | `QueuePrompt({ workflow, front?, clientId? })`                                | in the PoC; 400 → `PromptValidationError` with `nodeErrors`                 |
| `GET /prompt`                                    | `GetQueueRemaining`                                                           |                                                                             |
| `GET /queue`, `POST /queue {delete \| clear}`    | `GetQueue`, `CancelQueued({ promptIds })`, `ClearQueue`                       |                                                                             |
| `POST /interrupt`                                | `Interrupt({ promptId? })`                                                    | `Tool.Destructive`                                                          |
| `POST /free`                                     | `FreeMemory({ unloadModels?, freeMemory? })`                                  |                                                                             |
| `GET /history`, `/history/{id}`, `POST /history` | `GetHistory({ promptId?, maxItems? })`, `DeleteHistory`, `ClearHistory`       |                                                                             |
| `GET /view?filename&subfolder&type`              | `GetImage(ImageRef)` → `Uint8Array`                                           | JSON carries it as base64; `RpcSerialization.layerSchemaBinary` avoids that |
| `POST /upload/image`, `/upload/mask`             | `UploadImage({ file, filename, subfolder?, type?, overwrite? })` → `ImageRef` | multipart on the ComfyUI side                                               |
| `WS /ws?clientId=`                               | `Run` and `Events` streams, below                                             |                                                                             |

### Streaming progress

ComfyUI reports progress over one WebSocket per `clientId`: JSON messages (`status`,
`execution_start`, `execution_cached`, `executing`, `progress`, `executed`, `execution_success`,
`execution_error`, `execution_interrupted`, and `progress_state` on newer servers) plus binary
frames for live previews (a 4-byte event type, then for previews a 4-byte image format and the
image bytes).

Two streaming procedures cover it:

```ts
const RunEvent = Schema.Union([
  Schema.TaggedStruct("Queued", { promptId: Schema.String, number: Schema.Int }),
  Schema.TaggedStruct("Started", { promptId: Schema.String }),
  Schema.TaggedStruct("Cached", { nodes: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("Executing", { node: Schema.String }),
  Schema.TaggedStruct("Progress", { node: Schema.String, value: Schema.Int, max: Schema.Int }),
  Schema.TaggedStruct("Preview", { format: Schema.Literals(["jpeg", "png"]), image: Schema.Uint8Array }),
  Schema.TaggedStruct("Executed", { node: Schema.String, output: NodeOutput }),
  Schema.TaggedStruct("Succeeded", { outputs: Schema.Record(Schema.String, NodeOutput) })
])

// Queue a workflow and follow it to the end.
Rpc.make("Run", {
  payload: { workflow: Workflow, previews: Schema.optional(Schema.Boolean) },
  success: RunEvent,
  error: Schema.Union([ComfyRequestError, PromptValidationError, RunFailed, RunInterrupted]),
  stream: true
})

// Every server event, for dashboards (queue size, other clients' runs).
Rpc.make("Events", { success: ServerEvent, error: ComfyRequestError, stream: true })
```

Implementation notes for the handler side:

- `ComfyClient` owns one WebSocket (`effect/socket`) per process, decodes frames with `Schema`,
  and publishes them on a `PubSub`. `Run` subscribes _before_ `POST /prompt` (so no early event is
  lost), filters by `prompt_id`, ends on `execution_success`, and fails with `RunFailed` /
  `RunInterrupted`. Interrupting the stream (client disconnect, Ctrl-C, MCP cancel) can call
  `POST /interrupt` for that prompt.
- Binary previews carry no prompt id (except event type 4, "preview with metadata"), so previews
  are attributed to the prompt that is currently executing.
- Reconnects: `Stream.retry` with a bounded schedule; on reconnect, fetch `/history/{id}` to learn
  whether the prompt finished while disconnected.

What each surface does with `Run`, with no extra code beyond the generic adapters: the CLI prints
one JSON line per event; MCP sends each event as a progress notification and returns
`{ count, last }`; a React component reads it as a pull atom via `AtomRpc`. Effect UI components watch
`WatchPrompt` instead, since a query must not queue work (see effect-ui-plan.md).

### Multiple ComfyUI servers

Because the handlers are just a layer over `ComfyClient`, a host can serve several backends with
`LayerMap` keyed by server name, or pick the least-loaded backend per `Run` from `GetQueue`. This
is where a host earns its keep beyond what ComfyUI's own REST API already offers browsers.

## Recommended layout

This section is about modules. For folders and packages, see [repo-layout.md](repo-layout.md).

The contract decides the operations; the client keeps its plain service API.

- `ComfyRpcs` (contract): schemas, errors, `Rpc.make` definitions, annotations. No I/O.
- `ComfyClient` (service): its shape is derived from the contract,
  `RpcClient.RpcClient<RpcGroup.Rpcs<typeof ComfyRpcs>>`, so signatures are never written twice.
  Two layers provide it:
  - `ComfyClient.layer`: talks to ComfyUI directly (REST + WebSocket). This is what most library
    users want.
  - `ComfyClient.layerRemote`: `RpcClient.make(ComfyRpcs)` over HTTP or WebSocket to an
    effect-comfy host.
- `ComfyHandlers`: `ComfyRpcs.toLayer` that delegates each procedure to `ComfyClient`; used by the
  host and by the in-process CLI/MCP.
- `RpcCli`, `RpcMcp`: the generic adapters. They could later move to their own package, since they
  work for any `RpcGroup`.
- Binaries (`effect-comfy` CLI, `effect-comfy-mcp`, `effect-comfy-host`) need
  `@effect/platform-node` or `-bun` at runtime, which is a dev dependency today. Ship them as a
  separate package so the library keeps `effect` as its only peer dependency.

The PoC takes one shortcut: `ComfyHandlers` calls ComfyUI with `HttpClient` directly, because
`ComfyClient` is still the placeholder from the foundation PR. Moving that code into
`ComfyClient.layer` is the first step of the real client.

## What we take from Alchemy

Sources: `alchemy` 2.0.0-beta.87 (already our release tool, so its source is in `node_modules`)
and `alchemy-run/alchemy` at `449ba5c` (November 28, 2026): the `apis/` and `domain/` docs, and
`packages/domain/src/{Api,Cli,Ai,Http,EffectUI}.ts`.

**What Alchemy does.** It has three ways to call a service. Plain functions that return an `Effect`
or `Stream` serve internal calls, typed by the class and with no schema. Effect RPC (`RpcGroup`)
serves trust boundaries with TypeScript callers. Effect `HttpApi` serves everyone else. Both
schema'd kinds compile to an `HttpEffect` (`RpcServer.toHttpEffect`, `HttpRouter.toHttpEffect`)
that the host returns as its `fetch`. A host is the only file that names a platform; the schema,
domain types, handlers and client files don't. `@alchemy.run/domain` is the closest thing to our
design. A `Domain.Api` lists what one kind of client may reach, and from that one value it derives a
typed client (HTTP, WebSocket or in-process), `toCli`, `toToolkit` and `toMcp`, `toHttpApi` with an
OpenAPI document, and `DomainEffectUI.make`, all on `effect/rpc`. That is our "one contract, many
surfaces" idea, built by a team shipping it, so the direction holds. The details below are where
it is ahead of our PoC.

**Borrow** (items 1 to 7 are built, as the Proof of concept describes; item 8 waits for the
Effect UI helper):

1. **An `expose` list per surface.** `toCli`, `toMcp` and `toHttpApi` publish only the calls you
   list, and naming a call the API lacks is a type error. Our adapters publish every procedure.
   `RpcMcp.layer` should take an `expose` list before the contract grows `Interrupt`, `Free` or
   `DeleteHistory`, so an agent gets those only on purpose. Alchemy also gives each audience its own
   API over one model (customer and support). For us that is a smaller `RpcGroup` per audience,
   once the host has auth.
2. **Per-call `headers` on the adapters.** Each adapter takes an `Effect` that builds the headers
   for every call. A CLI reads a token from config. The MCP tools default to the headers of the
   current `HttpServerRequest`, so an MCP client's token reaches the host's auth middleware. This
   is the client half of the `RpcMiddleware` auth noted under Caveats.
3. **In-process calls still run the middleware.** `clientInProcess` serves the API in the same
   process with every entry's middleware. A trusted caller, like a webhook, provides its own
   middleware layer to that client only. Our in-process CLI and MCP should go through the host's
   middleware, not around it.
4. **CLI details.**
   - `--json` takes the whole payload, and flags override its fields.
   - The CLI refuses at build time a field whose flag is reserved (`json`, `help`, `version`,
     `wizard`, `completions`, `log-level`) or two fields that kebab-case to the same flag.
   - A rejection goes to stderr and exits 1 through an error whose `Runtime.errorReported` marker
     is `false`, so `runMain` doesn't print it a second time. Our `ProcedureFailed` should do the
     same.
5. **MCP details.**
   - Tool names are `<api>_<name>_<op>`, limited to `[A-Za-z0-9_-]`. A name over 64 characters, or
     a duplicate, fails the layer.
   - A success that isn't an object comes back as `{ value }`, because MCP's structured output must
     be an object. `GetQueue` and the model lists will need this.
   - Hints come from the kind of call: reads are read-only and idempotent, writes destructive. We
     annotate each procedure by hand, which is fine while the contract is small.
   - Alchemy leaves streams out of the tools. We keep progress notifications, because `Run` is the
     operation people want.
6. **Retry-safe writes.** A Domain command carries a client-made id, and a failure whose outcome is
   unknown returns that id so the retry can't apply the write twice. ComfyUI's `POST /prompt` now
   takes a client-chosen `prompt_id` (a lowercase UUID, in `server.py` on ComfyUI's main branch).
   So `QueuePrompt` should take an optional `promptId` that the client fills from `Random`. After
   an unknown outcome, look for that id in the queue and history before posting again.
7. **No error text on the wire.** Alchemy's `Http.safeHttpEffect` answers a failure with Effect's
   `causeResponse` and logs the cause on the server. Effect RPC encodes a defect's name and
   message to the caller (`Schema.Defect`, no stack by default). A host reachable beyond
   localhost should give its procedures a defect schema that drops the message, or catch defects
   in middleware.
8. **The Effect UI adapter's shape**, for the helper that [effect-ui-plan.md](effect-ui-plan.md)
   defers: services derived per call, with per-command `invalidates`, `optimistic` and `writes` in
   one config object.

**Leave:**

- **Schemaless RPC.** It suits calls between services you deploy together. Our handlers sit on
  ComfyUI, an external server whose answers we parse anyway, and a schema decode costs nothing
  next to an image generation.
- **`toHttpApi` for now.** `OpenRpc.fromRpcGroup` already describes the contract for non-TypeScript
  clients, and ComfyUI has its own REST API. Derive an `HttpApi` (errors with `httpApiStatus`) only
  when someone needs `curl`-friendly endpoints.
- **Alchemy's own wire protocol** (`/__rpc__/` and the envelopes in its `Rpc.ts`). It belongs to
  its bindings; we use Effect RPC's.
- **Its hosts** (Worker and Lambda classes, the Construction phase). Our host is a long-running
  Node or Bun process. Alchemy stays the release tool, though it could deploy the host to Fly,
  Railway or Hetzner later.
- **A dependency on `@alchemy.run/domain`.** Its API sits over a domain-driven model (commands,
  aggregates, views), not an arbitrary `RpcGroup`, and it is in beta. Its `Cli.ts` and `Ai.ts`
  are good references for our adapters (Apache-2.0).

## Proof of concept

All paths are under `packages/effect-comfy/`.

- `src/ComfyRpcs.ts`: `GetSystemStats` and `QueuePrompt`, annotated with `OpenRpc.Description`
  and MCP hints. `QueuePrompt` takes an optional `promptId`, a lowercase UUID (`PromptId`).
- `src/ComfyHandlers.ts`: implements both against ComfyUI's REST API. `QueuePrompt` always sends
  a `prompt_id`: the caller's, or a fresh UUID from `SecureRandom` (`effect/crypto`, read with
  `Effect.serviceOption` and falling back to Web Crypto). When the request fails in transit, it
  looks the id up in `/queue` and `/history/{id}` and posts again only when the id is in neither.
- `src/RpcCli.ts`: `RpcCli.make(group, { name, client, expose, headers? })` derives
  `comfy get-system-stats` and `comfy queue-prompt --workflow '{...}' --front true`, one
  subcommand per procedure in `expose`. Every command with a payload takes `--json '{...}'`, and
  flags override its fields. A reserved flag (`json`, `help`, `version`, `wizard`, `completions`,
  `log-level`), two fields with one flag, two procedures with one command name, or an `expose`
  entry the group lacks make every command die with a `DefinitionError`. `ProcedureFailed` sets
  `Runtime.errorReported` to `false`. `headers` runs before every call.
- `src/RpcMcp.ts`: `RpcMcp.layer(group, { client, expose, headers? })` registers the procedures in
  `expose` as MCP tools. A tool is named after its procedure tag, with any character outside
  `[A-Za-z0-9_-]` replaced by `_` (Alchemy's `<api>_<name>_<op>` prefix isn't needed while there is
  one group). A name over 64 characters, two tools with one name, or an `expose` entry the group
  lacks fail the layer with a `DefinitionError`. A success that isn't an object comes back as
  `{ value }`. By default each call forwards the MCP request's `authorization` header; `headers`
  replaces that.
- `src/RpcGuards.ts`: middleware for the host. `BearerToken` (with `layerBearerToken(token)`)
  fails a call without `authorization: Bearer <token>` with `Unauthorized`. `HideDefects` (with
  `layerHideDefects`) logs a defect with its cause and sends the caller `"Internal error"`. Add
  them with `ComfyRpcs.middleware(...)`. `ComfyHandlers.layer` serves the guarded group too,
  because handlers are keyed by tag, and `RpcTest.makeClient` runs the middleware in-process, so
  the CLI and MCP don't go around it.
- `test/RpcSurfaces.test.ts`: against a fake ComfyUI, checks:
  - the in-process client, a caller's prompt id, and the `PromptId` check;
  - both retry cases (queued before the connection failed: one POST; lost in transit: a second
    POST with the same id);
  - the bearer token check in-process, through the CLI's `headers` and through MCP's;
  - that `HideDefects` replaces a defect's message;
  - the CLI (flags, `--json` with an override, declared error and its marker, `expose`, a reserved
    flag);
  - the MCP tools (listing, `expose`, hints, success, error result, a cleaned name, `{ value }`,
    name clashes);
  - a streaming procedure through the CLI (one line per element) and MCP (progress
    notifications).

`tsconfig.base.json` now allows `effect/crypto` in `allowedUnstableApis`, for `SecureRandom`.

Not built yet: the WebSocket client and `Run`, binary results in the CLI and MCP, the host and
browser wiring, and the binaries.
