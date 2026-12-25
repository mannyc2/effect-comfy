import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  ConfigProvider,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Logger,
  Queue,
  Redacted,
  Ref,
  Schema,
  String
} from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, HttpRouter, HttpServer } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfySchema } from "effect-comfy"
import { MultiHost } from "effect-comfy/host"
import { ComfyBackends } from "effect-comfy/pool"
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

// Serves the fake, and one that has none of what the tests saved on it, as
// `comfy serve` does with two `--backend`s. Gives the environment variables to reach it.
const serveTwo = Effect.gen(function* () {
  const { baseUrl } = yield* ComfyConnection.ComfyConnection
  const other = yield* Effect.map(
    Layer.build(Layer.fresh(FakeComfy.layer).pipe(Layer.provide(ephemeralLoopbackServer()))),
    (built) => Context.get(built, ComfyConnection.ComfyConnection)
  )
  const host = HttpRouter.serve(MultiHost.layer({ token: FakeComfy.token }), {
    disableListenLog: true,
    disableLogger: true
  })
  const served = yield* Layer.build(
    host.pipe(
      Layer.provide(
        ComfyBackends.layer({ mine: { connection: { baseUrl } }, other: { connection: { baseUrl: other.baseUrl } } })
      ),
      Layer.provideMerge(ephemeralLoopbackServer())
    )
  )
  const { address } = Context.get(served, HttpServer.HttpServer)
  assert("port" in address)
  return {
    COMFY_HOST_URL: `ws://127.0.0.1:${address.port}/rpc`,
    COMFY_HOST_TOKEN: Redacted.value(FakeComfy.token)
  }
})

const stampFile = "/home/ann/.cache/effect-comfy/changed"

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

// The calls a look makes one after another: the model folders, the saved
// workflows, the node classes, and the saved workflows again.
const oneByOne = /\/(?:models|userdata|object_info)$/u

const Opened = Schema.Struct({
  configIdentity: Schema.String,
  watchedFiles: Schema.Array(Schema.String),
  optionDiagnostics: Schema.Array(Schema.Unknown)
})
const Transformed = Schema.Struct({ text: Schema.String })

/**
 * TypeScript with the mapper and one project, `environment` being the
 * environment variables. The test decides whether ComfyUI answers the mapper.
 */
const typescript = Effect.fnUntraced(function* (environment: Readonly<Record<string, string | undefined>> = {}) {
  const http = yield* HttpClient.HttpClient
  const comfyui = yield* Ref.make<"answers" | "is slow" | "refuses" | "hangs">("answers")
  const requests = yield* Queue.unbounded<string>()
  const stamps = yield* Queue.unbounded<string>()
  const warnings = yield* Queue.unbounded<unknown>()
  const mapper = yield* start(
    Layer.provide(LiveTypes.layer, [
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) =>
          Effect.gen(function* () {
            yield* Queue.offer(requests, request.url)
            const answer = http.execute(request)
            const answers = {
              answers: answer,
              "is slow": oneByOne.test(request.url) ? Effect.delay(answer, "40 seconds") : answer,
              hangs: Effect.never,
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
      Logger.layer([Logger.make(({ message }) => Queue.offerUnsafe(warnings, message))])
    ])
  )
  return {
    comfyui,
    requests,
    /** An entry for each time the mapper wrote the file TypeScript watches. */
    stamps,
    /** An entry for each time ComfyUI did not say what it has. */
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
      yield* Effect.repeat(Queue.take(requests), { until: (asked) => String.endsWith(asked, "/object_info") })
    })
  )

  it.effect("asks for everything every five minutes, since a restart between two looks shows nowhere else", () =>
    Effect.gen(function* () {
      const { open, requests, stamps, warnings } = yield* typescript()
      yield* open({ url: yield* url })
      yield* Queue.clear(requests)
      yield* Effect.repeat(nextLook, { times: 30 })
      yield* lookEnds
      const everything = Array.filter(yield* Queue.clear(requests), (asked) => String.endsWith(asked, "/object_info"))
      assert.lengthOf(everything, 1)
      // It has what it had, so TypeScript is left alone.
      assert.strictEqual(yield* Queue.size(stamps), 0)
      assert.strictEqual(yield* Queue.size(warnings), 0)
    })
  )

  it.effect("adds nothing while no ComfyUI answers", () =>
    Effect.gen(function* () {
      const { comfyui, open, types } = yield* typescript()
      yield* Ref.set(comfyui, "refuses")
      yield* open({})
      assert.strictEqual(yield* types, "export {}\n")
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

  it.effect("waits for a ComfyUI that takes minutes to say everything, as long as it goes on answering", () =>
    Effect.gen(function* () {
      const { comfyui, open, requests, stamps } = yield* typescript()
      yield* Ref.set(comfyui, "is slow")
      yield* Effect.forkScoped(open({ url: yield* url }))
      const slowAnswer = Effect.andThen(
        Effect.repeat(Queue.take(requests), { until: (asked) => oneByOne.test(asked) }),
        TestClock.adjust("40 seconds")
      )
      yield* Effect.repeat(slowAnswer, { times: 3 })
      yield* Queue.take(stamps)
    })
  )

  it.effect("adds nothing to a project whose build writes declaration files, which would hold the names", () =>
    Effect.gen(function* () {
      const { close, open, types } = yield* typescript({ COMFYUI_URL: yield* url })
      const typesWith = Effect.fnUntraced(function* (compilerOptions: Readonly<Record<string, boolean>>) {
        yield* open({}, compilerOptions)
        return yield* Effect.ensuring(Effect.orDie(types), Effect.orDie(close))
      })
      assert.strictEqual(yield* typesWith({ declaration: true }), "export {}\n")
      assert.strictEqual(yield* typesWith({ composite: true }), "export {}\n")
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
      assert.include(others, '"txt2img.json": {')
      assert.notInclude(others, "only/mine.json")
    })
  )

  it.effect("keeps the file TypeScript watches in the user's home folder on Windows too", () =>
    Effect.gen(function* () {
      const { open } = yield* typescript({ HOME: undefined, USERPROFILE: "/Users/ann" })
      const { watchedFiles } = yield* open({ url: yield* url })
      assert.deepStrictEqual(watchedFiles, ["/Users/ann/.cache/effect-comfy/changed"])
    })
  )

  it.effect("reports a `url` that is none, and an option it does not have", () =>
    Effect.gen(function* () {
      const { open } = yield* typescript()
      assert.deepStrictEqual((yield* open({ url: "gpu.lan:8188", user: "ann" })).optionDiagnostics, [
        { path: ["user"], messageText: 'Unexpected key with value "ann"', code: 1 },
        { path: ["url"], messageText: "must start with http:// or https://", code: 1 }
      ])
    })
  )
})
