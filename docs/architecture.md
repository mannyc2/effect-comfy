# Architecture: one contract, many surfaces

Status: implemented in `packages/effect-comfy` (the contract, the client over ComfyUI's REST API and
WebSocket, the handlers with their `Reactivity` invalidations, `PromptState` and `QueueState`
reducers, and the host with `/rpc`, `/images` and `/previews`) and `apps/cli` (the `comfy` command),
tested against a fake ComfyUI that replays ComfyUI's message shapes. Next up: the Effect UI
multi-host spike (see [effect-ui-plan.md](effect-ui-plan.md)).
Everything here was checked against the vendored Effect source at `repos/effect` (effect@4.2.0) and
ComfyUI's source at commit `892d255`.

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

## What the Effect pieces are (4.2.0)

Effect 4 ships these inside the `effect` package itself; there is no separate `@effect/rpc`,
`@effect/cli` or `@effect/ai` to install. All of them are marked `@stability unstable` (the
`AgUi*` modules are `experimental`). The owner approved every unstable and experimental module,
so the lint rules that flag them are off.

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
- **On npm** since then: as `effect/ui` in Effect itself, with its hosts as `@effect/ui-*`. The
  private apps of this repo use them. The article lists RPC as a planned integration, and names a
  shared `HttpApi` for server rendering.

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

| Surface                          | Free?                                                                                                 | What it actually takes                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Frontend host (HTTP / WebSocket) | **Yes.**                                                                                              | `RpcServer.layerHttp({ group, path, protocol: "websocket" })` + a serialization layer + a platform HTTP server. Browser side: `RpcClient` over `BrowserSocket` or `FetchHttpClient`, and `AtomRpc.Service` for React/Vue/Solid, or Effect UI queries and commands that call the client ([effect-ui-plan.md](effect-ui-plan.md)). Streams, typed errors, interrupts and tracing go over the wire unchanged. JSON-RPC serialization and `OpenRpc.fromRpcGroup` cover non-TypeScript clients.                                                                                |
| In-process library               | **Yes.**                                                                                              | `RpcTest.makeClient(group)` or `RpcClient.makeNoSerialization`.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| MCP server                       | **No, but one generic adapter (about 220 lines, plus 300 lines of shared code) gets you most of it.** | Effect has no `RpcGroup → Toolkit` bridge. `RpcMcp.layer` builds one `Tool.make` per procedure from its schemas and annotations and registers it with `McpServer.toolkit`. Gaps it has to fill: a procedure without payload needs `Tool.EmptyParams`; streams have no MCP equivalent (it runs the stream, sends each element as a progress notification, returns `{ count, last }`); binary results need an image content mapper (not built yet).                                                                                                                         |
| CLI                              | **No, but the same kind of adapter (about 600 lines) gets you most of it.**                           | No schema-to-command derivation in `effect/cli`. `RpcCli.make` walks each payload struct: plain fields (those JSON writes as a string, number, boolean or literal, so a date, a URL or a bigint too) become `--flag value` decoded with `Schema.toCodecStringTree`, and a boolean field is a bare `--flag`; anything else takes JSON. Output is JSON (one line per element for streams). Good enough for scripting; a pleasant human CLI (positional arguments, progress bars, `--out file.png` for images) still needs per-command annotations or hand-written commands. |

The adapters are generic over any `RpcGroup`; nothing in them is ComfyUI-specific.

Caveats:

- **Instability.** Every module above is `unstable` in 4.2.0. The package already pins `effect`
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
  the host serves (see What is built). `ComfyHost` does this: every call needs the token.

## Mapping ComfyUI onto an RpcGroup

Each address is the one under `/api`. ComfyUI answers most of them without it too, logs a warning since
0.50.0 when it is asked that way, and says it will remove those. Three
are asked as they are: `/internal/logs/...` and the gallery's files under `/templates/...`, which have no
copy under `/api`, and `/ws`, which ComfyUI says stays where it is.

| ComfyUI                                                      | Procedure                                                                              | Notes                                                                       |
| ------------------------------------------------------------ | -------------------------------------------------------------------------------------- | --------------------------------------------------------------------------- |
| `GET /api/system_stats`                                      | `GetSystemStats`                                                                       |                                                                             |
| `GET /api/features`                                          | `GetFeatures` → `ServerFeatures`                                                       | every flag, those it does not type as they come                             |
| `GET /api/node_replacements`                                 | `GetNodeReplacements` → `NodeReplacements`                                             | 404 (an older ComfyUI) → `{}`; unreadable entries left out                  |
| `GET /api/object_info`, `/api/object_info/{class}`           | `GetObjectInfo({ nodeClass? })`                                                        | big; MCP should get a summarised variant                                    |
| `GET /api/models`, `/api/models/{folder}`, `/api/embeddings` | `ListModelFolders`, `ListModels({ folder })`, `ListEmbeddings`                         |                                                                             |
| `GET /api/view_metadata/{folder}?filename`                   | `GetModelMetadata({ folder, filename })` → `ModelMetadata`                             | 404 → `ModelMetadataNotFound`, which the folder's listing tells apart       |
| `POST /api/prompt`                                           | `QueuePrompt({ workflow, front?, promptId? })`                                         | 400 → `PromptValidationError`; outputs it leaves out → `Queued.nodeErrors`  |
| `GET /api/queue`, `POST /api/queue {delete \| clear}`        | `GetQueue`, `CancelQueued({ promptIds })`, `ClearQueue`                                |                                                                             |
| `POST /api/interrupt`                                        | `Interrupt({ promptId })`, or `Interrupt({ any: true })` for whatever runs             | `Tool.Destructive`                                                          |
| `POST /api/free`                                             | `FreeMemory({ unloadModels?, freeMemory? })`                                           |                                                                             |
| `GET /api/history`, `/api/history/{id}`, `POST /api/history` | `GetHistory({ promptId?, maxItems? })`, `DeleteHistory`, `ClearHistory`                |                                                                             |
| `GET /api/view?filename&subfolder&type`                      | `GetImage(ImageRef)` → `Uint8Array`                                                    | JSON carries it as base64; `RpcSerialization.layerSchemaBinary` avoids that |
| `GET /api/view?filename&subfolder&type`                      | `GetImageStream(ImageRef)` → stream of `Uint8Array`                                    | chunks of at most 64 KiB; stopping the stream closes the request            |
| `POST /api/upload/image`                                     | `UploadImage({ image, filename, subfolder?, type?, overwrite? })` → `ImageRef`         | multipart on the ComfyUI side; `UploadStream` takes the bytes as a stream   |
| `GET`, `POST /api/assets`                                    | `ListAssets({ tagsAll?, nameContains?, sortBy?, limit?, after?, ... })`, `UploadAsset` | needs `--enable-assets`; upload is multipart                                |
| `GET`, `PUT`, `DELETE /api/assets/{id}`                      | `GetAsset`, `UpdateAsset({ id, name?, userMetadata?, previewId? })`, `DeleteAsset`     | deleting leaves the file on disk                                            |
| `GET /api/assets/{id}/content`                               | `GetAssetContent({ id })`, `GetAssetContentStream({ id })`                             | as `GetImage` and `GetImageStream`                                          |
| `HEAD /api/assets/hash/{hash}`                               | `HasAssetHash({ hash })` → `boolean`                                                   | 404 → `false`                                                               |
| `POST /api/assets/from-hash`                                 | `CreateAssetFromHash({ hash, name?, tags?, ... })`                                     | needs `--enable-asset-hashing` too; a miss → `AssetBlobNotFound`            |
| `GET /api/tags`                                              | `ListAssetTags({ prefix?, includeUnused?, sortBy?, limit?, offset? })`                 |                                                                             |
| `GET /api/assets/tags/refine`                                | `RefineAssetTags({ tagsAll?, tagsAny?, tagsNone?, nameContains?, limit? })`            | tag counts on matching assets, most used first                              |
| `POST`, `DELETE /api/assets/{id}/tags`                       | `AddAssetTags({ id, tags })`, `RemoveAssetTags({ id, tags })`                          |                                                                             |
| `WS /ws?clientId=`                                           | `Run` and `Events` streams, below                                                      |                                                                             |
| `PATCH /internal/logs/subscribe`, `logs` (WS)                | `SubscribeLogs({ backlog? })` → stream of `LogEntry`                                   | `GET /internal/logs/raw` first with `backlog`; ComfyUI's own frontend's     |

### Streaming progress

ComfyUI reports progress over one WebSocket per `clientId`: JSON messages (`status`,
`execution_start`, `execution_cached`, `executing`, `progress`, `executed`, `execution_success`,
`execution_error`, `execution_interrupted`, and `progress_state` on newer servers) plus binary
frames for live previews and the text a node shows (a 4-byte event type, then the rest). The events
below cover every message ComfyUI 0.50.0 sends:

| ComfyUI                                            | `ServerEvent`                                  | Notes                                                                |
| -------------------------------------------------- | ---------------------------------------------- | -------------------------------------------------------------------- |
| `status`, `executing`, `progress`, ...             | `Status`, `Executing`, `Progress`, ...         | one case each, named after the message                               |
| `execution_error`                                  | `ExecutionError`, `ExecutionBlocked`           | the second for an `ExecutionBlocker`, after which the run carries on |
| `logs`                                             | `Logs`                                         | only once subscribed; `Events` leaves it to `SubscribeLogs`          |
| `feature_flags`                                    | `FeatureFlags`                                 | the answer to the client's own, after each connection                |
| `assets.seed.*` (nine)                             | `AssetsSeedStarted`, `AssetsSeedProgress`, ... | the scan of the model, input and output folders; to every client     |
| `asset_export`                                     | `AssetExport`                                  | to every client                                                      |
| `agent_status`                                     | `AgentStatus`                                  | with `--enable-agent`; to every client                               |
| `chat.waiting`, `chat.input_closed`, `chat.output` | `ChatWaiting`, `ChatInputClosed`, `ChatOutput` | from 0.49.0                                                          |
| binary 1                                           | `UnlabeledPreview`                             | to a client whose feature flags ComfyUI has not read                 |
| binary 2                                           | none                                           | an image not yet encoded, which ComfyUI sends as type 1              |
| binary 3                                           | `ProgressText`                                 | with its prompt from 0.48.0, for a client that asks (`featureFlags`) |
| binary 4                                           | `Preview`                                      | with its prompt and node                                             |
| any other text message                             | `Other`                                        | a custom node's own; a binary frame of another type is skipped       |

Two streaming procedures cover it:

```ts
const RunEvent = Schema.Union([
  Schema.TaggedStruct("Queued", { promptId: Schema.String, queueNumber: Schema.Int }),
  Schema.TaggedStruct("Started", { promptId: Schema.String }),
  Schema.TaggedStruct("Cached", { nodes: Schema.Array(Schema.String) }),
  Schema.TaggedStruct("Executing", { nodeId: Schema.String }),
  Schema.TaggedStruct("Progress", { nodeId: Schema.String, value: Schema.Int, max: Schema.Int }),
  Schema.TaggedStruct("Preview", { format: Schema.Literals(["jpeg", "png"]), image: Schema.Uint8Array }),
  Schema.TaggedStruct("Executed", { nodeId: Schema.String, output: NodeOutput }),
  Schema.TaggedStruct("Succeeded", { outputs: Schema.Record(Schema.String, NodeOutput) })
])

// Queue a workflow and follow it to the end.
Rpc.make("Run", {
  payload: { workflow: Workflow, previews: Schema.optional(Schema.Boolean) },
  success: RunEvent,
  error: Schema.Union([ComfyRequestError, PromptValidationError, PromptNotFound, RunFailed, RunInterrupted]),
  stream: true
})

// Every server event, for dashboards (queue size, other clients' runs).
Rpc.make("Events", { success: ServerEvent, error: ComfyRequestError, stream: true })
```

How the handlers do it:

- `ComfyConnection` owns one WebSocket (`effect/socket`) per client id, opened on first use. It
  decodes frames with `Schema`, publishes them on a `PubSub`, and reconnects with backoff (100 ms
  doubling, at most 5 s), publishing `Connected` each time. A try shares one `connectTimeout`
  budget across opening the socket and receiving ComfyUI's first message; a connection that closes
  within a second counts as a failed try too, so only one that stayed up reconnects at once and
  starts the backoff over. The `connectTimeout` and `reconnect` options of `ComfyConnection.layer`
  change both; `checkAfter` and `unreachableAfter` set how a stream following a prompt, and
  `QueueStatus`, check on ComfyUI (below). The layer dies with `InvalidOption` when any of the
  three durations is not a finite duration longer than zero, or `checkAfter` is not shorter than
  `unreachableAfter`.
  With `closeAfter` the socket closes once no stream has listened for that long (an `RcRef`), and the next
  one opens it again, so that a ComfyUI that stops when nobody is connected can stop.
  The socket's fiber has the context of the layer, not of the call that opens it, and no span above it:
  its log and its hooks belong to no request, and its probes make no span at all.
  A user name and password in `baseUrl` go out as `Authorization: Basic` (`internal/comfyAddress.ts`), since
  `fetch` refuses a URL that holds them and other clients drop them. They are in no request's URL, so in no
  log or span either.
  A call that nothing answers fails with `ComfyUnreachable`, which has no more to say, as a host passes it on.
  Why (no such host, a refused port, a bad certificate) is one debug line of the program that made the call,
  with the messages of the HTTP client's error and nothing else of it.
  ComfyUI's socket has no heartbeat and sends nothing while its queue is still, so a socket a
  tunnel, proxy or NAT dropped without closing would stay `Connected` (`internal/socketProbes.ts`). Once the socket has said
  nothing for `probeAfter` (30 s; `false` turns it off), the connection reads `GET /api/prompt`, which
  gives the queue as the `status` message does, and every `probeAfter` while the silence lasts. It
  ends the socket, as Effect's `RpcClient` ends one whose pings go unanswered, and reconnects at
  once when ComfyUI does not answer within `connectTimeout` (or answers 408, 429 or 5xx), or when
  two probes in a row, with nothing heard between them, find the socket behind: the queue is not
  the length of its last `status`, or a prompt ComfyUI took through this connection was sent after
  the socket last spoke. ComfyUI tells every socket of each change of its queue, so a socket that
  works cannot fall behind for two probes; a socket that speaks during a probe works, and an answer
  the connection cannot read says nothing. A socket that misses only other clients' changes, while
  the queue is back to the length it knows at each probe, goes unnoticed; a stream following a
  prompt still ends through its checks. `FakeComfy`'s own connection does not probe: its sockets
  cannot go half-open, and a test that moves a `TestClock` past `probeAfter` would pass the probe's
  timeout too before the fake could answer.
  `ComfyConnection.state` streams the socket's state (`Idle`, `Connecting`, `Connected`,
  `Reconnecting`, `GaveUp` when the `reconnect` schedule ends), from a `SubscriptionRef`, and the
  layer runs the `ConnectionHooks` it finds with `Effect.serviceOption` (`onConnect`, and
  `onDisconnect` after a connection that was up), named as `RpcClient.ConnectionHooks` are. A
  remote client provides those for its own socket to the host. No procedure reports the host's
  connection to ComfyUI: a call already fails with `ComfyUnreachable` when it cannot reach it.
- Each retry has one owner: `ComfyConnection` reconnects the socket, queueing posts again only
  after a lost answer (below), a stream following a prompt, and `QueueStatus`, check again while
  ComfyUI does not answer (below), and a remote `ComfyClient` reconnects its RPC socket, failing
  the calls made meanwhile with `ComfyUnreachable` rather than holding them. Nothing else retries,
  so a caller that wraps a call in `Effect.retry` owns that retry.
- `Events` sends `ServerEvent`, a closed union, so a client older than its host cannot decode a case
  added since: its stream ends there, with a defect, and its other calls go on. That is how a 0.0.4
  client's `Events` ends at `FeatureFlags`. A message no version has a case for is `Other`, but a
  message that gets a case of its own later ends the streams of the clients that knew it as `Other`.
- `Events` is not split by caller. A host has one client id, so each of its callers gets the events
  of all their prompts, text included (`ProgressText`, `ChatOutput`, and `ChatWaiting` with the
  chat's whole history), as `GetQueue` and `GetHistory` already give all prompts to each. It also
  gets what ComfyUI sends to every socket, such as the `ProgressText` of a node that names no client
  (`send_progress_text` without `sid`), whoever queued the prompt. A `Run` gives its own prompt's
  events only.
- A failed request is a `ComfyRequestError` whose `reason` is `ComfyUnreachable`, `ErrorStatus`
  or `InvalidAnswer` (`Effect.catchReason` picks one). Its messages are written in
  `internal/http.ts`, never taken from the `HttpClientError`, so no message names ComfyUI's
  address and a host does not pass it to its callers. An `ErrorStatus` also keeps the `body`
  ComfyUI answered with, as sent up to its first 4096 characters: its API documents few of its
  error answers, and the body says why it refused. A host drops the body, since an error page (a
  proxy's, say) can name ComfyUI's address, and drops Python `traceback` entries from validation
  reports (each node's issues in `nodeErrors`, on both rejected prompts and queued prompts with
  outputs left out, and a rejection's own `extraInfo`), jobs, and the data of custom nodes' messages
  (`Other`), so server paths stay off the wire while error types, messages, details and input names
  remain.
- An answer that breaks off is `ComfyUnreachable`, as one that never came: ComfyUI may have done
  what was asked, so a check is let go, and a lost `POST /api/prompt` looks its prompt up.
  `InvalidAnswer` is for an answer that came whole and is not JSON, or has another shape.
- ComfyUI's answers, messages, saved prompts and saved node lists are read with `internal/pythonJson.ts`: Python writes
  `NaN` and the infinities, which `JSON.parse` refuses, and one node's number must not make the
  whole history unreadable. They are read as `null`.
- A validation report is read part by part (`internal/wire.ts`), not with one schema: a custom
  node may write any `extra_info`, or an issue missing a field, and refusing the whole answer as
  an `InvalidAnswer` would hide which node failed. A field that cannot be read is `""` or left
  out, an issue that is not an object is dropped, and `extra_info` keys other than ComfyUI's own
  are kept under their names.
- `Run` owns only the prompt it queues itself, from the moment it posts it: when its stream stops
  before the prompt ends, a finalizer takes the prompt off the queue (`POST /api/queue` with `delete`)
  or, once it runs, interrupts it (`POST /api/interrupt` with its `prompt_id`). A prompt it found under
  the caller's id (another client's, or an earlier `Run`'s) is never cancelled, nor is anything
  while it is still looking the id up. A stream that failed because ComfyUI stopped answering
  leaves its prompt on the server only when the caller can find it again, by the caller's own id
  or the id `Queued` reported: a `Run` with that id follows it to its end. Otherwise the prompt is
  cancelled, so none is left that nobody can find. `WatchPrompt` leaves the prompt alone.
- Served by a `ComfyHost`, a `Run` whose caller's connection drops, or that the host stops as it
  shuts down, is treated as one whose ComfyUI stopped answering: its prompt is left when the
  caller can find it again, and cancelled otherwise. `RpcServer` interrupts the request fiber in
  each case, and marks only an interrupt the client sent (the caller stopped its stream) with
  `RpcSchema.ClientAbort`, which cancels as in process. The host provides that test to the
  handlers as a reference (`CallerGone`); in process nothing tells the two apart, so every
  interrupt cancels.
- ComfyUI sends a prompt's events only to the socket whose client id queued it, so `Run` sends the
  connection's client id with `POST /api/prompt`. It subscribes and drops stale events _before_ the
  POST, so no event of the new prompt is lost and none of an older one is mistaken for it.
- The prompt id is chosen before sending, so a POST whose answer is lost, or comes from a proxy that
  gave up (a 5xx other than 500, the one ComfyUI sends itself), is retried only after checking the
  queue and the history for that id: the workflow is queued once. ComfyUI reads a large workflow a
  part at a time, answers others in between and goes on when its caller has gone, so the id is looked
  for five times in a second and a half before it counts as lost, after the retry too. A call that is
  stopped during a POST does not wait for that: its prompt is looked for in the background, a stopped
  `Run` cancels it there, and the next call with the id waits until then. A caller's own prompt id is looked up before the first
  POST too, since ComfyUI queues an id it already has again; a caller that retries with the same id
  gets the prompt it queued before. Calls at once with
  one id take turns (`internal/gate.ts`), from the look-up until the post is answered, so the second
  finds the prompt the first queued; two processes on one ComfyUI cannot, and may still queue it
  twice. `Run` follows that prompt where it is: queued, running, or finished, to how it ended. One
  that was interrupted (as a `Run` that stops early interrupts its own) is queued again under the
  same id, which ComfyUI accepts. The history keeps the interrupted run until the new one ends, so a
  lost answer to that post is looked up ignoring that entry, and nothing in the history is believed
  while the queue has the id: a caller may give both runs one `queueNumber`. A stopped `Run` does
  not wait for ComfyUI, whose node only looks for the interrupt at its next step (a whole model load
  later at worst). So a `Run` made again at once waits for the cancel under way (`cancelGate` in
  `internal/prompts.ts`), and then for its prompt to leave the queue, if a stopped `Run` or
  `Interrupt` interrupted it from here, before it looks the id up. One that failed is reported as it
  failed; running it again takes a new id. The workflow is made, and a template's files uploaded,
  only when it is queued, so a retry of a `RunTemplate` that finds its prompt uploads nothing again.
  The workflow it sends for the files ComfyUI saves is made there too, since it names the uploaded
  files.
- Events are read in batches, through a `Queue` (`Stream.toQueue`): a take that times out
  consumes nothing, where one from the `PubSub` subscription would lose what it had taken.
  `executing` with no node (the end of a prompt), a reconnect, and, for prompts another client
  queued, a `status` message each ask for a `/history/{id}` check: the batch emits every event
  first (stopping at any error or interrupt) and then runs at most one check if the prompt has not
  already ended, which is how `WatchPrompt` learns that a prompt it cannot see the events of has
  finished. A stream that goes `checkAfter` (5 s) without news of its prompt (a step, or a check)
  checks as well, so a prompt still ends while the socket is down, or while it is busy with other
  prompts. A check (`internal/checks.ts`) reads the queue, then the history when the prompt is not in
  it. ComfyUI moves a prompt from one to the other in one step, so one in neither left the queue
  without running (deleted, or ComfyUI restarted), and the stream fails with `PromptNotFound`. One that
  runs gives `Started` with `found: true`, unless the stream has shown it running already, or its events
  came meanwhile. When a check finds the end, the events already queued are taken without waiting and their steps emitted
  first, so no `executed` before the end is dropped. `QueueStatus` reads the queue on a
  `status` message or a reconnect, and whenever `checkAfter` passes without a read, whatever
  other events come, so a read ComfyUI did not answer is made again while a prompt sends progress.
- The streams of a client share their reads of the queue (`internal/sharedRead.ts`), since each answer
  holds every workflow that waits: 200 idle runs make one read every `checkAfter`, and one after a
  reconnect. Another client or a host over the same connection makes its own, as it may send its requests
  another way. A stream takes only a read that began after it last heard something, so a prompt posted
  while ComfyUI was listing its queue is not taken for gone. A read that failed counts only for those who
  waited for it. One that hangs holds up the next for 5 seconds at most, so a run that is stopped can
  still take its prompt off the queue.
- Only the events that a stream waits for are put in its `Queue`. The others show that ComfyUI is there
  and are let go, or a stream that is read slowly, or no more, would hold every preview of everyone's runs.
- A check that ComfyUI does not answer, or answers with a status that means try later (408, 429,
  500, 502, 503, 504, as `HttpClient.isTransientError` decides), is let go until ComfyUI has gone
  `unreachableAfter` (30 s) without being heard from, counted from the last event or answer before
  the first such check. Events that come after do not reset it, so a proxy that passes the socket
  but fails every request still fails the stream, and a check gets only the time left, so one
  ComfyUI holds open without answering fails it too. Time is read from the monotonic clock, so a
  change of the wall clock moves no deadline. That clock may go on while a laptop sleeps or a
  browser freezes the tab, so a check that comes, or ends, more than `checkAfter` late starts the
  count again: a run is never given up without asking ComfyUI once more. The stream then fails
  with that check's `ComfyRequestError`, so a caller can retry, give up or report it; any other
  failed check fails the stream at once.
- Binary previews of type 1 carry no prompt id, so no `Run` emits them; type 4 previews carry it.

What each surface does with `Run`, with no extra code beyond the generic adapters: the CLI prints
one JSON line per event; MCP sends each event as a progress notification (a preview without its
bytes) and returns `{ count, last }`; a React component reads it as a pull atom via `AtomRpc`. Effect UI components watch
`WatchPrompt` instead, since a query must not queue work (see effect-ui-plan.md).

### Uploads named by their content

An app that edits the same photo many times, or an eval that loops over a dataset, would upload the
same bytes again for every run. `ComfyUploads` is a service over any `ComfyClient` (no new
procedure): `upload` names the file by the SHA-256 of its bytes (`Digest` from `effect/crypto`),
with the extension the bytes give (PNG, JPEG, WebP, GIF) or else the caller's file name's, and
sends it once. It sends no `overwrite`: ComfyUI writes nothing for a file of that name with the
same bytes, and never rewrites a file a queued prompt may be reading. The uploads it made are kept
in a bounded `Cache` (4096, without their bytes); uploads of the same bytes at the same time share
one request through a second `Cache` whose entries last as long as their request. The cache cannot
know that ComfyUI lost a file (a restart, a cleaned input folder), so it drops what was uploaded
before the `ComfyConnection` last connected, when one is provided, and `retryStale(effect)` runs
an effect that uploads and queues once more when ComfyUI refused it for a file `upload` named that
is gone (`custom_validation_failed`, `Invalid image file`, which `missingInputFiles` reads). A
pool's client needs nothing more: under `storage: "local"` the second upload records its backend
as the only holder, so the pool copies the file again where the workflow runs.

`ComfyUploads` deliberately stays on `UploadImage` and Web Crypto SHA-256 rather than switching to
or auto-selecting the Assets API. In ComfyUI 0.48.0 both `--enable-assets` and
`--enable-asset-hashing` are off by default, `GET /api/features` does not advertise hashing (and fails
with `BackendRequired` on a multi-backend pool), and workflow loaders such as `LoadImage` take a
file path rather than an asset id or BLAKE3 hash. Even with assets enabled, `POST /api/assets`
cannot replace `ComfyUploads`: it takes no `subfolder`, omits `preview_url` (leaving
`ComfySchema.assetFile` `None`) for non-previewable MIME types (such as `.exr` or `.gz`) or bytes
already stored under `models/`, and keeps bytes already in `output/` as `type: "output"`, which a
`storage: "local"` pool refuses to replicate across backends. `POST /api/upload/image` always produces a
loadable `input` `ImageRef`, skips disk rewrites on matching bytes, registers an asset automatically
when `--enable-assets` is on, and uses native Web Crypto SHA-256 without bundling pure-JS BLAKE3.

### Multiple ComfyUI servers

Multi-backend support is split into two optional subpaths above root `effect-comfy`, leaving root
single-server `ComfyClient` and `ComfyHost` completely unaware of clusters (exposing only generic
composable primitives such as `ComfyClient.withHeaders`, `ComfyError.isTransient`, `RpcGuards.RateLimit`,
and opt-in `healthEndpoints` on `ComfyHost`):

- **`effect-comfy/pool`** (in-process only, zero `HttpRouter` or auth tokens):
  - `ComfyBackends` builds one `Layer.fresh` bundle per validated `BackendId` inside a `LayerMap` (isolating
    each backend's `ComfyConnection`, `clientId`, WebSocket, and `specCache` while sharing platform services
    and a bounded live preview store), runs per-backend `FiberMap` monitors combining live WebSocket `Status`
    events with jittered `GET /api/queue` and `GET /api/system_stats` probes, and tracks health, circuit state,
    draining, and the calls in progress (`inFlight`) via `TxSubscriptionRef`. Each pooled write is a call with a
    number of its own (`internal/calls.ts`), kept in its backend's record, so ending it changes nothing on a
    backend registered anew under the same id. A `Run` whose prompt is in ComfyUI's queue is marked so
    (`inFlightQueued`), since the queue counts it too. A `QueuePrompt` holds its slot until the pool reads
    the backend's queue over its WebSocket, which it opens for that.
  - `ComfyRouter` ranks eligible backends in preference order by the `router` option of the pool's client or host
    (`leastLoaded` with optional Power of Two Choices, smooth weighted `roundRobin` over `TxRef`, `consistentHash`,
    `capabilityFilter`, `pinned`, or custom), composing atomically inside `Effect.tx` as the pool reserves a slot.
  - What sets a pool or a host up is an option of the layer that uses it: `router`, `promptDirectory`,
    `circuitBreaker` and `rateLimit`. They were layers once, and one provided in the wrong place did nothing and
    said nothing. A router and a directory are given as the effect that makes them, so what one needs (a
    `KeyValueStore`) is in the type of the pool's layer.
  - Opt-in circuit breakers (the `circuitBreaker` option of `ComfyBackends`, over `effect/persistence`) classify
    only transient failures (`ComfyError.isTransient`, but not a 500, which says that one of ComfyUI's handlers
    raised, and no user workflow errors). A call goes on to the
    next backend that the router ranked (`internal/failover.ts`): a read after any transient failure, a 500
    too, and a prompt only after one that surely did not queue it (never after a `POST /api/prompt` whose
    outcome is unknown). A stream goes on only until its first element, as its caller has the start of it then.
    A prompt also goes on when a backend refuses it for something that another may have (`internal/lacking.ts`):
    a node class, a value that isn't among an input's choices (a model), a node pack's gallery template. A
    refusal for anything else, or for that and more, is what each backend would say, and comes back at once. Only a
    value under a name that means no input there is no reason to stop: the node's version on the next backend may
    have that input. The pool doesn't keep in mind who lacked what, so a prompt that goes to such a backend first
    costs one refused request each time. Nor does it read each backend's `/object_info` beforehand: that is
    megabytes, and old as soon as a model is added. When no backend takes the prompt, the caller gets the error of
    the first.
    A node class whose definition fails is a workflow error too: ComfyUI answers 500 for it each time, but it counts as
    missing (`internal/nodeClasses.ts`), so `GetObjectInfo` for that class and a run of a template go on to a
    backend that has it, and the first one stays in use. When no backend has the class and one did not
    answer, or is not asked while its circuit is open, `GetObjectInfo` fails with that one's error, since it may
    have it.
    The 500 for a model folder that ComfyUI cannot read does not count either: `ListModels` gives what the
    other backends have.
    `PoolHooks` observe health transitions, route decisions, failovers, and which backend took each call in the
    end (`onRouteSettled`). They are attached to a pool that is there already (`PoolHooks.layer` needs
    `ComfyBackends`), as many as one likes, and the pool's one list of them (`internal/hooks.ts`) is what its
    probes and all its clients call. So they hear nothing of what the pool did before they were attached. The
    `hooks` option of one host or client adds to that list for the calls made through it (`internal/runtime.ts`). A
    layer that watches a pool is there once for that pool (`internal/oncePerPool.ts`), though two servers have it.
  - `PromptDirectory` tracks `PromptId -> BackendId`, and each file the pool knows of with every backend
    holding it, in memory, for so long and so many (`internal/boundedTxMap.ts`), with a copy in a
    `KeyValueStore` when it is to outlive the program (`internal/persistedTxMap.ts`), composing
    inside `Effect.tx` with the pool's slot reservation and a per-`promptId` queueing gate so retries and
    concurrent duplicates execute at most once across the fleet. `promptWrite` in `internal/dispatch.ts` has
    all that keeps a prompt from running twice, for `QueuePrompt`, `Run` and `RunTemplate`: the gate, the claim
    of a backend with the prompt's owner, and what a failed attempt gives back. The gate and the
    directory belong to the `ComfyBackends` service, in its one internal member, so every client of one pool shares
    them, also one built over a copy of the service, and no two pools do. The in-memory directory ends with
    the program, so a pool also records the prompt ids that each probe reads in a backend's queue (in any
    directory, but a prompt it has there already only every five minutes, as a store writes each to disk): after a
    restart, a prompt still queued is not made again on another backend. In a pool of several, the first prompt
    with an id waits for one read of each queue (`queueRead` in `ComfyBackends.ts`), whatever the backend's
    health, which it doesn't touch. A backend that doesn't answer it within `healthCheckTimeout` isn't asked
    again, so a prompt it has can still be made twice. One that ended meanwhile is known only to a durable
    directory, which `comfy serve` keeps by default when it has several backends.
  - A call about a prompt (`WatchPrompt`, `GetHistory`, `GetJob`, `CancelQueued`, `Interrupt`) goes to the
    backend the directory names, or else asks them all (`internal/promptLookup.ts`). A backend that does not
    answer may have the prompt, so unless another has it, that failure is the answer. "No such prompt" and
    "cancelled" are said only when every backend has answered: on the first a caller queues the prompt again.
  - A call that asks several backends (`askBackend` in `internal/scatter.ts`) counts one as unreachable once it
    has not answered for its connection's `unreachableAfter`. A ComfyUI that is frozen still takes connections,
    so without that each such call would wait for it, five minutes with undici.
  - `QueueStatus` and `Events` are the streams of the pool's backends as one (`internal/dispatchStreams.ts`),
    each from when its backend joins until it leaves. A backend whose stream fails is left out until it is
    up again, and only when all have failed does the pool's stream fail. An empty pool has an empty queue.
  - Under `storage: "local"`, uploads travel with the writes that load them. A write goes where the router
    puts it, as any other does; before it is queued on a backend (the first candidate, or each one failover
    moves to), every upload it loads that the backend lacks is copied there from a backend holding it: `GET
    /view` from the holder, then `POST /api/upload/image` under the same subfolder and name, at
    most four files at a time (`internal/replicate.ts`). The directory then records both backends. A keyed
    gate on `ComfyBackends` (`copyGate`, file and target) makes concurrent writes needing one file on one
    backend copy it once, and a later write finds it recorded and copies nothing. A copy that fails is a
    pre-queue failure: the write moves to the router's next candidate, and fails with `UploadNotCopied` (the
    file, both backends, the step and its cause; a 502 at the `ComfyClient` boundary) only when none is left.
    A copy whose write to the target failed counts against the target's circuit; one whose read failed
    counted against the holder's. The pool reads file names from node inputs (an editor workflow's widget
    values) and template params, and keys each file by its subfolder written one way, since ComfyUI echoes an
    upload's `pets/` where a run names `pets/cat.png`.
    - Pinning a write to the backend holding its uploads is no longer the pool's choice: the router's ranking
      (load, health, tags, model affinity) matters more than copying an image of a few megabytes, and a
      caller who wants the holder still names it with `x-comfy-backend` (`PoolRouting.withBackend`).
    - Only input-folder files are copied. The pool goes by its record of who has a file, and asks nobody
      then. For one it has no record of (it started again, the record is over a day old, or the file came
      another way), it asks the backends in use, with one `GET /view` each that ends after the first bytes
      (`holdersOf` in `internal/scatter.ts`). When several have it, it reads the file from each once to compare,
      and when they differ, or one can't be read, the write fails with `BackendRequired`: it would load one or
      the other by where it runs. Each has 5 seconds to answer. The questions pass the circuits by, as a backend
      that is slow to say is not out of order. The answer is recorded when each backend of the pool has given
      one, so that no copy replaces a file nobody was told of. When a backend that couldn't say has a file of
      that name after all, ComfyUI gives the copy another name, and the write goes to the next backend.
    - It asks only for names that end as an image, a video, a sound or a 3D model does, so prompts and model
      names cost nothing. It asks nobody in a pool of one, nor for a write that names its backend, which loads
      what that one has. A file of a template's workflow is left out, neither asked for nor copied, when
      `params`, `uploads` or a default of the settings take its place (`filesNamedBy` in
      `internal/uploads.ts`). The API format says which input a value is. The editor's does not without
      ComfyUI's definitions, so there a node that is given one file is taken to load none of its own. A file no
      backend holds is left to ComfyUI, which reports it missing as it would without a pool.
    - A call that runs a saved template has only its path. With `userdataBackend: "shared"` any backend may run
      it, so the pool first reads it, from whichever backend in use answers first (`savedWorkflow` in
      `internal/scatter.ts`), and then runs what it read. One saved on a single backend runs there, and
      loads that backend's own file of a name when it has one: the pool doesn't look into it, nor into a gallery
      template.
    - A backend may also report a file missing that the pool has on record there, when its container was made
      anew at the same address, or that the pool didn't ask for. The pool then asks who has the file (those on
      record, when there is a record), copies it there when it is one file, and sends the prompt once more. Runs
      refused so at once do that one after another, so the file is copied once.
    - Outputs and temp files are never copied, since each backend numbers its own outputs from 1 and a copy
      would replace one of them: a write loading outputs the pool knows of is offered to the router only among
      the backends holding all of them.
    - So one output name can be a different picture on each backend. Every answer that lists outputs (run
      events, history, jobs, `Events`) names the backend on each file, `ImageRef.backend`
      (`internal/fileOrigins.ts`), and `GetImage`, `GetImageStream`, `UploadMask` and the host's
      `/images/:filename?backend=` read it there. For a ref without one, the directory keeps every backend that
      made a file of the name, and with no record the pool asks them all, each for up to its
      `unreachableAfter`, as it asks for the picture of a mask that none had within 5 seconds. When there are
      several, the call fails with `BackendRequired`, which carries the `file`, rather than give one of them. A
      workflow names an output as text (`ComfyUI_00001_.png [output]`), where no backend fits, so a run that
      loads such a name fails the same way unless it is pinned. Under shared storage a name is one file, and
      `backend` is ignored.
    - An upload's name is one file in the whole pool (`internal/uploadNames.ts`). ComfyUI stores a different
      file under a free name (`photo (1).png`) unless told to overwrite, but sees only its own folder. So an
      upload without `overwrite` goes first to a backend that has a file of its name, and the pool compares its
      bytes with the holder's file, up to the first that differ. Without a record, it asks who has one, as for a
      run. When they differ, it puts the start of the SHA-256 of the bytes into the name
      (`photo-3fa9c1d27be04a65.png`): no other file has that name anywhere, so nobody is asked about it, and the
      same bytes get it again. ComfyUI's numbers would have to be asked for one by one. A mask gets random
      characters instead, as ComfyUI stores it with its picture. Uploads of one name are stored one at a time. A
      pool of one leaves the name to ComfyUI.
    - A copy replaces another file of its name only when the upload was sent with `overwrite`, which means the
      file of that name on every backend. The record keeps that (`ArtifactRecord.replaces`), also in a store,
      until the file is uploaded without it.
      Otherwise the backend may have a file that nobody was told of: it was out of use or didn't answer when
      the upload was stored, or the file got there another way since. That file stays as it is, and the run goes
      to the next backend, or fails with `UploadNotCopied` where there is none. So the backend is asked for the
      file before it is sent such a copy. ComfyUI would store the copy under another name, and be sent it again by
      each run that is to go there.
    - Limits: the pool cannot tell when a backend's disk was wiped, until
      ComfyUI reports a file missing. It can when the id came to name another server (`register`, `update`):
      that one is believed to have only the uploads it was given since, unless no other backend has the file
      (`internal/fileHolders.ts`). A re-upload under the same name on the same backend during a copy is not
      seen; an artifact entry 0.0.3 persisted with one backend is dropped when `PromptDirectory.keyValueStore`
      hydrates.
  - `PoolAffinity` decides the affinity key `ComfyRouter.consistentHash` places a write by. Each loader input that
    names a model file has a tier (`model`, `encoder`, `vae`, `processor`, `adapter`, heaviest first);
    `builtinLoaders` covers ComfyUI 0.46.4's loaders, DynamicGroup rows such as `loras.*.lora_name` included,
    and ComfyUI-GGUF's. By default only `model` and `encoder` files make the key, so a workflow that changes
    its LoRA, VAE or ControlNet stays on the GPU holding its base model; a workflow loading neither keys on
    the heaviest tier it loads. The key is `<tier>:<file>` parts, sorted and joined, so node ids and loader
    classes play no part. The router's `affinity` option sets the tiers and adds a custom node's loaders
    (`PoolAffinity.make`). The router reads it for a `Run`'s workflow, and has it as its own `affinity`, by which
    the pool makes the key of a `RunTemplate`.
  - A `RunTemplate` without `x-comfy-affinity`, under a router that has an `affinity`, is described on one
    backend before it is routed, so its model loaders give it the key a `Run` of the same workflow gets.
  - `PoolRouting` defines `x-comfy-backend`, `x-comfy-tags`, and `x-comfy-affinity` header helpers
    (`withBackend`, `withTags`, `withAffinity` built over `ComfyClient.withHeaders`) and the `Routing` RPC
    middleware carrying typed `PoolError`s (`UnknownBackend`, `NoAvailableBackend`, `BackendRequired`,
    `UploadNotCopied`).
  - `ComfyPool` exposes `PooledRpcs`, `layerHandlers`, in-process `PoolClient` (`layerClient`), and
    location-transparent in-process `ComfyClient` (`layerComfyClient` / `toComfyClient`) with no HTTP/WS hop.
  - `PoolLifecycle` adds a backend that comes and goes (an autoscaled or rented GPU) once its ComfyUI is
    ready and warm, and removes it once it is idle, through the pool's own checks rather than new ones.
    `join` registers it draining (`DynamicComfyBackends.register` with `draining: true`, so its record
    is draining from the start and no write reaches it before it is ready), waits until
    `refreshCapabilities` (outside the circuit breaker) answers with the node classes asked for, which
    also fills the cache `capabilityFilter` reads, then resets its circuit and probes it, so it enters
    rotation `Healthy` rather than `Unhealthy` from the probes that failed while it booted. Its warm-up
    runs on the backend's own connection, not through the router, and loads the models the workflows use,
    which `eagerConnect` (a WebSocket opened early) does not. A backend not ready in time, or whose warm-up
    fails, is deregistered, unless the id was registered again meanwhile: a join undoes only its own
    registration. `leave` drains the backend, waits until no pooled call holds it (`inFlight`)
    and its queue is empty, then deregisters it, if it is still the registration it began with and still
    draining (`Registration.deregisterDrained`); a wait that runs out leaves it draining, and `undrain` ends
    the wait.
- **`effect-comfy/host`** (thin HTTP/WS gateway & cluster control plane over `effect-comfy/pool`):
  - `MultiHostRpcs` wraps `ComfyPool.PooledRpcs` inside `RpcGuards.RateLimit`, `RpcGuards.BearerToken`, and
    `RpcGuards.HideDefects`. On a host with an `adminToken`, `BearerToken` lets the user token make the calls
    whose `RpcGuards.Access` is `"user"` and keeps the rest for the admin token: `SubscribeLogs`,
    `DrainBackend`, `UndrainBackend`, `ResetCircuit`, and any call that does not say. `MultiHost.layer` mounts
    `/rpc` (merged with `ClusterRpcs.HostAllClusterRpcs`), pooled `/images/:filename`, `/previews/:promptId`,
    `/healthz` + `/readyz`, optional `sessionPath`, and pinned `/backends/:backend/{rpc,images/:filename}`
    routes, sharing transport assembly with `ComfyHost` via `internal/host.ts`.
  - `ComfyClient.layerRemote` / `layerRemoteHttp` call it as they call a `ComfyHost`, and give a pool's errors
    as a `ComfyRequestError` with a status. `ComfyPool.layerRemote` / `layerRemoteHttp` provide `PoolClient`,
    which keeps them typed for `Effect.catchTag`. `ClusterControl.layer` / `layerRemote` / `layerRemoteHttp`
    watch and manage the pool.
  - `HostObservability.layerMetrics` counts what `PoolHooks` tell in Effect's `Metric` (`comfy_host_routes_total` has
    each routed call once, on the backend that took it, so after a failover too) and keeps gauges of each
    backend. `layerPrometheus` is `layerMetrics` with a page for Prometheus, `GET /metrics`.

## Recommended layout

This section is about modules. For folders and packages, see [repo-layout.md](repo-layout.md).

The contract decides the operations; the client keeps its plain service API.

- `ComfyRpcs` (contract): schemas, errors, `Rpc.make` definitions, annotations. No I/O.
- `ComfyEvents`: the WebSocket messages as a `Schema` union, and the frame decoder.
- `ComfyConnection` (service): ComfyUI's address, the client id, an `HttpClient` relative to the
  server, and the event `PubSub`.
- `ComfyHandlers`: `ComfyRpcs.toLayer`, one handler per procedure, over `ComfyConnection`.
- `ComfyClient` (service): its shape is derived from the contract,
  `RpcClient.RpcClient.Flat<RpcGroup.Rpcs<typeof ComfyRpcs>>`, so signatures are never written
  twice, and every layer fails only with the declared errors. These layers provide it:
  - `ComfyClient.layer`: the handlers in-process (`internal/inProcess.ts`, the wiring
    `RpcTest.makeClient` wraps, set so a defect fails only its own call), talking to ComfyUI
    directly. This is what most library users want.
  - `ComfyClient.layerFromConnection`: the same, over a `ComfyConnection` provided from outside,
    so the client and a `ComfyHost` can share one WebSocket and client id. The layer is fresh, as are the
    host's, a pool's client and `ComfyUploads.layer`: memoized, one over a second ComfyUI would be the first
    one's, and a host would answer with the client's handlers, which hide no traceback from its callers. What must
    be there once for a connection, the turns of calls with one prompt id and the hold on ComfyUI's log, is in a
    memo map that the connection carries (`internal/oncePerConnection.ts`).
  - `ComfyClient.layerReplacing`: the same wiring in front of any other `ComfyClient`. It answers the
    procedures the caller replaces and passes every other call on. The layer is fresh, its handlers
    included, so such clients stack, and one such layer can go in front of two servers' clients: the
    handlers hold the client underneath, and memoized they would answer for the second client with
    the first one's server. A `ComfyHost` builds its own handlers and does not take replaced ones.
  - `ComfyClient.layerRemote`: `RpcClient.make` over a WebSocket to a `ComfyHost` or a `MultiHost`,
    mapping what only a host fails with into `ComfyRequestError`: a refused token is an `ErrorStatus`
    401, a host that cannot be reached `ComfyUnreachable`, and a pool's own errors have a status each. A
    protocol defect stays a defect. The host refuses the upgrade itself with 401, which no `WebSocket`
    reports, so with an `HttpClient` provided the client asks the host once over HTTP after the socket
    fails to open; without one, a refused token reads as `ComfyUnreachable`. The client gives a host up that
    has said nothing for 30 s, where Effect's allows 5: the answer to a ping waits behind the message before
    it, so that is also how long a large answer, such as all node classes, may take over a slow network.
- `ComfyHost`: `RpcServer.layerHttp` at `/rpc` over WebSocket, serving `HostRpcs` (the contract
  behind `RpcGuards.BearerToken` and `RpcGuards.HideDefects`). A `Run` whose caller's connection
  drops keeps its prompt when the caller can find it again (above).
- `RpcCli` (`effect-comfy/cli`), `RpcMcp` (`effect-comfy/mcp`): the generic adapters. They could
  later move to their own package, since they work for any `RpcGroup`.
- One binary, `comfy` in `apps/cli`, with `@effect/platform-node`: the derived subcommands, `run`,
  `mcp` and `serve`. It is published on its own, as `effect-comfy-cli`, so the library brings no
  platform: `effect` is the only peer dependency it always needs, and drawing has four optional ones.

## What we take from Alchemy

Sources: `alchemy` 2.0.0-beta.88 (already our release tool, so its source is in `node_modules`)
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

**Borrow** (items 1 to 7 are built, as What is built describes; item 8 waits for the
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
   unknown returns that id so the retry can't apply the write twice. ComfyUI's `POST /api/prompt` now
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

## What is built

Workflow templates, saved workflows and a typed builder are designed in
[workflows.md](workflows.md), and built (its steps 1 to 5), except shipping core node types as
`effect-comfy/nodes`.

Paths are under `packages/effect-comfy/` unless they start with `apps/`. The root modules are the
`effect-comfy` entry point; each folder under `src/` is a subpath (`src/graph/` is
`effect-comfy/graph`).

- `src/ComfyRpcs.ts`: 52 procedures (the table above, plus
  `SearchNodes`, `SuggestNodes`, `ListModelFolders`, `ListJobs`, `GetJob`, `UploadMask`, `Run`,
  `WatchPrompt`, `QueueStatus`, `Events`, and the template and saved workflow procedures in
  [workflows.md](workflows.md)), annotated with `OpenRpc.Description` and MCP hints, plus
  `ReactivityKeys`. `QueuePrompt` and `Run` take an optional `promptId` (`NewPromptId`),
  `outputs` (`partial_execution_targets`), `queueNumber`, `extraData`, and `workflowMetadata`;
  `GetImage` accepts an optional `channel` (`rgb` or `a`, which ComfyUI writes anew as a PNG).
  `GetModelMetadata` reads a `.safetensors` file's `__metadata__` (`ComfySchema.ModelMetadata`, a
  record of strings). ComfyUI answers 404 for every reason it has none, so on a 404 the handler lists
  the folder (`/models/{folder}`, under the name ComfyUI's `map_legacy` gives `unet` and `clip`) to
  fail with `ModelMetadataNotFound` saying which is missing: the folder, the file, or its metadata. A
  pool asks its backends, eight at a time, up to the first that has the file, since each keeps models
  of its own; when none does, it fails as a backend that could not answer did, or else with the
  `ModelMetadataNotFound` that found the most.
  `SuggestNodes` ranks the classes of `/object_info` by what other workflows link to an output or input ("What
  to link to a node" in [workflows.md](workflows.md)). A pool asks its backends for it in the same way, and
  `NodeSlotNotFound` says whether the class, the input or the output is missing, and what there is.
  `GetFeatures` reads `/features` (`ComfySchema.ServerFeatures`): the flags it types
  (`supports_preview_metadata`, `max_upload_size`, `node_replacements`, `assets`) when they have that type,
  and every other flag as it comes, since custom nodes and newer servers add their own. A pool of
  several asks which backend to read (`BackendRequired`), as each server has flags of its own.
  `GetNodeReplacements` reads `/node_replacements` (`ComfySchema.NodeReplacements`): for each old
  class, the classes ComfyUI would load in its place, with the widgets the old one had and how its
  inputs and outputs map. Custom nodes register replacements by hand, so a replacement or mapping
  it cannot read is left out rather than failing the rest, and a ComfyUI without the route (404)
  replaces nothing, so the answer is `{}`; the `node_replacements` flag says whether the server
  has the route. A pool merges every backend's, each old class with each new class once, in the
  order the pool lists the backends.
  `SubscribeLogs` follows ComfyUI's console log: `PATCH /internal/logs/subscribe` for the
  connection's client id, then each write ComfyUI sends in a `logs` message (`ComfyEvents`'s
  `Logs`, which `Events` leaves out), after the writes `GET /internal/logs/raw` holds (300 by
  default) when `backlog` is true, without the ones that come both ways. The streams of one
  connection share one subscription (`internal/logs.ts`, an `RcRef`): the first subscribes, the
  last to end or be interrupted unsubscribes (`enabled: false`), and while one runs the
  connection subscribes again each time its socket connects again, since ComfyUI drops a client id
  whose socket is gone, and every subscription when it restarts; what it wrote meanwhile is lost.
  These are routes ComfyUI keeps for its own frontend and says not to depend on. A pool of several
  asks which backend's log to follow, as interleaving two servers' writes would cut their lines
  apart, and a host serves it only to its `adminToken` when one is set, since the log holds
  every prompt's text and the server's paths.
  `GetImageStream` is `GetImage` as the bytes arrive, for a file too large to hold whole: the handler
  cuts what the transport gives into chunks of at most 64 KiB, so through a host each is one small
  message, and the host reads from ComfyUI only a few chunks ahead of the caller (a WebSocket client
  acknowledges each chunk; over HTTP the host holds a bounded buffer of them). Stopping the stream aborts the
  request to ComfyUI. A pool pinned to a backend opens it there; under shared storage it routes the
  read and hands it to the next backend when one fails before its first chunk; under local storage it
  finds the backend holding the file as `GetImage` does, pulling each backend it asks up to its first
  chunk, and closes the request of any other that answered with the file too. `comfy get-image` writes
  the stream to `--out` as it arrives.
  The asset procedures follow ComfyUI 0.48.0's `app/assets/api/routes.py`: records of the files ComfyUI
  has, each with a name, tags, a BLAKE3 hash and metadata of the caller's own. The API is off unless
  ComfyUI runs with `--enable-assets`, which `--windows-standalone-build` turns on too (`GetFeatures`'s
  `assets` flag says whether it is), and each procedure then fails
  with `AssetsDisabled`. `src/internal/assets.ts` tells ComfyUI's refusals apart by the `code` of its error
  envelope: `AssetNotFound`, `AssetFileMissing`, `AssetBlobNotFound`, and `AssetRefused` with the code for
  what the caller got wrong; an answer without an envelope, or a 5xx, stays a `ComfyRequestError`. ComfyUI
  can filter the list by tag and by name, not by MIME type or hash; `HasAssetHash` looks a hash up.
  `ComfySchema.assetFile` gives the `ImageRef` of an asset in the input, output or temp folder, whose
  `filePath` a `LoadImage` takes: a node takes no hash and no asset id. Output `ImageRef`s (from
  `executed` events, `Run`, `WatchPrompt`, `GetHistory`, and `ListJobs`/`GetJob` `previewOutput` and
  `outputs`) carry `id: AssetId` when assets are enabled, and omit it when assets are off. `UploadImage` and `ComfyUploads`
  stay on `/upload/image` (see "Uploads named by their content"), since assets are off by default and
  `POST /api/assets` cannot guarantee a loadable `input` path for every file or subfolder. In a pool each backend has records of its own:
  a call by id goes to the backend that has the asset, the first page of a list and the tags are merged
  (a later page asks which backend, `BackendRequired`), an upload goes to one backend, the one with the
  preview when it names one, and `CreateAssetFromHash` to one that has the bytes.
- `src/UploadStream.ts`: uploads whose bytes come as a `Stream`. Effect RPC sends a payload as one
  message, so no call through a host or pool can stream one. `UploadStream.direct` streams the file
  to `POST /api/upload/image` over a `ComfyConnection` as `multipart/form-data` (written by
  `internal/multipart.ts` as `fetch` encodes a form, so a name gets the escapes it would get there),
  holding one chunk at a time; it needs a runtime that streams request bodies (Node, Bun, Deno; not a
  browser, since Chrome streams them only over HTTP/2). `UploadStream.buffered` collects the stream
  up to a `maxBytes` the caller picks and sends it with `UploadImage` through any `ComfyClient`,
  failing with `UploadTooLarge` past it. ComfyUI refuses an upload over its `--max-upload-size`
  (100 MiB by default) either way.
- `src/ImageInfo.ts`: an image's format, width and height read from its header, with no decoder and
  no dependency: PNG (`IHDR`), JPEG (the frame header, read as Pillow scans the markers), WebP
  (`VP8 `, `VP8L` and the `VP8X` canvas) and GIF (the logical screen). The size is the one ComfyUI's
  `LoadImage` gives after `ImageOps.exif_transpose`, so an EXIF orientation of 5 to 8 (from a JPEG's
  first `Exif` segment, a PNG's `eXIf` before `IDAT`, or a `VP8X` file's flagged `EXIF` chunk)
  swaps them. `fromBytes` reads a buffer; `fromStream` reads the start of a stream, such as
  `GetImageStream`'s, drops what it skips as it comes, and stops the stream at the header's end.
  Bytes it cannot read fail with `UnreadableImage`, whose `reason` is `unknown-format`,
  `truncated` or `malformed`.
- `src/ComfyError.ts`: the errors the procedures declare, and readers of a validation report
  (`validationIssues`, `missingInputFiles`, `missingNodeClasses`, `invalidChoices`,
  `formatValidationError`) and of a node's failure (`isOutOfMemory`). The report itself is
  `ComfySchema.NodeErrors`, shared by `PromptValidationError`, `Queued` and `PromptState`.
- `src/ComfyEvents.ts`, `src/ComfyConnection.ts`: the WebSocket messages (including
  `progress_state` per-node/subgraph updates) and the connection (with optional custom `headers`
  sent on HTTP and WebSocket upgrade requests), as "How the handlers do it" describes. Every
  message ComfyUI itself sends has a case of its own ("Streaming progress" lists them), and a message
  of a type the module does not know, such as a custom node's own, is an `Other` event with its type
  and data. The connection carries the program's `Reactivity`, and invalidates every key of
  `ComfyRpcs.ReactivityKeys` in one pass each time its WebSocket connects, the first time too, since what a query read before may be out of date.
  `layer` provides Effect's own `Reactivity.layer`, as `SqliteClient.layer` and `Atom.context` do, so
  layers built together share one instance; `layerWithoutReactivity` (and `ComfyBackends`') takes the one
  it is given.
- `src/PromptState.ts`, `src/QueueState.ts`: pure snapshot reducers folding `RunEvent` (including
  cumulative `nodes` from `ProgressState`) and `QueueStatus` streams for live UIs and optimistic
  queue updates. A prompt's state is a union, `Queued`, `Running`, `Succeeded`, `Failed` or `Interrupted`,
  each with only the fields that are true of it, so it is what a page shows and nothing else. What the
  next event is read with stays in the fold (`Folder`) and is never sent. There is no state before the
  first event: an Effect UI query that renders on a server settles on the first one it gets, so a
  made-up one would be the page.
- `src/internal/runTracker.ts`: which nodes of a run are running, since when, and the steps they report,
  for `PromptState`, `ComfyTrace` and the run records. That comes
  from the states in `ProgressState`, since ComfyUI runs nodes that wait on an API at the same
  time, and is kept by display id, which is the workflow's node for each copy a loop makes. A
  server that sends no states is timed from one `Executing` to the next. A step rate counts from the first
  step of a bar, so that loading a model is not counted. Given the workflow, a prompt's state names the
  node that runs and carries `overallProgress`, the share of the workflow
  done: a node counts once until it reports steps and then by its steps, a cached node counts as
  done, and the share never moves back. Only the workflow's own ids count: a
  node in a loop is one node whatever the number of turns, which ComfyUI does not tell, and is done
  when the node that starts the loop is. `finishedNodes` lists the nodes that ran to the end.
- `src/ComfyHandlers.ts`: every procedure against ComfyUI's REST API and WebSocket, invalidating
  the `ComfyRpcs.ReactivityKeys` of what a write changed in the connection's `Reactivity`. That is in
  `src/internal/operations.ts`, which each backend of a pool runs too, so a pool invalidates once, as one
  ComfyUI does. A write to one asset invalidates `{ [assets]: [id] }`, which Effect hashes to both
  `comfy/assets` and `comfy/assets:<id>`. `QueuePrompt`
  and `Run` always send a `prompt_id` (the caller's, or a fresh UUID from `SecureRandom`) and the
  connection's `client_id`. When the request fails in transit, they look the id up in `/queue`
  and `/history/{id}` and post again only when the id is in neither. While it is not answered they
  look every `checkAfter`, and go on once ComfyUI has the prompt. `RpcServer` opens a span
  for each call, named after the procedure; the handlers add `comfy.*` attributes to it (ids,
  counts, sizes, flags, a node class or model folder asked for), never a workflow's values, a
  prompt's text, a file's bytes or the name of a file or saved workflow. Effect's HTTP client
  spans under it redact `/view`'s `filename` and `subfolder` and are not made for `/userdata/`
  requests, whose path names a saved workflow. The attributes come from `src/internal/callDetails.ts`,
  which wraps the pool's handlers too. It goes around the pool's own, not around each backend's: a call
  that asks every backend, or copies an upload to one, runs several procedures under one span, and the
  last would overwrite the others' details. The pool adds which backend did the work, as
  `comfy.backend`, or `comfy.backends` when several share it. `pool/internal/scatter.ts` names a backend
  where it is leased for the call itself, not where it is only asked whether it has something.
- `src/ComfyTrace.ts`: `run`, an opt-in stream combinator that turns a run's `RunEvent`s into
  spans: `comfy.run`, `comfy.queue_wait` until ComfyUI starts the prompt, and a
  `comfy.node.<ClassType>` each time a node runs (`comfy.node` when no workflow names its class) with
  `comfy.node_id`, `comfy.cached`, `comfy.steps`, `comfy.duration_ms` and
  `comfy.steps_per_second`, timed by when each event arrives. Which nodes run is read as for
  `PromptState` (`internal/runTracker.ts`), so a node's spans add up to its `nodeMs`: one for each
  turn of a loop, and one over the whole loop for the node that starts it. A failure or interruption
  ends the open spans with it. It wraps any stream of `RunEvent` (`ComfyClient`, a pool, a remote host).
- `src/records/` (`effect-comfy/records`): a file for each run, that says how it went. `RunRecorder.record` is
  an opt-in stream combinator like `ComfyTrace.run`. It reads events the same way (`internal/runTracker.ts`)
  and hands each one to a detached fiber that folds and writes, so a slow disk never holds up the run. What may be written is decided in one file, `internal/hiding.ts`. `RunRecords` keeps the
  files: each is written whole and renamed, so runs at the same time need no lock. `RunHistory` compares one
  record with the others and gives what it finds as data. With `RunNotes` in the context a record also has what the
  `effect-comfy-bridge` add-on noted inside ComfyUI, which `RunInside.spent` divides into parts, and `RunProfile` what the GPU did in two steps, when the run asked for that. `internal/facts.ts` reads each record once, and
  records with the same nodes share them (`internal/shapes.ts`), so comparing a few hundred is fast.
  `internal/pairing.ts` finds which node of the one run each node of the other is, by its place and not only
  by its id. `internal/groups.ts` puts the nodes that only one of them has into groups that can be left out by
  themselves, and `internal/comparing.ts` says what differs. What an input can do to a run is in one file,
  `internal/inputs.ts`, what a difference can cost in time in another, `internal/costs.ts`, and in memory in
  `internal/memory.ts`, which takes how much of a model is kept from `internal/precision.ts`.
  `internal/sent.ts` tells what the prompt of a run was for, which isn't always known when the run only found it,
  and `internal/results.ts` which runs were to give the same and which gave it. Both are there so that
  nothing is offered to be made twice. `internal/troubles.ts`, `internal/slowness.ts` and `internal/apart.ts`
  draw the conclusions, and only `RunWords` has words for them. `docs/run-records.md` says what is shown, where
  the files are, what runs tell about each other and how to change the format, and `docs/run-history.md` how
  `RunHistory` decides.
- `src/ComfyClient.ts`, `src/ComfyHost.ts`: the client's layers (`layer`, `layerFromConnection`,
  `layerReplacing`, `layerRemote`, and `layerRemoteHttp`) and the host. Both `ComfyHost.layer` and remote clients
  accept an optional `serialization` layer (default `RpcSerialization.layerJson` for WebSocket,
  `RpcSerialization.layerNdjson` for HTTP, or `RpcSerialization.layerSchemaBinary()` for binary
  transfers) and custom `headers`. `ComfyHost.layer` supports `protocol: "websocket" | "http"`,
  accepts bearer auth on `/rpc`, and the `HttpOnly` session cookie (`comfy_host_token`, an
  HMAC of the token, never the token itself) there too with `cookieAuth: true` (with same-origin +
  `allowedOrigins` CSWSH/CSRF protection at the HTTP layer before WebSocket upgrade or HTTP RPC
  dispatch; no CORS). It answers a WebSocket upgrade without the token (or the cookie) with 401
  and does not upgrade it. Over HTTP it reads the token before the body, which it caps at
  `maxBodySize` (100 MiB by default), and at 64 KiB (or `maxBodySize`, if smaller) for a request
  without the token in its headers, whose calls the RPC middleware checks one by one. The cap
  covers the request body alone: the handlers read ComfyUI's answers without it. It optionally mounts a `sessionPath` login/logout route
  (`ComfyHost.layerRequireLogin` puts an app's own routes, such as its pages, behind the same check), and serves
  auth-gated `GET /images/:filename` (proxying `/view` with `channel`) and
  `GET /previews/:promptId` (serving the latest cached preview per prompt), which take the
  bearer token or the session cookie. With `healthEndpoints: true`, `/readyz` reports whether
  ComfyUI answered `GET /api/system_stats` (checked at most every five seconds, one check at a time)
  and its WebSocket has not given up since it last connected; a socket that gave up is reopened
  when ComfyUI answers, and the host is ready again once it connects. `/healthz` runs no check.
- `src/RunSse.ts`: a run's progress as server-sent events, for an app server on `effect/http` that
  starts a run for a browser. `fromEvents` turns a `Run`, `RunTemplate` or `WatchPrompt` stream into a
  `text/event-stream` response, one event per `RunEvent`, named by its tag; `fromStates` sends
  `PromptState` snapshots as `state` events. Each event's data is the value its schema encodes, a
  failure is a last `error` event encoded with `RunSse.RunError`, and Effect's `Sse.encoder` writes the
  frames. A `: keepalive` comment goes out every 15 seconds (`keepAlive`), and `x-accel-buffering: no`
  asks nginx not to buffer. The stream runs in the request's fiber with the handler's context (its
  services and span), so a client that goes away, which makes `NodeHttpServer` interrupt that fiber,
  stops the run: its prompt is taken off the queue or interrupted. As a `ComfyHost` does, the events
  carry no ComfyUI error body and no Python traceback. `test/RunSse.test.ts` serves it on Node's server
  over `FakeComfy` and reads it with the HTTP client.
- `src/ComfyLifecycle.ts`: a ComfyUI that starts and stops with its machine. `waitUntilReady` asks for
  `GET /api/object_info` at once, then every `interval`, until ComfyUI answers with the node classes given,
  for at most `timeout` (then `NotReady`, with the last check's error or the classes the answer
  lacked). ComfyUI 0.46.4's `main.py` loads every node, custom nodes included, before it listens, so a
  ComfyUI that answers has its nodes, and a class missing from the answer is a custom node that failed
  to import. `warmup` runs small workflows to their end, since ComfyUI loads a model only when a node
  that uses it runs. `drainWhenIdle` waits, bounded (`NotIdle`), until nothing runs or waits in the
  queue; ComfyUI cannot refuse prompts, so `layer` (ready and warm as it is built, drained as it is
  released) relies on the layers built on it, which stop first. `ComfyHost`'s `/readyz` says whether
  ComfyUI answers now, for a load balancer; `waitUntilReady` waits, once, before the work starts. The
  waits are `src/internal/lifecycle.ts`, which `PoolLifecycle` shares.
- `src/ComfyUploads.ts`: uploads named by the SHA-256 of their bytes, sent once while a bounded cache
  keeps them, dropped when the `ComfyConnection` connects again, and `retryStale`, which runs an
  effect once more when ComfyUI lost a file it uploaded (see "Uploads named by their content").
  `test/ComfyUploads.test.ts` tests it over `FakeComfy` and over a pool of two.
- `src/ComfyPreflight.ts`: `check` and `checkOrFail` for one workflow, `checkAll` and
  `checkAllOrFail` for several, against the server `ComfyClient` reaches before they are queued: the
  node classes the workflows use (asked for once each), the values their definitions refuse, and the
  model files and input images the server lacks, each with the nearest it has. A node of a class that
  ComfyUI replaces is checked as the one it becomes. The check itself is
  `src/internal/validation.ts`, which `Graph.validate` runs offline over generated node classes
  ("Validating a workflow" in [workflows.md](workflows.md)).
- `src/workflow/`: what needs no server. `ApiWorkflow` (the API format, and reading and changing
  one: `findNodes`, `findSingle`, `followLink`, `prune`, `patch`, and `diff`, which pairs two
  workflows' nodes by what they are rather than by id, as "Reading and editing an API workflow" in
  [workflows.md](workflows.md) describes), `EditorWorkflow` (the editor's format and its
  conversion to the API format and back, `toApi` and `fromApi`, and `withValues`, which writes a
  prompt's values into the workflow it came from), `NodeSpec` (`/object_info` as
  specs), `NodeSuggestions` (what to link to a node, for `SuggestNodes`), `PngMetadata`, `PromptElement`
  (what goes where in a picture, for ComfyUI's layout nodes), `Recipe`, `Template`, `Workflow`
  (either format, and reading one from a file) and `WorkflowProblem` (what can be wrong with one, for every
  check, and its words). A call's workflow is checked once, where the call is
  handled (`src/internal/checkWorkflow.ts`), so it fails alike in process, through a pool and over the network.
  - **The editor's format.** `EditorWorkflow.ts` has the module's documentation and its exports; the
    code is in `src/workflow/internal/editor/`. Each file uses only those before it in this list:

    | File                                      | What it does                                                                                      |
    | ----------------------------------------- | ------------------------------------------------------------------------------------------------- |
    | `model.ts`                                | the schemas of a workflow, its nodes, links and subgraphs                                         |
    | `queuedValues.ts`                         | what the editor makes of a value when it queues: wrapped lists, prompt syntax, file name patterns |
    | `conversionFailed.ts`                     | the error of a conversion                                                                         |
    | `reading.ts`                              | reading a file and its settings                                                                   |
    | `virtualNodes.ts`                         | the nodes that only the editor has, and what stands in for each                                   |
    | `savedGraph.ts`                           | links in either form, modes and types                                                             |
    | `opening.ts`                              | the ids and links that a workflow has once the editor has opened it                               |
    | `pick.ts`                                 | a part of a workflow as a workflow of its own                                                     |
    | `drawnWidgets.ts`                         | the widgets that the editor draws for each input, what each saves and sends                       |
    | `widgetLayout.ts`                         | a node's widgets in the order that their values are saved in                                      |
    | `nodeWidgets.ts`                          | the values that a node saved, each with its widget                                                |
    | `subgraphInputs.ts`                       | the inputs of a subgraph's node, and what each shows of the nodes inside                          |
    | `listedWidgets.ts`                        | the widgets that an older editor listed on a subgraph's node                                      |
    | `openNodes.ts`                            | the nodes as the editor has them once it has opened the file (`normalize`)                        |
    | `flatGraph.ts`                            | a workflow and its subgraphs as one graph                                                         |
    | `shownWidgets.ts`                         | the widgets that the editor shows (`widgets`)                                                     |
    | `links.ts`                                | what feeds an input, past muted and bypassed nodes and subgraphs                                  |
    | `toApi.ts`, `withValues.ts`, `fromApi.ts` | the conversions                                                                                   |
- `src/graph/Graph.ts`, `src/graph/NodeCodegen.ts`: writing a workflow by calling node classes
  (`Graph.compile`) and changing one with the typed builder (`Graph.build`), with `Graph.validate`, the
  offline check of any API workflow against node classes, `Graph.toSchema`, an Effect Schema of the
  values an input or a node class takes (for a form or an API that fills them in), and the
  generator behind `comfy codegen` (layer 2 in [workflows.md](workflows.md)). `NodeCodegen` builds
  the module with Effect's `Codegen.Module` (experimental), which names the exports and the `Graph`
  import. `selectClasses` and `fetchClasses` pick the classes a project uses, from a node list or
  one `/object_info/{class}` request each (four at a time; the fetch is passed in, so `graph` does
  not depend on the client), failing with `MissingNodeClasses` and the nearest names for a class
  there is not. `sync` writes the module through Effect's `FileSystem` when it changed, and `check`
  fails with `Outdated` or `Unreadable` when the file is not what the classes give.
  `src/graph/ModelCodegen.ts`, behind `comfy models`, writes a server's model names as a declaration
  file that adds to `ModelNames`, where the types of a node class find them for an editor to suggest.
  `src/graph/SavedWorkflowCodegen.ts` writes its saved workflows the same way, with the inputs of each, into
  `SavedWorkflowInputs`, where `src/SavedWorkflow.ts` finds them.
  `src/graph/GraphCodegen.ts`, behind `comfy to-ts`, goes the other way: a workflow as a module of
  calls of that module's classes, which makes the same workflow, laid out as oxfmt would. It
  shares the names of the classes and their outputs with `NodeCodegen` through
  `src/graph/internal/nodeModule.ts`. `test/recorded/GalleryCode.test.ts` writes every template in
  the recorded galleries as code, type-checks and formats it, and builds each back to its workflow.
- `src/local/` (`effect-comfy/local`): a ComfyUI on this computer that starts when it is needed and stops
  when it is idle. `internal/engine.ts` has the two ways to run one, `internal/addOn.ts` what the add-on is
  given and asked, and `LocalComfy.ts` what follows from its answers. [on-demand.md](on-demand.md) says how.
  `src/internal/ifRunning.ts` marks the requests that only follow ComfyUI, which start none: put it around a
  new one that is made again and again.
  `test/local/FakeMachine.ts` is the fake Docker, starter and ComfyUI its tests run against.
- `src/session/` (`effect-comfy/session`): one node at a time, or a few as one step, whose values stay in
  one ComfyUI. The `effect-comfy-bridge` add-on in `comfyui/` holds them. [single-nodes.md](single-nodes.md)
  says how. `test/session/FakeBridge.ts` is the fake add-on its tests run against.
- `src/pool/` (`effect-comfy/pool`) and `src/host/` (`effect-comfy/host`): several ComfyUI servers
  as one, in process or served, as "Multiple ComfyUI servers" describes. `PoolAffinity` makes the key
  `ComfyRouter.consistentHash` places a write by from the tiers of model files its loaders name, configurable and
  extensible with custom loaders; under `storage: "local"` the pool copies the uploads a write loads to
  the backend that runs it, failing over when a copy fails and failing with `UploadNotCopied` when no
  backend is left. `test/pool/PoolAffinity.test.ts`, `test/pool/Copies.test.ts`, `test/pool/Names.test.ts`
  (files of one name) and `test/pool/Masks.test.ts` test them over fake backends, and `test/recorded/PoolAffinity.test.ts` checks `builtinLoaders` against the node
  classes of a clean ComfyUI 0.46.4. `test/pool/Finding.test.ts` tests what
  one of two fake backends has: a model's metadata, a node class, an asset, an upload, `test/pool/OneBackend.test.ts` what
  one backend answers for all, its features and log among them, and `test/pool/Merged.test.ts` what the
  answers of all are put together from, such as node replacements. `PoolLifecycle` joins a backend once it is ready
  and warm and has it leave once idle; `test/pool/PoolLifecycle.test.ts` tests it over two fake
  backends, one refusing connections while it boots.
- `apps/cli`: `comfy`. `src/Cli.ts` builds the command tree from the derived subcommands and one
  module per hand-written command in `src/commands/`; `src/main.ts` picks Node. It has the derived subcommands, `comfy run <workflow.json> [--out dir]` (JSON
  lines, then the files the prompt saved, each beside a different file of the same name), `comfy mcp [--readonly] [templates...]` (stdio; `--readonly` exposes only the `Tool.Readonly` procedures and refuses workflow templates), `comfy codegen --out <file> [--check] [--classes <names>] [--from-workflows <file>] [--module <name>]` (only the classes named or the workflows use), `comfy models --out <file>.d.ts` (which has git ignore the file), `comfy convert <workflow> [--out <file>]`,
  `comfy to-ts <workflow> [--out <file>] [--nodes <module>]` (all four take `--object-info <file>`,
  a saved node list, and then call no server), `comfy upload-asset <file> --tag input`,
  `create-asset-from-hash`, `add-asset-tags` and `remove-asset-tags` (by hand, as `--tags` already
  picks a backend), `comfy get-asset-content <id> --out <file>` and `comfy serve` (requires
  `COMFY_HOST_TOKEN`, never prints it, and bounds WebSocket messages with `--max-payload` / `COMFY_HOST_MAX_PAYLOAD`, default 32 MiB;
  `--session-path`, `--cookie-auth` and `--allowed-origin`, or a `--config` file's `sessionPath`,
  `cookieAuth` and `allowedOrigins`, let browser pages call it, a flag winning over the file). `COMFYUI_URL` picks the server; `COMFY_HOST_URL`
  sends every other command through a host instead. `Cli.run` takes the client and the connection
  as layers (`layerClient` and `layerConnection` of `src/internal/client.ts`), which a command builds only when it calls
  ComfyUI or serves it, so `--help`, `mcp --readonly` with templates, and a command refused for want of `--yes` read no
  configuration and connect nowhere.
- `apps/cli/src/liveTypesMain.ts`: the program TypeScript 7.1 runs to ask a ComfyUI for types ("Live types" in
  [workflows.md](workflows.md)). In `apps/cli/src/internal/`, `contentMapper.ts` is what any content mapper needs and
  names no ComfyUI: TypeScript's protocol as an `RpcGroup`, which `RpcServer` serves over stdio, once
  `contentMapperStart.ts` has answered the first message. `serverTypes.ts` writes what a ComfyUI has as declarations,
  and `liveTypes.ts` keeps them current for the projects that are open.
- `src/cli/RpcCli.ts`: `RpcCli.make(group, { name, client, expose, headers? })` derives
  `comfy get-system-stats` and `comfy queue-prompt --workflow '{...}' --front`, one
  subcommand per procedure in `expose`. A flag that takes JSON reads it from `@file` or, as `@-`, from
  stdin, since one argument holds 128 KB at most (`RpcCli.JsonObject` does so for a command written by
  hand, such as `comfy upload-asset`), and one that takes a list of plain values takes one of
  them as it is. Every command with a payload takes `--json '{...}'`, and
  flags override its fields; the flags are the fields of the payload's encoded form, so a
  `Schema.Class` payload has them too and a union of objects has those of them all
  (`comfy interrupt --prompt-id ID` or `comfy interrupt --any`), and a payload that is not an object
  is given as `--json` alone. A reserved flag (`json`, `yes`, the Effect CLI's built-in flags with their aliases `-h`
  and `-v`, and the `--no-` form of a boolean one), two fields with one flag, two procedures with one command name, or an `expose`
  entry the group lacks make every command die with a `DefinitionError`. `ProcedureFailed` sets
  `Runtime.errorReported` to `false`. `client` is an effect, as `RpcMcp.layer`'s is: a command
  builds the client when it runs, once its input is checked, so `--help` or a refused command
  connects nowhere. `headers` runs before every call. `RpcCli.subcommands` gives
  the same commands without a root, to sit beside hand-written ones. An error from the server's
  middleware, such as `Unauthorized`, is printed like a declared error (in the CLI and in MCP), and
  so, in the CLI, is the client's `RpcClientError` when the server cannot be reached. The JSON has the
  error's `message` too, `ProcedureFailed` has the error as its `cause`, and `RpcCli.printFailure` does
  the same for a hand-written command. `comfy` adds a line for a ComfyUI that did not answer: the
  address it asked, and the variable that names it. A field of `--json` that the payload does not have
  is an `InvalidInput`, not left out: a misspelled one would have the call do something else.
  `InvalidInput` and `ConfirmationRequired` carry a `CliError.userMessage`, so the
  Effect CLI shows each as a message, not as an error with its stack; flag parsing uses
  `Flag.withSchema` and fails natively as `CliError.InvalidValue`.
- `src/mcp/RpcMcp.ts`: `RpcMcp.layer(group, { client, expose, headers? })` registers the procedures in
  `expose` as MCP tools. A tool is named after its procedure tag, with any character outside
  `[A-Za-z0-9_-]` replaced by `_` (Alchemy's `<api>_<name>_<op>` prefix isn't needed while there is
  one group). A name over 64 characters, two tools with one name, an `expose` entry the group
  lacks, or a payload that is not an object (MCP takes a tool's arguments as one) fail the layer
  with a `DefinitionError`. A payload that is a union of objects is taken as one object with the fields
  of them all, since a tool's input schema must be an object and some model providers refuse `anyOf`
  at its root; the payload's own schema then refuses fields that do not go together. An argument the tool does not
  have is refused by its name (`Tool.Strict`), here and in `TemplateTools`. `TemplateTools` cleans the names of a
  template's inputs (`internal/mcpTools.ts`), since Claude's API refuses a tool with a space in one. A success that isn't an object comes back as `{ value }` (a procedure
  without one returns no content), a unary `Uint8Array` procedure such as `GetImage` maps image
  bytes directly to an MCP `ImageContent` block, and a
  declared error comes back as an `isError` result carrying the encoded error
  (`failureMode: "return"`), since `McpServer` would otherwise send its message alone. By default
  each call forwards the MCP request's `authorization` header via `RpcClient.withHeaders`;
  `headers` replaces that. A `ComfyHost` or `MultiHost` checks its own token on the client's
  connection (the WebSocket upgrade, or each HTTP request's headers), so give the host's token to
  the client's layer. That one then stands for every call, and the agent's is not sent: Effect's
  server joins a header that is both on the connection and in a call, and `Bearer a, Bearer b` is
  nobody's token. For the same reason a remote client sends the `x-comfy-*` headers it is given in
  each call, under the call's own, and not on the connection (`internal/callHeaders.ts`). `TemplateTools` also attaches up to four saved output images as MCP
  `ImageContent` blocks via `Toolkit.HandlerContext.modelOutput` alongside `structuredContent`,
  with a text that names each picture it leaves out and why,
  unless `includeImages: false`, and accepts inline `{ filename, bytes }` (base64) uploads on
  upload-capable template inputs.
- `src/RpcGuards.ts`: middleware for the host. `BearerToken` (with `layerBearerToken(token)`,
  which dies on a token that is empty or only whitespace) fails a call without
  `authorization: Bearer <token>` with `Unauthorized`. `HideDefects` (with `layerHideDefects`)
  logs a defect with its cause and sends the caller `"Internal error"`. Add them with
  `ComfyRpcs.middleware(...)`. `ComfyHandlers.layer` serves the guarded group too, because
  handlers are keyed by tag, and the in-process client (`internal/inProcess.ts`) runs the
  middleware too, so the CLI and MCP don't go around it.
- `src/testing/FakeComfy.ts` (`effect-comfy/testing`): a fake ComfyUI, sending ComfyUI's
  WebSocket messages in ComfyUI's order and shapes. `layer` serves it on the caller's HTTP server,
  with the host at `/rpc`; `layerClient` gives a `ComfyClient` wired to it in memory, with no
  server or socket: `FetchHttpClient` with a `Fetch` that calls the routes' web handler
  (`HttpEffect.toWebHandlerWith`), and a `WebSocketConstructor` that makes a pair of in-memory
  sockets (`internal/memorySocket.ts`), which deliver through the fiber's `Scheduler`, never inside
  `send`, as a real socket's events never fire inside the call that caused them. `layerWith` and
  `layerClientWith` take `Options`: the `/object_info`, `/models` (with `modelMetadata`, what
  `/view_metadata` serves), `/system_stats`, `/features` and `/node_replacements` to answer, the
  `files` its folders start with, whether the Assets API is on (`assets`, `assetHashing`), and `onPrompt`, which decides each prompt's `Outcome` as `POST /api/prompt`
  validates it: `Reject` is that request's 400 with ComfyUI's validation report, while `Succeed`,
  `Fail` and `Interrupt` play when the prompt runs (progress steps, previews, outputs, files
  `/view` serves), and `Default` leaves it to the workflow's own nodes and their class types
  (`internal/defaultOutcome.ts` makes such an outcome of them, so one player, `internal/runPrompt.ts`,
  runs every prompt): each output node that takes an image gives `outputImage`. As ComfyUI 0.46.4's
  `LoadImage`, `LoadAudio`, `LoadVideo`, `LoadLatent` and `Load3D` do, `POST /api/prompt` refuses a
  workflow whose loaders name a file it lacks (`internal/fileLoaders.ts`; queuing it with the report
  when some output is still valid), after replacing the classes ComfyUI renamed
  (`internal/replaceNodes.ts`); a prompt runs the nodes its valid outputs need. It keeps a log as ComfyUI's
  `app/logger.py` does (each write with Python's `isoformat` time, the last 300, a write that starts
  with a carriage return in place of an unended line), serves it at `/internal/logs/raw`, and sends
  each write in a `logs` message to the client ids `PATCH /internal/logs/subscribe` subscribed, with
  the terminal's size the first time, dropping one with no socket open, as `TerminalService` does. Its
  Assets API (`internal/assetRoutes.ts` over `internal/assetStore.ts`) keeps ComfyUI 0.48.0's records in
  memory, with real BLAKE3 digests (`internal/blake3.ts`), and makes an asset of each file a run writes;
  `POST /api/prompt` writes `got prompt` first, and `Fake.log` writes any line. `Fake` lists the
  workflows it queued (`submittedWorkflows`), the files uploaded (`uploads`,
  `clearUploads`) and the client ids subscribed to the log (`logSubscribers`). Its tests are in `test/testing/fake/`, a file for each part;
  `transports.test.ts` runs each outcome over TCP and in memory and checks the two hear the same
  events and keep the same history. The module itself holds only its
  documentation and its layers; the parts are in `src/testing/internal/`: `state.ts` (what the fake
  holds), `worker.ts` (its queue's worker) and `runPrompt.ts` (how a prompt runs), `sockets.ts` and `log.ts`, a file for each group of routes
  (`promptRoutes.ts`, `jobRoutes.ts`, `fileRoutes.ts`, `userData.ts`, `serverRoutes.ts`), and
  `connection.ts` (how its own client reaches it). `src/testing/Samples.ts` holds
  what it serves and the workflows tests send.
- `src/testing/DryRun.ts` (`effect-comfy/testing`): a `ComfyClient` that runs an app's real code
  with no GPU. `layer({ objectInfo, models?, modelMetadata?, systemStats?, features?, nodeReplacements? })` is the fake in memory
  (`internal/memoryClient.ts`, as `FakeComfy.layerClientWith` is) with three things added: each prompt is checked against those classes as ComfyUI 0.46.4's
  `validate_prompt` checks it (`internal/validatePrompt.ts`, on `Validation.check`), and refused
  with ComfyUI's `PromptValidationError` (`missing_node_type`, `prompt_no_outputs`, each node's
  issues with ComfyUI's types, messages and `extra_info`, the `KeyError` or `IndexError` of a link
  ComfyUI cannot follow, `dependency_cycle`); the files the loaders offer are in its folders; and
  every call is kept (`DryRun.calls`, `queued`, `uploads`). A prompt that passes runs
  (`internal/dryRunPrompt.ts`), and each output node that takes an `IMAGE` gives a PNG named as
  `SaveImage` (prefix, subfolder, counter) or `PreviewImage` (temp folder) names it; one whose prefix
  leads out of the output folder fails there, as in ComfyUI. It has no saved workflows and no templates,
  since those it has are the server's, and it takes a file that no answer of the server's lists (in a
  folder of the inputs, or among the outputs) as there. `layerFromClient` reads the
  classes, model folders, system stats, feature flags and node replacements once from the
  `ComfyClient` it is given and then sends it nothing. Where it differs from ComfyUI: it refuses a
  prompt when any output fails (ComfyUI
  runs the outputs that pass), it reports the library's stricter checks as the nearest ComfyUI
  issue, it runs no node's `VALIDATE_INPUTS` (only the fake's check of loaders' files) and keeps no
  cache. It lives in `testing` because it needs nothing `testing` does not already bring (only
  `effect`): an app's `--dry-run` imports it from there.
- `src/testing/Cassette.ts` (`effect-comfy/testing`): record and replay. `layerRecord` wraps a
  `ComfyClient` and records every call, in the order calls start: its procedure, its payload as
  JSON (each procedure's schema, encoded for JSON, so bytes are base64), each stream element with
  its time since the call started, and how it ended (`Succeeded` with its value, `Failed` with its
  error, `Died` with its defect, or `Stopped` when the caller stopped reading or was interrupted);
  `Recorder.cassette` gives them, and `layerRecordFile` writes them to a file as its layer is
  released. `layerReplay(cassette)` (or `layerReplayFile`) answers each call from the first
  unplayed call of that procedure with an equal payload, decoding values and errors with the
  procedure's schemas; a call with none dies with `NoRecording` (its procedure, payload and the
  number of unplayed calls of that procedure), since a procedure's error channel holds only what
  ComfyUI can answer. Elements and ends come at once, or after their recorded times when the
  program provides `RecordedDelays` as `true` (moved on by `TestClock` in tests). A payload's
  `extraData.api_key_comfy_org` and `auth_token_comfy_org` (ComfyUI's
  `SENSITIVE_EXTRA_DATA_KEYS`) are never written, from an answer either, nor is a
  traceback, and no header is recorded; the prompts, workflows
  and images a cassette holds are the user's own data, so a cassette recorded against a real
  ComfyUI is not one to commit without reading it. `test/testing/dryRun/refusing.test.ts` also checks that
  the dry run refuses each prompt the recorded ComfyUIs refused with the report they gave.
- `test/runs/`: a run against the fake ComfyUI, and what goes with one. `Events.test.ts` has what it
  sends and how it ends, `PromptIds.test.ts` a run with the id of an earlier prompt, `Stopping.test.ts`
  which prompt a run that stops cancels or leaves, `Network.test.ts` a network that the test cuts,
  `WatchPrompt.test.ts` the prompts of others, and `Queue.test.ts` and `Jobs.test.ts` the rest.
- `test/ComfyConnection.test.ts` and `test/socketProbes.test.ts`: the WebSocket: the options it
  refuses, when it is tried again, its hooks, and the probes of one that has gone silent.
- `test/Discovery.test.ts`: what a client learns of ComfyUI's models and node classes, and how it
  searches these.
- A host of one ComfyUI: `test/ComfyHost.test.ts` has its procedures and pictures,
  `HostLogin.test.ts` whom it lets in, `HostLimits.test.ts` what it reads from anyone,
  `HostHealth.test.ts` its probes, `HostSecrets.test.ts` what it keeps from its callers,
  `HostCallers.test.ts` what becomes of a run whose caller leaves, and `RemoteClient.test.ts` what a
  client makes of a refusal, of silence and of a socket that closes. `test/host/` has the same for a
  host of several.
- `apps/cli/test/`: `comfy` as a user runs it, by arguments and environment variables, on a fake
  ComfyUI (`comfy.ts`), a file for each command: `run`, `convert` with `to-ts`, `codegen`, `models`,
  `images`, `mcp`, and `serve` (the token, and a browser's login and origins). `commands.test.ts`
  has the derived commands and what each command does with its variables; `serveBackends.test.ts` and
  `ServePromptDirectory.test.ts` have `serve` with several ComfyUIs, `whichServer.test.ts` which
  ComfyUI a command reaches, and `program.test.ts` starts the program itself.
- `apps/cli/test/contentMapper.test.ts`, `serverTypes.test.ts` and `liveTypes.test.ts`: the protocol, with
  `fakeTypeScript.ts` at the other end; what is written for the fake's workflows; and a ComfyUI that changes, that is
  not there or that does not answer. `contentMapperStart.test.ts` starts the program itself, and
  `liveTypesInTypeScript.test.ts` compiles a project with TypeScript 7.1.
- `test/ComfyRpcs.test.ts`, `test/RpcGuards.test.ts`, `test/cli/RpcCli.test.ts`:
  against the fake ComfyUI, the in-process client, a caller's prompt id
  and the `PromptId` check; both retry cases (queued before the connection failed: one POST; lost
  in transit: a second POST with the same id); the bearer token check in-process and through the
  CLI's `headers`; `HideDefects`; the CLI's flags, `--json`, declared errors, `expose`
  and reserved flags; and a streaming procedure.
- `test/mcp/`: `RpcMcp.test.ts` has a small group with a payload and an answer of each shape;
  `ComfyTools.test.ts` has ComfyUI's own procedures as tools (which only read, files as base64, the
  targets of `Interrupt`); `TemplateTools.test.ts` has workflows as tools: their inputs, what a call
  queues, and what it answers; `internal/mcpTools.test.ts` has the names and the headers.
- `test/internal/prompts.test.ts`: queueing against a model of ComfyUI over generated lost
  requests, lost answers, busy answers and prompts finishing between calls, with the caller
  retrying: each prompt id is queued at most once. `test/Answers.test.ts`: each way a request
  ends maps to its `reason`, and no message names the server. `test/Properties.test.ts`: properties
  for values, paths, editor conversion, the queue, codegen and every unary procedure, each seen to
  catch a planted bug.

See [effect-ui-plan.md](effect-ui-plan.md) for the UI apps (`apps/console`, `apps/tui`,
`apps/native`).
