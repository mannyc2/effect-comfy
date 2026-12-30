import { NodeHttpServer } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Formatter, Layer, Option, Queue, Schema, Stream, String, Struct } from "effect"
import { Sse } from "effect/encoding"
import { HttpClient, HttpClientRequest, type HttpClientResponse, HttpRouter, HttpServerRequest } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema, PromptState, RunSse } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { ApiWorkflow } from "../src/workflow/index.ts"
import { defectOf } from "./defects.ts"

// ComfyUI caches what a node made, so a workflow run again with the same seed runs nothing.
const workflow = (classType: string, seed = 1) => ({
  "3": { class_type: classType, inputs: { seed } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
})

const promptIdOf = (id: string) => ComfySchema.PromptId.make(id)

const decodeEvent = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(ComfySchema.RunEvent)))
const decodeState = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(PromptState.PromptState)))
const decodeError = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.toCodecJson(RunSse.RunError)))

// What a server's ComfyUI must not show a browser: where its code lives.
const serverPath = "/home/comfy/ComfyUI/execution.py"
const traceback = [`  File "${serverPath}", line 812, in validate_inputs`]

const checkpointIssue = (extraInfo: ComfySchema.ExtraInfo): ComfySchema.NodeErrors => ({
  "4": {
    classType: "CheckpointLoaderSimple",
    dependentOutputs: ["9"],
    errors: [
      {
        type: "value_not_in_list",
        message: "Value not in list",
        details: "ckpt_name: 'gone.safetensors' not in []",
        extraInfo
      }
    ]
  }
})

class Tenant extends Context.Service<Tenant, { readonly promptId: ComfySchema.PromptId }>()(
  "effect-comfy/test/RunSse/Tenant"
) {}

const runOfBody = Effect.gen(function* () {
  const { workflow: sent } = yield* HttpServerRequest.schemaBodyJson(
    Schema.Struct({ workflow: ApiWorkflow.ApiWorkflow })
  )
  const comfy = yield* ComfyClient.ComfyClient
  return comfy("Run", { workflow: sent })
})

const Routes = Layer.mergeAll(
  HttpRouter.add(
    "POST",
    "/events",
    Effect.flatMap(runOfBody, (run) => RunSse.fromEvents(run))
  ),
  HttpRouter.add(
    "POST",
    "/states",
    Effect.flatMap(runOfBody, (run) => RunSse.fromStates(PromptState.fold(run)))
  ),
  // A run that started, then sends nothing for as long as the client listens.
  HttpRouter.add(
    "GET",
    "/quiet",
    RunSse.fromEvents(
      Stream.concat(
        Stream.make(ComfySchema.RunEvent.cases.Started.make({ promptId: promptIdOf("quiet") })),
        Stream.never
      )
    )
  ),
  HttpRouter.add(
    "GET",
    "/tenant",
    Effect.provideService(
      RunSse.fromEvents(
        Stream.fromEffect(
          Effect.map(Effect.service(Tenant), ({ promptId }) => ComfySchema.RunEvent.cases.Started.make({ promptId }))
        )
      ),
      Tenant,
      { promptId: promptIdOf("tenant") }
    )
  ),
  HttpRouter.add(
    "GET",
    "/refused",
    RunSse.fromEvents(
      Stream.fail(
        new ComfyError.ComfyRequestError({
          reason: new ComfyError.ErrorStatus({
            status: 500,
            message: "ComfyUI answered 500 Internal Server Error",
            body: `Traceback (most recent call last):\n  File "${serverPath}", line 1`
          })
        })
      )
    )
  ),
  HttpRouter.add(
    "GET",
    "/invalid",
    RunSse.fromEvents(
      Stream.fail(
        new ComfyError.PromptValidationError({
          message: "Prompt outputs failed validation",
          errorType: "prompt_outputs_failed_validation",
          extraInfo: { traceback, cause: { attempts: [{ traceback, kind: "retry" }] } },
          nodeErrors: checkpointIssue({ inputName: "ckpt_name", traceback })
        })
      )
    )
  ),
  // ComfyUI queued what passed validation and reported the rest.
  HttpRouter.add(
    "GET",
    "/partial",
    RunSse.fromEvents(
      Stream.make(
        ComfySchema.RunEvent.cases.Queued.make({
          promptId: promptIdOf("partial"),
          queueNumber: 1,
          nodeErrors: checkpointIssue({ inputName: "ckpt_name", traceback })
        })
      ),
      { keepAlive: false }
    )
  ),
  HttpRouter.add(
    "GET",
    "/partial-states",
    RunSse.fromStates(
      PromptState.fold(
        Stream.make(
          ComfySchema.RunEvent.cases.Queued.make({
            promptId: promptIdOf("partial"),
            queueNumber: 1,
            nodeErrors: checkpointIssue({ inputName: "ckpt_name", traceback })
          })
        )
      ),
      { keepAlive: false }
    )
  )
)

// The routes on Node's HTTP server, whose `HttpClient` sends to it, over a fake ComfyUI in memory.
const Env = HttpRouter.serve(Routes, { disableListenLog: true, disableLogger: true }).pipe(
  Layer.provideMerge(NodeHttpServer.layerTest),
  Layer.provideMerge(FakeComfy.layerClient)
)

const postWorkflow = (path: string, body: ApiWorkflow.ApiWorkflow) =>
  HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(path), { workflow: body })

const eventsOf = (response: HttpClientResponse.HttpClientResponse) =>
  Stream.pipeThroughChannel(Stream.decodeText(response.stream), Sse.decode())

const collectEvents = (response: HttpClientResponse.HttpClientResponse) => Stream.runCollect(eventsOf(response))

const namesOf = (events: ReadonlyArray<{ readonly event: string }>) => Array.map(events, (event) => event.event)

const tagsOf = (events: ReadonlyArray<ComfySchema.RunEvent>) => Array.map(events, (event) => Struct.get(event, "_tag"))

const posted = (path: string) => Effect.flatMap(FakeComfy.Fake, (fake) => fake.posted(path))

// The text `chunks` gives until `done` holds of all of it.
const readUntil = <E>(chunks: Queue.Dequeue<string, E>, done: (text: string) => boolean) =>
  Effect.gen(function* () {
    let text = ""
    while (!done(text)) {
      text += yield* Queue.take(chunks)
    }
    return text
  })

const expectError = <S extends Schema.Top>(schema: S, value: unknown): S["Type"] =>
  Schema.is(schema)(value) ? value : assert.fail(`unexpected value: ${Formatter.format(value)}`)

const nonEmpty = <A>(values: ReadonlyArray<A>): Array.NonEmptyReadonlyArray<A> =>
  Array.isReadonlyArrayNonEmpty(values) ? values : assert.fail("the response sent no events")

const succeeded = (event: ComfySchema.RunEvent) =>
  ComfySchema.RunEvent.guards.Succeeded(event) ? event : assert.fail(`not Succeeded: ${Formatter.format(event)}`)

layer(Env, { buildPerTest: true })("RunSse", (it) => {
  it.effect("sends each event of a run, named by its tag, with its data as RunEvent encodes it", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const response = yield* http.execute(postWorkflow("/events", workflow("KSampler")))
      assert.strictEqual(response.status, 200)
      assert.strictEqual(response.headers["content-type"], "text/event-stream")
      assert.strictEqual(response.headers["cache-control"], "no-cache, no-transform")
      assert.strictEqual(response.headers["x-accel-buffering"], "no")

      const events = yield* collectEvents(response)
      const decoded = nonEmpty(yield* Effect.forEach(events, (event) => decodeEvent(event.data)))
      assert.deepStrictEqual(namesOf(events), tagsOf(decoded))

      // The same run, called directly, gives the same events.
      const comfy = yield* ComfyClient.ComfyClient
      const direct = nonEmpty(yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler", 2) })))
      assert.deepStrictEqual(tagsOf(decoded), tagsOf(direct))
      const first = Array.headNonEmpty(decoded)
      assert.isTrue(ComfySchema.RunEvent.guards.Queued(first))
      const last = succeeded(Array.lastNonEmpty(decoded))
      assert.deepStrictEqual(last.outputs, succeeded(Array.lastNonEmpty(direct)).outputs)
      assert.strictEqual(last.promptId, first.promptId)
    })
  )

  it.effect("sends a run's PromptState snapshots as state events, the last one succeeded", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const events = yield* collectEvents(yield* http.execute(postWorkflow("/states", workflow("KSampler"))))
      assert.isTrue(Array.every(namesOf(events), (name) => name === "state"))
      const states = yield* Effect.forEach(events, (event) => decodeState(event.data))
      assert.deepStrictEqual(Array.dedupeAdjacent(Array.map(states, (state) => Struct.get(state, "_tag"))), [
        "Queued",
        "Running",
        "Succeeded"
      ])
    })
  )

  it.effect("ends with an error event, its data the error as RunError encodes it, when the run fails", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const events = nonEmpty(yield* collectEvents(yield* http.execute(postWorkflow("/events", workflow("Fails")))))
      const last = Array.lastNonEmpty(events)
      assert.strictEqual(last.event, "error")
      assert.isFalse(Array.some(Array.initNonEmpty(events), (event) => event.event === "error"))
      const started = yield* decodeEvent(Array.headNonEmpty(events).data)
      const failed = expectError(ComfyError.RunFailed, yield* decodeError(last.data))
      assert.strictEqual(failed.promptId, started.promptId)

      // Folded into states, the failure is the last state's, not an error event.
      const states = nonEmpty(yield* collectEvents(yield* http.execute(postWorkflow("/states", workflow("Fails")))))
      assert.isTrue(Array.every(namesOf(states), (name) => name === "state"))
      const final = yield* decodeState(Array.lastNonEmpty(states).data)
      assert.isTrue(PromptState.guards.Failed(final))

      // A workflow ComfyUI refuses never has a state.
      const refused = yield* collectEvents(yield* http.execute(postWorkflow("/states", workflow("BadNode"))))
      assert.deepStrictEqual(namesOf(refused), ["error"])
    })
  )

  it.effect("sends no ComfyUI error body and no Python traceback", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient

      const refused = yield* http.get("/refused")
      const refusedText = yield* refused.text
      assert.isFalse(String.includes(refusedText, serverPath))
      const [refusal] = yield* Stream.runCollect(Stream.pipeThroughChannel(Stream.make(refusedText), Sse.decode()))
      assert.strictEqual(refusal?.event, "error")
      const requestError = expectError(ComfyError.ComfyRequestError, yield* decodeError(refusal?.data))
      assert.deepStrictEqual(
        requestError.reason,
        new ComfyError.ErrorStatus({ status: 500, message: "ComfyUI answered 500 Internal Server Error" })
      )

      const invalid = yield* collectEvents(yield* http.get("/invalid"))
      const validation = expectError(ComfyError.PromptValidationError, yield* decodeError(invalid[0]?.data))
      assert.deepStrictEqual(
        validation,
        new ComfyError.PromptValidationError({
          message: "Prompt outputs failed validation",
          errorType: "prompt_outputs_failed_validation",
          extraInfo: { cause: { attempts: [{ kind: "retry" }] } },
          nodeErrors: checkpointIssue({ inputName: "ckpt_name" })
        })
      )

      // Equality of errors leaves out their fields.
      assert.deepStrictEqual(validation.extraInfo, { cause: { attempts: [{ kind: "retry" }] } })
      assert.isFalse(Array.some(invalid, (event) => String.includes(event.data, serverPath)))

      const partial = yield* collectEvents(yield* http.get("/partial"))
      assert.deepStrictEqual(
        yield* decodeEvent(partial[0]?.data),
        ComfySchema.RunEvent.cases.Queued.make({
          promptId: promptIdOf("partial"),
          queueNumber: 1,
          nodeErrors: checkpointIssue({ inputName: "ckpt_name" })
        })
      )
      const partialStates = nonEmpty(yield* collectEvents(yield* http.get("/partial-states")))
      const queued = yield* decodeState(Array.lastNonEmpty(partialStates).data)
      assert.deepStrictEqual(queued.nodeErrors, checkpointIssue({ inputName: "ckpt_name" }))
    })
  )

  it.effect("runs the stream with the services the handler had", () =>
    Effect.gen(function* () {
      const http = yield* HttpClient.HttpClient
      const events = yield* collectEvents(yield* http.get("/tenant"))
      assert.deepStrictEqual(yield* Effect.forEach(events, (event) => decodeEvent(event.data)), [
        ComfySchema.RunEvent.cases.Started.make({ promptId: promptIdOf("tenant") })
      ])
    })
  )

  it.effect("sends a keep-alive comment every 15 seconds while the run sends nothing", () =>
    Effect.gen(function* () {
      const http = HttpClient.withScope(yield* HttpClient.HttpClient)
      const response = yield* http.get("/quiet")
      const chunks = yield* Stream.toQueue(Stream.decodeText(response.stream), { capacity: "unbounded" })
      const started = yield* readUntil(chunks, (text) => String.endsWith(text, "\n\n"))
      assert.isTrue(String.startsWith(started, "event: Started\n"))

      yield* TestClock.adjust("15 seconds")
      assert.strictEqual(yield* readUntil(chunks, (text) => String.endsWith(text, "\n\n")), ": keepalive\n\n")
      yield* TestClock.adjust("15 seconds")
      assert.strictEqual(yield* readUntil(chunks, (text) => String.endsWith(text, "\n\n")), ": keepalive\n\n")

      // An SSE reader skips the comments.
      const events = yield* Stream.runCollect(
        Stream.pipeThroughChannel(Stream.make(`${started}: keepalive\n\n`), Sse.decode())
      )
      assert.deepStrictEqual(namesOf(events), ["Started"])
    })
  )

  it.effect("stops the run in ComfyUI when the client goes away", () =>
    Effect.gen(function* () {
      const http = HttpClient.withScope(yield* HttpClient.HttpClient)
      // Reads until the run started, then closes the response.
      const started = yield* Effect.scoped(
        Effect.flatMap(http.execute(postWorkflow("/events", workflow("Busy"))), (response) =>
          Stream.runHead(
            Stream.mapEffect(
              Stream.filter(eventsOf(response), (event) => event.event === "Started"),
              (event) => decodeEvent(event.data)
            )
          )
        )
      )
      const { promptId } = Option.getOrElse(started, () => assert.fail("the response ended before the run started"))
      // The prompt runs until something interrupts it, so it ends only if the server stopped the run.
      const comfy = yield* ComfyClient.ComfyClient
      const ended = yield* Effect.flip(Stream.runDrain(comfy("WatchPrompt", { promptId })))
      assert.strictEqual(expectError(ComfyError.RunInterrupted, ended).promptId, promptId)
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }])
    })
  )

  it.effect("dies with InvalidOption for a keep-alive interval that is not a finite duration longer than zero", () =>
    Effect.gen(function* () {
      for (const keepAlive of [0, Number.POSITIVE_INFINITY, -5]) {
        const defect = yield* defectOf(RunSse.fromEvents(Stream.empty, { keepAlive }))
        assert.instanceOf(defect, ComfyConnection.InvalidOption)
        assert.strictEqual(defect.option, "keepAlive")
      }
    })
  )
})
