import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Clock,
  ConfigProvider,
  Context,
  Duration,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Option,
  Predicate,
  Queue,
  Record,
  Redacted,
  Ref,
  Schema,
  String
} from "effect"
import {
  FetchHttpClient,
  HttpClient,
  HttpClientError,
  type HttpClientRequest,
  HttpClientResponse,
  HttpRouter,
  HttpServer
} from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { MultiHost } from "effect-comfy/host"
import { ComfyBackends, ComfyRouter, PoolSchema } from "effect-comfy/pool"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { EditorWorkflow } from "effect-comfy/workflow"
import * as LiveTypes from "../src/internal/liveTypes.ts"
import { start } from "./fakeTypeScript.ts"
import { ephemeralLoopbackServer } from "./nodeServer.ts"

// A fake ComfyUI over HTTP, and a client to change what it has.
const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor)),
  Layer.provideMerge(Layer.merge(FetchHttpClient.layer, NodeServices.layer))
)

const url = Effect.map(ComfyConnection.ComfyConnection, ({ baseUrl }) => baseUrl.href)

const save = Effect.fnUntraced(function* (path: string) {
  const comfy = yield* ComfyClient.ComfyClient
  const workflow = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
  yield* comfy("SaveWorkflow", { path: ComfySchema.WorkflowPath.make(path), workflow })
})

const mineId = PoolSchema.BackendId.make("mine")
const otherId = PoolSchema.BackendId.make("other")

// Serves the fake, and one that has neither KSampler nor what the tests saved on
// the fake, as `comfy serve` does with two `--backend`s and `--userdata-backend
// mine`. What either can answer goes to the other one. Gives the environment
// variables to reach the host.
const serveTwo = Effect.gen(function* () {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  const other = yield* Effect.map(
    Layer.build(
      Layer.fresh(FakeComfy.layerWith({ objectInfo: Record.remove(Samples.objectInfo, "KSampler") })).pipe(
        Layer.provide(ephemeralLoopbackServer())
      )
    ),
    (built) => Context.get(built, ComfyConnection.ComfyConnection)
  )
  const backends = Layer.merge(
    ComfyBackends.layer({ mine: { connection: { baseUrl } }, other: { connection: { baseUrl: other.baseUrl } } }),
    Layer.succeed(
      ComfyRouter.ComfyRouter,
      ComfyRouter.ComfyRouter.of({ route: () => Effect.succeed([otherId, mineId]) })
    )
  )
  const host = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token, userdataBackend: mineId }), {
    disableListenLog: true,
    disableLogger: true
  })
  const served = yield* Layer.build(host.pipe(Layer.provide(backends), Layer.provideMerge(ephemeralLoopbackServer())))
  const { address } = Context.get(served, HttpServer.HttpServer)
  assert("port" in address)
  return {
    COMFY_HOST_URL: `ws://127.0.0.1:${address.port}/rpc`,
    COMFY_HOST_TOKEN: Redacted.value(FakeComfy.token)
  }
})

const stampFile = "/home/ann/.cache/effect-comfy/live-types/changed"

// Waits until the mapper has looked at ComfyUI, and sleeps for ten seconds.
const lookEnds = TestClock.testClockWith((clock) =>
  Effect.suspend(() => {
    const { sleeps, timestamp } = clock.stateUnsafe()
    return Array.some(sleeps, ([wakesAt]) => wakesAt === timestamp + 10_000)
      ? Effect.void
      : Effect.fail("still looking" as const)
  })
).pipe(Effect.eventually)

// Moves the clock with no request under way, which would run out of time.
const nextLook = Effect.andThen(lookEnds, TestClock.adjust("10 seconds"))

const nextLooks = (times: number) =>
  Effect.andThen(Effect.replicateEffect(nextLook, times, { discard: true }), lookEnds)

// How often `requests`, taken since the last time, asked for all node classes.
const timesAsked = (requests: Queue.Queue<string>) =>
  Effect.map(
    Queue.clear(requests),
    (asked) => Array.filter(asked, (each) => String.endsWith(each, "/api/object_info")).length
  )

const Opened = Schema.Struct({
  configIdentity: Schema.String,
  watchedFiles: Schema.Array(Schema.String),
  optionDiagnostics: Schema.Array(Schema.Unknown)
})
const Transformed = Schema.Struct({ text: Schema.String })

/**
 * TypeScript with the mapper and one project, `environment` being the
 * environment variables. The test decides whether ComfyUI answers the mapper,
 * and which `bootId` it does so with, or none, as one older than 0.47.
 */
const typescript = Effect.fnUntraced(function* (environment: Readonly<Record<string, string | undefined>> = {}) {
  const http = yield* HttpClient.HttpClient
  const comfyui = yield* Ref.make<"answers" | "is slow" | "refuses" | "hangs" | "lists no nodes">("answers")
  const bootId = yield* Ref.make(Option.none<string>())
  const requests = yield* Queue.unbounded<string>()
  const held = yield* Queue.unbounded<"4 minutes" | "40 seconds">()
  const answerTo = Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest) {
    const boot = yield* Ref.get(bootId)
    return Option.isSome(boot) && String.endsWith(request.url, "/api/features")
      ? HttpClientResponse.fromWeb(request, Response.json({ server_boot_id: boot.value }))
      : yield* http.execute(request)
  })
  // Holds the answer up once it is all there, so that a test that moves the clock interrupts no transfer.
  const slowAnswerTo = Effect.fnUntraced(function* (request: HttpClientRequest.HttpClientRequest) {
    const { arrayBuffer, status } = yield* answerTo(request)
    const answer = new Response(yield* arrayBuffer, { status })
    const time = String.endsWith(request.url, "/api/object_info") ? "4 minutes" : "40 seconds"
    yield* Queue.offer(held, time)
    return yield* Effect.delay(Effect.succeed(HttpClientResponse.fromWeb(request, answer)), time)
  })
  const stamps = yield* Queue.unbounded<string>()
  const warnings = yield* Queue.unbounded<string>()
  const mapper = yield* start(
    Layer.provide(LiveTypes.layer, [
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.gen(function* () {
            yield* Queue.offer(requests, request.url)
            const answers = {
              answers: answerTo(request),
              "is slow": slowAnswerTo(request),
              hangs: Effect.never,
              "lists no nodes": String.endsWith(request.url, "/api/object_info")
                ? Effect.succeed(HttpClientResponse.fromWeb(request, new Response("too large", { status: 502 })))
                : answerTo(request),
              refuses: Effect.fail(
                new HttpClientError.HttpClientError({
                  reason: new HttpClientError.TransportError({ request, description: "connect ECONNREFUSED" })
                })
              )
            }
            return yield* answers[yield* Ref.get(comfyui)]
          })
        )
      ),
      FileSystem.layerNoop({
        exists: () => Effect.succeed(true),
        makeDirectory: () => Effect.void,
        writeFileString: (file) => Effect.asVoid(Queue.offer(stamps, file))
      }),
      ConfigProvider.layer(ConfigProvider.fromUnknown({ HOME: "/home/ann", ...environment })),
      Logger.layer([
        Logger.make(({ logLevel, message }) =>
          logLevel === "Warn"
            ? Queue.offerUnsafe(
                warnings,
                Array.join(
                  Array.filter(Array.ensure(message), (part) => Predicate.isString(part)),
                  " "
                )
              )
            : false
        )
      ])
    ])
  )
  return {
    comfyui,
    bootId,
    requests,
    /** Moves the clock once every request under way to a slow ComfyUI only waits for that. */
    slowAnswers: Effect.gen(function* () {
      const time = yield* Queue.take(held)
      // By now those that go together have all started, and they take equally long.
      const others = (yield* Queue.clear(requests)).length - 1
      yield* Queue.takeN(held, others)
      yield* TestClock.adjust(time)
    }),
    /** An entry for each time the mapper wrote the file TypeScript watches. */
    stamps,
    /** What the mapper warned of, such as that ComfyUI did not say what it has. */
    warnings,
    open: (options: unknown, compilerOptions: Readonly<Record<string, boolean>> = {}) =>
      Effect.flatMap(mapper.request("openProject", { projectHandle: "p1", options, compilerOptions }), (opened) =>
        Schema.decodeUnknownEffect(Opened)(opened)
      ),
    types: Effect.flatMap(
      mapper.request("transform", {
        projectHandle: "p1",
        fileName: "/node_modules/effect-comfy/live.comfy",
        content: ""
      }),
      (transformed) => Effect.map(Schema.decodeUnknownEffect(Transformed)(transformed), ({ text }) => text)
    ),
    close: mapper.request("closeProject", { projectHandle: "p1" })
  }
})

layer(Env)("LiveTypes", (it) => {
  it.effect("gives what a ComfyUI has, and has TypeScript ask again once that changes", () =>
    Effect.gen(function* () {
      const { close, open, stamps, types } = yield* typescript()
      const options = { url: yield* url }
      const opened = yield* open(options)
      assert.deepStrictEqual(opened.watchedFiles, [stampFile])
      assert.include(yield* types, '"txt2img.json": {')

      yield* save("portraits/fox.json")
      yield* TestClock.adjust("10 seconds")
      assert.strictEqual(yield* Queue.take(stamps), stampFile)
      // TypeScript can have missed that one.
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* Queue.take(stamps), stampFile)

      yield* close
      assert.notStrictEqual((yield* open(options)).configIdentity, opened.configIdentity)
      assert.include(yield* types, '"portraits/fox.json": {')
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* Queue.size(stamps), 0)
    })
  )

  // Both a client and a host keep a node class for a minute, with the models it lists.
  it.effect.each([
    { server: "a ComfyUI", kept: "0 seconds", looks: 1 },
    { server: "a host that still keeps its node classes", kept: "1 minute", looks: 7 }
  ] as const)("offers a new model for a workflow's input too, from $server", ({ kept, looks }) =>
    Effect.gen(function* () {
      const isAdded = yield* Ref.make(false)
      const http = HttpClient.transform(yield* HttpClient.HttpClient, (answer, request) =>
        Effect.gen(function* () {
          const isKept =
            String.includes(request.url, "/api/object_info/") &&
            (yield* Clock.currentTimeMillis) < Duration.toMillis(Duration.fromInputUnsafe(kept))
          const { status, text } = yield* answer
          const known = '"v1-5-pruned-emaonly.safetensors"'
          const body =
            isKept || !(yield* Ref.get(isAdded))
              ? yield* text
              : String.replaceAll(yield* text, known, `"new.safetensors", ${known}`)
          return HttpClientResponse.fromWeb(request, new Response(body, { status }))
        })
      )
      const { close, open, types } = yield* Effect.provideService(typescript(), HttpClient.HttpClient, http)
      const options = { url: yield* url }
      yield* open(options)
      yield* Ref.set(isAdded, true)
      yield* Effect.replicateEffect(nextLook, looks, { discard: true })
      yield* lookEnds
      yield* close
      yield* open(options)
      assert.match(yield* types, /"Load Checkpoint\.ckpt_name"[^:]*:[^:]*"new\.safetensors"/)
    })
  )

  it.effect("keeps the types of a ComfyUI that stops, and asks for everything once it runs again", () =>
    Effect.gen(function* () {
      const { close, comfyui, open, requests, types, warnings } = yield* typescript()
      const options = { url: yield* url }
      yield* open(options)
      const before = yield* types

      yield* Ref.set(comfyui, "refuses")
      yield* TestClock.adjust("10 seconds")
      yield* Queue.take(warnings)
      yield* close
      yield* open(options)
      assert.strictEqual(yield* types, before)

      // It can run with other custom nodes now, though it has the same models and workflows.
      yield* Ref.set(comfyui, "answers")
      yield* Queue.clear(requests)
      yield* TestClock.adjust("10 seconds")
      yield* Effect.repeat(Queue.take(requests), { until: (asked) => String.endsWith(asked, "/api/object_info") })
    })
  )

  it.effect("asks for everything once ComfyUI has started anew, since it can have other node classes then", () =>
    Effect.gen(function* () {
      const { bootId, open, requests, stamps } = yield* typescript()
      const askedForEverything = Effect.map(Queue.clear(requests), (asked) =>
        Array.some(asked, (each) => String.endsWith(each, "/api/object_info"))
      )
      const look = Effect.andThen(nextLook, lookEnds)
      yield* Ref.set(bootId, Option.some("first"))
      yield* open({ url: yield* url })
      assert.isTrue(yield* askedForEverything)
      yield* look
      assert.isFalse(yield* askedForEverything)

      yield* Ref.set(bootId, Option.some("second"))
      yield* look
      assert.isTrue(yield* askedForEverything)
      yield* look
      assert.isFalse(yield* askedForEverything)
      // It has what it had, so TypeScript is left alone.
      assert.strictEqual(yield* Queue.size(stamps), 0)
    })
  )

  it.effect("has TypeScript ask again for a minute after a change, and after the next one", () =>
    Effect.gen(function* () {
      const { open, stamps } = yield* typescript()
      yield* open({ url: yield* url })
      yield* save("one.json")
      yield* Effect.repeat(nextLook, { times: 7 })
      yield* lookEnds
      assert.isAbove((yield* Queue.clear(stamps)).length, 10)
      yield* Effect.repeat(nextLook, { times: 3 })
      yield* lookEnds
      assert.strictEqual(yield* Queue.size(stamps), 0)

      yield* save("another.json")
      yield* nextLook
      yield* Queue.take(stamps)
    })
  )

  it.effect("adds nothing while no ComfyUI answers, and says which one, without a password", () =>
    Effect.gen(function* () {
      const { comfyui, open, types, warnings } = yield* typescript()
      yield* Ref.set(comfyui, "refuses")
      yield* open({ url: "http://ann:secret@gpu.lan:8188/comfy" })
      assert.strictEqual(yield* types, "export {}\n")
      assert.strictEqual(
        yield* Queue.take(warnings),
        "http://gpu.lan:8188 did not say what it has, so there are no types of it"
      )
    })
  )

  it.effect("asks a ComfyUI that fails to list its node classes less and less often, until that changes", () =>
    Effect.gen(function* () {
      const { bootId, comfyui, open, requests } = yield* typescript()
      yield* Ref.set(bootId, Option.some("first"))
      yield* Ref.set(comfyui, "lists no nodes")
      yield* open({ url: yield* url })
      // At 0, 10, 30, 70, 150 and 310 seconds.
      yield* nextLooks(31)
      assert.strictEqual(yield* timesAsked(requests), 6)
      // Every five minutes from then on.
      yield* nextLooks(60)
      assert.strictEqual(yield* timesAsked(requests), 2)

      yield* Ref.set(bootId, Option.some("second"))
      yield* nextLooks(1)
      assert.strictEqual(yield* timesAsked(requests), 1)
    })
  )

  it.effect("holds an editor up for five seconds at most, and gives the types when they come", () =>
    Effect.gen(function* () {
      const { comfyui, open, requests, stamps, types, warnings } = yield* typescript()
      yield* Ref.set(comfyui, "hangs")
      const opening = yield* Effect.forkScoped(open({ url: yield* url }))
      yield* Queue.take(requests)
      yield* TestClock.adjust("5 seconds")
      yield* Fiber.join(opening)
      assert.strictEqual(yield* types, "export {}\n")

      yield* Ref.set(comfyui, "answers")
      // By then the mapper has given up on the first answer.
      yield* TestClock.adjust("1 minute")
      yield* Queue.take(warnings)
      yield* TestClock.adjust("10 seconds")
      yield* Queue.take(stamps)
    })
  )

  it.effect("waits for a ComfyUI that takes minutes to say everything", () =>
    Effect.gen(function* () {
      const { comfyui, open, slowAnswers, stamps, warnings } = yield* typescript()
      yield* Ref.set(comfyui, "is slow")
      yield* Effect.forkScoped(open({ url: yield* url }))
      const ending = yield* Effect.raceAllFirst([
        Effect.as(Queue.take(stamps), "has the types"),
        Effect.as(Queue.take(warnings), "gave up"),
        Effect.forever(slowAnswers)
      ])
      assert.strictEqual(ending, "has the types")
    })
  )

  it.effect("does not ask sooner when a ComfyUI that failed to list its node classes misses a look too", () =>
    Effect.gen(function* () {
      const { comfyui, open, requests } = yield* typescript()
      yield* Ref.set(comfyui, "lists no nodes")
      yield* open({ url: yield* url })
      yield* nextLooks(1)
      assert.strictEqual(yield* timesAsked(requests), 2)

      // The next time is 20 seconds later, not at once.
      yield* Ref.set(comfyui, "refuses")
      yield* nextLooks(1)
      yield* Ref.set(comfyui, "lists no nodes")
      yield* nextLooks(1)
      assert.strictEqual(yield* timesAsked(requests), 1)
      yield* Ref.set(comfyui, "refuses")
      yield* nextLooks(1)
      yield* Ref.set(comfyui, "lists no nodes")
      yield* nextLooks(2)
      assert.strictEqual(yield* timesAsked(requests), 0)
      yield* nextLooks(1)
      assert.strictEqual(yield* timesAsked(requests), 1)
    })
  )

  it.effect("adds nothing to a project whose build writes declaration files, which would hold the names", () =>
    Effect.gen(function* () {
      const { close, open, types, warnings } = yield* typescript({ COMFYUI_URL: yield* url })
      const typesWith = Effect.fnUntraced(function* (compilerOptions: Readonly<Record<string, boolean>>) {
        yield* open({}, compilerOptions)
        return yield* Effect.ensuring(Effect.orDie(types), Effect.orDie(close))
      })
      assert.strictEqual(yield* typesWith({ declaration: true }), "export {}\n")
      assert.strictEqual(yield* typesWith({ composite: true }), "export {}\n")
      assert.match(yield* Queue.take(warnings), /turn off `declaration`/)
      assert.include(yield* typesWith({ declaration: true, noEmit: true }), '"txt2img.json": {')
    })
  )

  it.effect("asks the ComfyUI the environment variables name, before the one at `url`", () =>
    Effect.gen(function* () {
      const { open, types } = yield* typescript({ COMFYUI_URL: yield* url })
      yield* open({ url: "http://127.0.0.1:1" })
      assert.include(yield* types, '"txt2img.json": {')
    })
  )

  it.effect("asks the ComfyUI that `COMFY_BACKEND` names, of a host that serves several", () =>
    Effect.gen(function* () {
      yield* save("only/mine.json")
      const host = yield* serveTwo
      const typesOf = Effect.fnUntraced(function* (backend: string) {
        const { open, types } = yield* typescript({ ...host, COMFY_BACKEND: backend })
        yield* open({})
        return yield* types
      })
      assert.include(yield* typesOf("mine"), '"only/mine.json": {')
      const others = yield* typesOf("other")
      assert.include(others, '"txt2img.json": Record<string, unknown>')
      assert.notInclude(others, "only/mine.json")
    })
  )

  it.effect("asks the one that a host has for saved workflows, about its node classes too, when it names none", () =>
    Effect.gen(function* () {
      yield* save("for/everyone.json")
      const { open, types } = yield* typescript(yield* serveTwo)
      yield* open({})
      assert.include(yield* types, '"for/everyone.json": {')
    })
  )

  it.effect("keeps the file TypeScript watches in the user's home folder on Windows too", () =>
    Effect.gen(function* () {
      const { open } = yield* typescript({ HOME: undefined, USERPROFILE: "/Users/ann" })
      const { watchedFiles } = yield* open({ url: yield* url })
      assert.deepStrictEqual(watchedFiles, ["/Users/ann/.cache/effect-comfy/live-types/changed"])
    })
  )

  it.effect("reports a `url` that is none, and an option it does not have, but not what they hold", () =>
    Effect.gen(function* () {
      const { open } = yield* typescript()
      assert.deepStrictEqual((yield* open({ url: "gpu.lan:8188", token: "secret" })).optionDiagnostics, [
        { path: ["token"], messageText: "Expected no excess property", code: 1 },
        { path: ["url"], messageText: "must start with http:// or https://", code: 1 }
      ])
    })
  )
})
