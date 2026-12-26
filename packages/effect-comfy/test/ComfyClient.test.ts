import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Formatter,
  Layer,
  MutableRef,
  Option,
  Queue,
  Record,
  Redacted,
  Ref,
  Result,
  Schedule,
  Schema,
  type Scope,
  Stream,
  String
} from "effect"
import { FetchHttpClient, HttpBody, HttpClient, HttpClientResponse, type HttpServer } from "effect/http"
import { Rpc, RpcClient, RpcGroup } from "effect/rpc"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfyEvents, ComfyRpcs, ComfySchema } from "../src/index.ts"
import { socketProtocolLayer } from "../src/internal/remoteClient.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, hostThrough } from "./FakeComfyNode.ts"
import * as Network from "./network.ts"
import { Env, inBackground, names, posted, postedIds, workflow } from "./runs.ts"

// Narrows to the expected error, or fails the test.
const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail(`unexpected error: ${Formatter.format(value)}`)

const client = ComfyClient.ComfyClient

const promptIdOf = (id: string) => ComfySchema.PromptId.make(id)

// A bug in the client, met as it asks for the embeddings.
const embeddingsDie: Network.Routes = ({ path }) =>
  path === "/api/embeddings" ? Network.dies("a bug reading the embeddings") : Network.passes

layer(Env, { buildPerTest: true })("REST procedures", (it) => {
  it.effect("reads the server's stats, nodes, models and embeddings", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const stats = yield* comfy("GetSystemStats")
      assert.strictEqual(stats.system.comfyui_version, "0.3.40")
      assert.strictEqual(stats.devices[0]?.index, 0)
      const nodes = yield* comfy("GetObjectInfo", {})
      assert.strictEqual(nodes.KSampler?.category, "sampling")
      assert.deepStrictEqual(nodes.KSampler?.output, ["LATENT"])
      assert.deepStrictEqual(Record.keys(yield* comfy("GetObjectInfo", { nodeClass: "KSampler" })), ["KSampler"])
      assert.deepStrictEqual(yield* comfy("ListModelFolders"), ["checkpoints", "embeddings", "loras", "vae"])
      assert.strictEqual((yield* comfy("ListModels", { folder: "checkpoints" })).length, 2)
      const missing = yield* comfy("ListModels", { folder: "nope" }).pipe(Effect.flip)
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.strictEqual(missing.message, 'ComfyUI has no model folder named "nope"')
      assert.strictEqual(missing.status, 404)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a call that dies from ending the client's other calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provide(
            ComfyConnection.layer({ baseUrl }).pipe(
              Layer.provide(
                Layer.succeed(
                  HttpClient.HttpClient,
                  Network.routed(http, () => embeddingsDie)
                )
              )
            )
          )
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const queues = yield* inBackground(comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      assert.isTrue(Exit.hasDies(yield* Effect.exit(comfy("ListEmbeddings"))))
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )
})

const remote = (token: typeof FakeComfy.token | undefined) =>
  Layer.build(Layer.unwrap(Effect.map(FakeComfy.hostUrl, (url) => ComfyClient.layerRemote({ url, token })))).pipe(
    Effect.map((context) => Context.get(context, ComfyClient.ComfyClient))
  )

// Two procedures as 0.0.4 has them: its `Events` knows only these cases.
const known = ComfyEvents.ServerEvent.cases
const RpcsOf004 = RpcGroup.make(
  ComfyRpcs.GetSystemStats,
  Rpc.make("Events", {
    payload: ComfyRpcs.Events.payloadSchema,
    success: Schema.Union([
      known.Connected,
      known.Status,
      known.ExecutionStart,
      known.ExecutionCached,
      known.Executing,
      known.Progress,
      known.ProgressState,
      known.Preview,
      known.Executed,
      known.ExecutionSuccess,
      known.ExecutionError,
      known.ExecutionBlocked,
      known.ExecutionInterrupted,
      known.Logs
    ]),
    error: ComfyError.ComfyRequestError,
    stream: true
  })
)

// `remote`, built as if no `HttpClient` were provided.
const remoteWithoutHttpClient = (token: typeof FakeComfy.token | undefined) =>
  Effect.updateContext(
    remote(token),
    (
      context: Context.Context<
        HttpClient.HttpClient | HttpServer.HttpServer | Scope.Scope | Socket.WebSocketConstructor
      >
    ) => Context.omit(HttpClient.HttpClient)(context)
  )

// A client of the host at `url` whose RPC sockets the test can close, as when
// the network between them drops. It connects again for the calls after.
const remoteToCut = (url: string, hooks?: RpcClient.ConnectionHooks["Service"]) =>
  Effect.gen(function* () {
    const webSocket = yield* Socket.WebSocketConstructor
    const sockets = MutableRef.make<ReadonlyArray<Socket.WebSocketLike>>([])
    const context = yield* Layer.build(
      ComfyClient.layerRemote({ url, token: FakeComfy.token }).pipe(
        Layer.provide(hooks === undefined ? Layer.empty : Layer.succeed(RpcClient.ConnectionHooks, hooks)),
        Layer.provide(
          Layer.succeed(Socket.WebSocketConstructor, (address, options) => {
            const socket = webSocket(address, options)
            MutableRef.update(sockets, (all) => [...all, socket])
            return socket
          })
        )
      )
    )
    return {
      comfy: Context.get(context, ComfyClient.ComfyClient),
      cut: Effect.sync(() => {
        for (const socket of MutableRef.get(sockets)) {
          socket.close(4000, "cut")
        }
      })
    }
  })

// A client of ComfyUI in this process, beside the host.
const directClient = Effect.gen(function* () {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  return Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
})

// A client over HTTP of a host with `protocol: "http"` calling ComfyUI through `connection`.
const remoteHttp = <E, R>(connection: Layer.Layer<ComfyConnection.ComfyConnection, E, R>) =>
  Effect.gen(function* () {
    const host = yield* Layer.build(hostThrough(connection, { protocol: "http" }))
    const url = String.replace(yield* Effect.provide(FakeComfy.hostUrl, host), /^ws/, "http")
    const context = yield* Layer.build(ComfyClient.layerRemoteHttp({ url, token: FakeComfy.token }))
    return Context.get(context, ComfyClient.ComfyClient)
  })

layer(FakeComfyNode, { buildPerTest: true })("ComfyHost", (it) => {
  it.effect("serves the procedures and streams to a remote client with the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const stats = yield* comfy("GetSystemStats")
      assert.strictEqual(stats.system.os, "posix")
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const preview = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Preview(event))
      assert.isTrue(Option.isSome(preview))
      if (Option.isSome(preview)) {
        assert.deepStrictEqual(preview.value.image, FakeComfy.previewBytes)
      }
      assert.strictEqual(names(events).at(-1), "Succeeded")
    }).pipe(Effect.scoped)
  )

  it.effect("refuses calls without the token", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(undefined)
      const exit = yield* Effect.exit(comfy("GetSystemStats"))
      assert.isTrue(Exit.isFailure(exit))
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.deepStrictEqual(
        error,
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("hands a stream over as a queue when asked, its errors mapped as a stream's are", () =>
    Effect.gen(function* () {
      const comfy = yield* remote(FakeComfy.token)
      const events = yield* comfy("Run", { workflow: workflow("KSampler") }, { asQueue: true })
      assert.strictEqual(names(yield* Queue.collect(events)).at(-1), "Succeeded")
      const refused = yield* (yield* remote(undefined))("QueueStatus", undefined, { asQueue: true })
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(refused)),
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
        })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("refuses a wrong token without repeating it in the error", () =>
    Effect.gen(function* () {
      const wrong = "wrong-token-7f3a91"
      const comfy = yield* remote(Redacted.make(wrong))
      const error = yield* Effect.flip(comfy("GetSystemStats"))
      assert.instanceOf(error.reason, ComfyError.ErrorStatus)
      assert.strictEqual(error.status, 401)
      for (const text of [error.message, Formatter.format(error), Cause.pretty(Cause.fail(error))]) {
        assert.isFalse(String.includes(text, wrong), text)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("cannot tell a refused token from a host that is down without an HttpClient", () =>
    Effect.gen(function* () {
      const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      for (const token of [undefined, Redacted.make("wrong")]) {
        const comfy = yield* remoteWithoutHttpClient(token)
        assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("asks the host why its socket failed to open at most once every five seconds", () =>
    Effect.gen(function* () {
      const tries = MutableRef.make(0)
      const asked = MutableRef.make(0)
      const context = yield* Layer.build(
        ComfyClient.layerRemote({ url: "ws://host.invalid/rpc" }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, () => {
              MutableRef.increment(tries)
              return Network.refusedSocket
            }),
            Layer.succeed(
              HttpClient.HttpClient,
              HttpClient.make((request) =>
                Effect.sync(() => {
                  MutableRef.increment(asked)
                  return HttpClientResponse.fromWeb(request, new Response(null, { status: 401 }))
                })
              )
            )
          ])
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const refused = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({ status: 401, message: "The ComfyUI host refused the token" })
      })
      // The client opens its socket as it starts, and tries again and again.
      for (let second = 0; second < 4; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.isAbove(MutableRef.get(tries), 3)
      assert.strictEqual(MutableRef.get(asked), 1)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), refused)
      for (let second = 0; second < 4; second++) {
        yield* TestClock.adjust("1 second")
      }
      assert.strictEqual(MutableRef.get(asked), 2)
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), refused)
    }).pipe(Effect.scoped)
  )

  it.effect("asks why a socket failed at the socket's own URL, following no redirect", () =>
    Effect.gen(function* () {
      const asked: Array<{ readonly url: string; readonly init: globalThis.RequestInit | undefined }> = []
      // The app's client follows redirects itself, and its `/rpc` sends it to
      // a path that answers 401: that is not the host refusing the socket.
      const redirecting = HttpClient.make((request, url, _signal, fiber) =>
        Effect.sync(() => {
          asked.push({ url: url.href, init: Context.getOrUndefined(fiber.context, FetchHttpClient.RequestInit) })
          return HttpClientResponse.fromWeb(
            request,
            url.pathname === "/rpc"
              ? new Response(null, { status: 302, headers: { location: "/elsewhere" } })
              : new Response(null, { status: 401 })
          )
        })
      )
      const context = yield* Layer.build(
        ComfyClient.layerRemote({ url: "WS://host.invalid/rpc" }).pipe(
          Layer.provide([
            Layer.succeed(Socket.WebSocketConstructor, () => Network.refusedSocket),
            Layer.succeed(HttpClient.HttpClient, HttpClient.followRedirects(redirecting)),
            Layer.succeed(FetchHttpClient.RequestInit, { credentials: "include" })
          ])
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      // The client opens its socket as it starts.
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("GetSystemStats")),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      // An upper-case scheme is still a WebSocket's, asked over HTTP.
      assert.deepStrictEqual(Array.map(asked, (entry) => entry.url).slice(0, 2), [
        "http://host.invalid/rpc",
        "http://host.invalid/elsewhere"
      ])
      // `fetch` is told not to follow one, keeping the app's own options.
      assert.deepStrictEqual(asked[0]?.init, { credentials: "include", redirect: "manual" })
    }).pipe(Effect.scoped)
  )

  it.effect("tells a refused Origin from a refused token, over HTTP and over the WebSocket", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const origin = { origin: "https://elsewhere.example" }
      const refused = new ComfyError.ComfyRequestError({
        reason: new ComfyError.ErrorStatus({
          status: 403,
          message: "The ComfyUI host refused the request's Origin, or a proxy in front of it refused the request"
        })
      })
      const httpHost = yield* Layer.build(
        hostThrough(Layer.succeed(ComfyConnection.ComfyConnection, connection), { protocol: "http" })
      )
      const httpUrl = String.replace(yield* Effect.provide(FakeComfy.hostUrl, httpHost), /^ws/, "http")
      const overHttp = yield* Layer.build(
        ComfyClient.layerRemoteHttp({ url: httpUrl, token: FakeComfy.token, headers: origin })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Context.get(overHttp, ComfyClient.ComfyClient)("GetSystemStats")),
        refused
      )
      const overSocket = yield* Layer.build(
        ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token, headers: origin })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Context.get(overSocket, ComfyClient.ComfyClient)("GetSystemStats")),
        refused
      )
    }).pipe(Effect.scoped)
  )

  it.effect("fails a call with ComfyUnreachable when no host answers, and a stream too", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(ComfyClient.layerRemote({ url: "ws://127.0.0.1:1/rpc" }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetSystemStats")), unreachable)
      assert.deepStrictEqual(yield* Effect.flip(Stream.runDrain(comfy("QueueStatus"))), unreachable)
    }).pipe(Effect.scoped)
  )

  it.effect("keeps ComfyUI's error text in process but does not pass it through the host", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const direct = Context.get(yield* Layer.build(ComfyClient.layer({ baseUrl })), ComfyClient.ComfyClient)
      const missing = {
        source: ComfySchema.TemplateSource.cases.Gallery.make({ name: ComfySchema.GalleryName.make("nope") })
      }
      const local = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(direct("DescribeTemplate", missing)))
      assert.strictEqual(local.body, "{}")
      const hosted = yield* remote(FakeComfy.token)
      const error = expectError(ComfyError.ComfyRequestError, yield* Effect.flip(hosted("DescribeTemplate", missing)))
      assert.strictEqual(error.status, 404)
      assert.isUndefined(error.body)
    }).pipe(Effect.scoped)
  )

  it.effect("ends the Events of a 0.0.4 client at the first event it does not know, and none of its other calls", () =>
    Effect.gen(function* () {
      const protocol = yield* Layer.build(
        socketProtocolLayer({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })
      )
      const old = yield* Effect.provide(RpcClient.make(RpcsOf004, { flatten: true }), protocol)
      const seen = yield* Ref.make<ReadonlyArray<ComfyEvents.ServerEvent>>([])
      const exit = yield* Effect.exit(
        Stream.runForEach(old("Events", {}), (event) => Ref.update(seen, (events) => Array.append(events, event)))
      )
      // `FeatureFlags` comes next.
      assert.deepStrictEqual(yield* Ref.get(seen), [known.Connected.make({}), known.Status.make({ queueRemaining: 0 })])
      assert.isTrue(Exit.hasDies(exit))
      yield* old("GetSystemStats", undefined)
    }).pipe(Effect.scoped)
  )

  it.effect("gives each caller of a host the events and the text of the others' prompts", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const promptId = ComfySchema.PromptId.make("0567f599-f1a1-44ea-908c-6ceae6fa08b1")
      const { ChatOutput, ExecutionStart, ProgressText } = ComfyEvents.ServerEvent.cases
      const listener = yield* remote(FakeComfy.token)
      const listening = yield* Deferred.make<void>()
      const heard = yield* listener("Events", {}).pipe(
        Stream.tap(() => Deferred.succeed(listening, undefined)),
        Stream.takeUntil((event) => ComfyEvents.ServerEvent.guards.ChatOutput(event)),
        Stream.runCollect,
        Effect.forkScoped
      )
      yield* Deferred.await(listening)

      const runner = yield* remote(FakeComfy.token)
      yield* Stream.runDrain(runner("Run", { workflow: workflow("KSampler"), promptId }))
      yield* fake.sendProgressText("9", "Dear Alice,", promptId)
      const message = { kind: "assistant", text: "Dear Alice, no.", replacements: [] } as const
      yield* fake.send("chat.output", {
        ...message,
        prompt_id: promptId,
        node_id: "9",
        message_id: "m1",
        media_tags: []
      })

      const events = yield* Fiber.join(heard)
      assert.deepInclude(events, ExecutionStart.make({ promptId }))
      assert.deepInclude(events, ProgressText.make({ promptId, nodeId: "9", text: "Dear Alice," }))
      assert.deepInclude(
        events,
        ChatOutput.make({ promptId, nodeId: "9", message: { ...message, messageId: "m1", mediaTags: [] } })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a traceback a custom node sends in process but drops it through the host", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const traceback = ['  File "/home/alice/ComfyUI/custom_nodes/x.py", line 3, in run\n']
      const sent = { node: "3", error: "boom", traceback, causes: [{ kind: "lookup", traceback }] }
      // What a client's `Events` gives of the message.
      const received = <E, R>(clientLayer: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
        Effect.gen(function* () {
          const comfy = Context.get(yield* Layer.build(clientLayer), ComfyClient.ComfyClient)
          const others = Stream.filter(comfy("Events", {}), (event) => ComfyEvents.ServerEvent.guards.Other(event))
          return yield* Effect.raceFirst(
            Stream.runHead(others),
            Effect.andThen(
              Effect.repeat(fake.send("x.failed", sent), Schedule.spaced("20 millis")).pipe(TestClock.withLive),
              Effect.never
            )
          )
        })
      const { Other } = ComfyEvents.ServerEvent.cases
      assert.deepStrictEqual(
        yield* received(ComfyClient.layer({ baseUrl })),
        Option.some(Other.make({ type: "x.failed", data: sent }))
      )
      assert.deepStrictEqual(
        yield* received(ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })),
        Option.some(Other.make({ type: "x.failed", data: { node: "3", error: "boom", causes: [{ kind: "lookup" }] } }))
      )
    }).pipe(Effect.scoped)
  )

  it.effect("keeps validation tracebacks in process but drops them through the host", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const traceback = ['  File "/srv/comfyui/nodes.py", line 42, in validate\n']
      // As ComfyUI sends it, with a traceback where ComfyUI puts one, and one
      // a custom node might put under a key of its own.
      const tracedErrors = {
        "4": {
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extra_info: {
                input_name: "ckpt_name",
                exception_type: "ValueError",
                traceback,
                linked_node: ["2", 0],
                cause: { kind: "lookup", traceback }
              }
            }
          ],
          dependent_outputs: ["9"],
          class_type: "CheckpointLoaderSimple"
        }
      }
      const tracedReport: ComfySchema.NodeErrors = {
        "4": {
          classType: "CheckpointLoaderSimple",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extraInfo: {
                inputName: "ckpt_name",
                exceptionType: "ValueError",
                traceback,
                linked_node: ["2", 0],
                cause: { kind: "lookup", traceback }
              }
            }
          ]
        }
      }
      const strippedReport: ComfySchema.NodeErrors = {
        "4": {
          classType: "CheckpointLoaderSimple",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "exception_during_inner_validation",
              message: "Exception when validating inner node",
              details: "ckpt_name: invalid",
              extraInfo: {
                inputName: "ckpt_name",
                exceptionType: "ValueError",
                linked_node: ["2", 0],
                cause: { kind: "lookup" }
              }
            }
          ]
        }
      }
      const Accepted = Schema.Struct({ prompt_id: Schema.String, number: Schema.Finite })
      const withTracebacks = HttpClient.make((request) =>
        Effect.gen(function* () {
          if (request.method !== "POST" || new URL(request.url).pathname !== "/api/prompt") {
            return yield* http.execute(request)
          }
          const body = request.body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(request.body.body) : ""
          if (String.includes(body, "TracedReject")) {
            return HttpClientResponse.fromWeb(
              request,
              Response.json(
                {
                  error: {
                    type: "prompt_outputs_failed_validation",
                    message: "Prompt outputs failed validation",
                    details: null,
                    extra_info: { exception_type: "ValueError", traceback }
                  },
                  node_errors: tracedErrors
                },
                { status: 400 }
              )
            )
          }
          const response = yield* http.execute(request)
          const accepted = yield* HttpClientResponse.schemaBodyJson(Accepted)(response).pipe(Effect.orDie)
          return HttpClientResponse.fromWeb(request, Response.json({ ...accepted, node_errors: tracedErrors }))
        })
      )
      const direct = Context.get(
        yield* Layer.build(
          ComfyClient.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withTracebacks)))
        ),
        ComfyClient.ComfyClient
      )
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, withTracebacks)))
        )
      )
      const hosted = (yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))).comfy

      // 400 PromptValidationError (also covers `details: null` decoding as undefined).
      const localRejected = expectError(
        ComfyError.PromptValidationError,
        yield* Effect.flip(direct("QueuePrompt", { workflow: workflow("TracedReject") }))
      )
      assert.isUndefined(localRejected.details)
      assert.deepStrictEqual(localRejected.extraInfo, { exceptionType: "ValueError", traceback })
      assert.deepStrictEqual(localRejected.nodeErrors, tracedReport)
      const hostedRejected = expectError(
        ComfyError.PromptValidationError,
        yield* Effect.flip(hosted("QueuePrompt", { workflow: workflow("TracedReject") }))
      )
      assert.isUndefined(hostedRejected.details)
      assert.deepStrictEqual(hostedRejected.extraInfo, { exceptionType: "ValueError" })
      assert.deepStrictEqual(hostedRejected.nodeErrors, strippedReport)

      // 200 partial-output Queued from QueuePrompt.
      const localQueued = yield* direct("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(localQueued.nodeErrors, tracedReport)
      const hostedQueued = yield* hosted("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(hostedQueued.nodeErrors, strippedReport)

      // 200 partial-output RunEvent.Queued from Run.
      const [localFirst] = yield* Stream.runCollect(Stream.take(direct("Run", { workflow: workflow("KSampler") }), 1))
      assert.deepStrictEqual(
        ComfySchema.RunEvent.guards.Queued(localFirst) ? localFirst.nodeErrors : undefined,
        tracedReport
      )
      const [hostedFirst] = yield* Stream.runCollect(Stream.take(hosted("Run", { workflow: workflow("KSampler") }), 1))
      assert.deepStrictEqual(
        ComfySchema.RunEvent.guards.Queued(hostedFirst) ? hostedFirst.nodeErrors : undefined,
        strippedReport
      )
    }).pipe(Effect.scoped)
  )

  it.effect("ComfyClient.layer calls ComfyUI directly", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const context = yield* Layer.build(ComfyClient.layer({ baseUrl }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["easynegative"])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run whose caller's socket drops, for a run with its id to follow", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e01")
      const first = yield* remoteToCut(yield* FakeComfy.hostUrl)
      const events = yield* inBackground(first.comfy("Run", { workflow: workflow("Busy"), promptId }))
      yield* Effect.repeat(Queue.take(events), { until: (event) => ComfySchema.RunEvent.guards.Started(event) })
      yield* first.cut
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(events)),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      const comfy = yield* remote(FakeComfy.token)
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(names([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves the prompt of a run whose host goes silent, for a run with its id to follow", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e03")
      const network = yield* Network.deafenedSockets
      const opened = yield* Queue.unbounded<string>()
      const { comfy } = yield* Effect.provideService(
        remoteToCut(yield* FakeComfy.hostUrl, {
          onConnect: Queue.offer(opened, "opened"),
          onDisconnect: Effect.void
        }),
        Socket.WebSocketConstructor,
        network.constructor
      )
      yield* Queue.take(opened)
      const events = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      yield* Effect.repeat(Queue.take(events), { until: (event) => ComfySchema.RunEvent.guards.Started(event) })
      yield* network.deafen
      const lost = yield* Effect.forkChild(Effect.flip(Queue.collect(events)))
      yield* TestClock.adjust("35 seconds")
      assert.deepStrictEqual(
        yield* Fiber.join(lost),
        new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
      )
      // The client opens another socket by itself.
      yield* TestClock.adjust("1 second")
      yield* Queue.take(opened)
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(names([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run its caller stops, though the caller has its id", () =>
    Effect.gen(function* () {
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e02")
      const comfy = yield* remote(FakeComfy.token)
      yield* Stream.runDrain(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
      assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a call that dies from ending the caller's other calls", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(
            Layer.provide(
              Layer.succeed(
                HttpClient.HttpClient,
                Network.routed(http, () => embeddingsDie)
              )
            )
          )
        )
      )
      const caller = yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))
      const queues = yield* inBackground(caller.comfy("QueueStatus"))
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      const exit = yield* Effect.exit(caller.comfy("ListEmbeddings"))
      assert.deepStrictEqual(Exit.findDefect(exit), Result.succeed("Internal error"))
      const queued = yield* caller.comfy("QueuePrompt", { workflow: workflow("Waits") })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [queued] })
    }).pipe(Effect.scoped)
  )

  it.effect("runs RpcClient's connection hooks as a remote client's socket to the host connects and drops", () =>
    Effect.gen(function* () {
      const calls = yield* Queue.unbounded<string>()
      const caller = yield* remoteToCut(yield* FakeComfy.hostUrl, {
        onConnect: Queue.offer(calls, "connect"),
        onDisconnect: Queue.offer(calls, "disconnect")
      })
      yield* caller.comfy("GetSystemStats")
      assert.strictEqual(yield* Queue.take(calls), "connect")
      yield* caller.cut
      assert.strictEqual(yield* Queue.take(calls), "disconnect")
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run whose caller's socket drops before the caller has its id", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const reached = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, but the host never gets the answer.
      const holdsQueued = Network.routed(
        http,
        () =>
          ({ method, path }) =>
            method === "POST" && path === "/api/prompt"
              ? Network.answersAfter(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never))
              : Network.passes
      )
      const host = yield* Layer.build(
        hostThrough(
          ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, holdsQueued)))
        )
      )
      const caller = yield* remoteToCut(yield* Effect.provide(FakeComfy.hostUrl, host))
      const events = yield* inBackground(caller.comfy("Run", { workflow: workflow("Busy") }))
      yield* Deferred.await(reached)
      yield* caller.cut
      assert.isTrue(Exit.isFailure(yield* Effect.exit(Queue.collect(events))))
      const [promptId] = yield* postedIds
      assert.isDefined(promptId)
      if (promptId !== undefined) {
        const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
      }
    }).pipe(Effect.scoped)
  )
  it.effect("leaves the prompt of a run with its id over HTTP when the caller stops it", () =>
    Effect.gen(function* () {
      const { release } = yield* FakeComfy.Fake
      const connection = yield* ComfyConnection.ComfyConnection
      const promptId = promptIdOf("5a0c7e9e-2d41-4f8b-9c3e-7b1d2f6a8e03")
      const comfy = yield* remoteHttp(Layer.succeed(ComfyConnection.ComfyConnection, connection))
      yield* Stream.runDrain(
        Stream.takeUntil(comfy("Run", { workflow: workflow("Busy"), promptId }), (event) =>
          ComfySchema.RunEvent.guards.Started(event)
        )
      )
      const retry = yield* inBackground(comfy("Run", { workflow: workflow("Busy"), promptId }))
      const following = yield* Queue.take(retry)
      yield* release
      const rest = yield* Queue.collect(retry)
      assert.deepStrictEqual(names([following, ...rest]).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [])
    }).pipe(Effect.scoped)
  )

  it.effect("cancels the prompt of a run over HTTP that the caller stops before it has the id", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const http = yield* HttpClient.HttpClient
      const reached = yield* Deferred.make<void>()
      // ComfyUI queues the prompt, but the host never gets the answer.
      const holdsQueued = Network.routed(
        http,
        () =>
          ({ method, path }) =>
            method === "POST" && path === "/api/prompt"
              ? Network.answersAfter(Effect.andThen(Deferred.succeed(reached, undefined), Effect.never))
              : Network.passes
      )
      const comfy = yield* remoteHttp(
        ComfyConnection.layer({ baseUrl }).pipe(Layer.provide(Layer.succeed(HttpClient.HttpClient, holdsQueued)))
      )
      const running = yield* Effect.forkScoped(Stream.runDrain(comfy("Run", { workflow: workflow("Busy") })))
      yield* Deferred.await(reached)
      yield* Fiber.interrupt(running)
      const [promptId] = yield* postedIds
      assert.isDefined(promptId)
      if (promptId !== undefined) {
        const watched = yield* Effect.flip(Stream.runDrain((yield* directClient)("WatchPrompt", { promptId })))
        assert.deepStrictEqual(watched, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
      }
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("Node search", (it) => {
  it.effect("finds node classes, and what fits a slot of one", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      // SearchNodes: query, category, outputOnly, limit
      const samplers = yield* comfy("SearchNodes", { query: "sampler" })
      assert.isTrue(samplers.total >= 1)
      assert.isTrue(Array.some(samplers.nodes, (node) => node.name === "KSampler"))

      const outputs = yield* comfy("SearchNodes", { outputOnly: true })
      assert.isTrue(Array.every(outputs.nodes, (node) => node.outputNode))
      assert.isTrue(Array.some(outputs.nodes, (node) => node.name === "SaveImage"))

      const limited = yield* comfy("SearchNodes", { limit: 2 })
      assert.strictEqual(limited.nodes.length, 2)
      assert.isTrue(limited.total >= 2)

      // SuggestNodes: from the server's classes, or why not
      const { inputs, outputs: given } = yield* comfy("SuggestNodes", { nodeClass: "KSampler", output: "LATENT" })
      assert.deepStrictEqual(inputs, [])
      assert.strictEqual(given[0]?.to[0]?.classType, "VAEDecode")
      assert.strictEqual(given[0]?.to[0]?.input, "samples")
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("SuggestNodes", { nodeClass: "KSampler", input: "latent" })),
        new ComfyError.NodeSlotNotFound({
          nodeClass: "KSampler",
          missing: "input",
          slot: "latent",
          choices: [
            "model",
            "seed",
            "steps",
            "cfg",
            "sampler_name",
            "scheduler",
            "positive",
            "negative",
            "latent_image",
            "denoise"
          ]
        })
      )
    }).pipe(Effect.scoped)
  )
})
