/**
 * Queueing checked against a model of ComfyUI over generated histories of
 * lost requests, lost answers, busy answers and prompts that finish between
 * calls. The real code must agree with the model on one thing: whatever goes
 * wrong, and however often the caller retries with the same prompt id,
 * ComfyUI queues each prompt id at most once, and a call that succeeds
 * reports where ComfyUI has it.
 *
 * Then following prompts and the queue over a ComfyUI made by hand, whose
 * events the test sends in the batches it needs.
 */
import { assert, describe, it } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Layer,
  Number,
  Option,
  PubSub,
  Queue,
  Record,
  Ref,
  Schema,
  Stream,
  String
} from "effect"
import { HttpBody, HttpClient, HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyConnection, ComfyError, ComfyEvents, ComfySchema } from "../../src/index.ts"
import * as ComfyHttp from "../../src/internal/http.ts"
import * as Prompts from "../../src/internal/prompts.ts"

// What happens to one request: it arrives and is answered, it is lost on
// the way, its answer is lost after ComfyUI acted on it, or ComfyUI answers
// 503 without acting. `finishes` moves the oldest queued prompt to the
// history before the request arrives.
const Step = Schema.Struct({
  fault: Schema.Literals(["none", "lostRequest", "lostAnswer", "busy"]),
  finishes: Schema.Boolean
})
type Step = typeof Step.Type

const promptIds = Array.map(["1", "2", "3"], (n) =>
  ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)
)

interface Model {
  readonly queue: ReadonlyArray<{ readonly number: number; readonly promptId: string }>
  readonly history: Readonly<Record<string, number>>
  // How many times ComfyUI queued each prompt id.
  readonly accepted: Readonly<Record<string, number>>
  readonly next: number
  readonly steps: ReadonlyArray<Step>
}

const PostedPrompt = Schema.fromJsonString(Schema.Struct({ prompt_id: Schema.String }))

const answer = (request: HttpClientRequest.HttpClientRequest, status: number, body: unknown) =>
  HttpClientResponse.fromWeb(request, Response.json(body, { status }))

const lost = (request: HttpClientRequest.HttpClientRequest) =>
  new HttpClientError.HttpClientError({
    reason: new HttpClientError.TransportError({ request, description: "connection reset" })
  })

const finishOldest = (model: Model): Model => {
  const [oldest, ...rest] = model.queue
  return oldest === undefined
    ? model
    : { ...model, queue: rest, history: { ...model.history, [oldest.promptId]: oldest.number } }
}

// ComfyUI's answer to a request that arrived: `/prompt` queues the id it is
// given whether or not it has it already, as ComfyUI does.
const serve = (model: Model, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const path = new URL(request.url).pathname
    if (request.method === "POST" && path === "/api/prompt") {
      const body = request.body
      const text = body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(body.body) : ""
      const { prompt_id } = yield* Schema.decodeEffect(PostedPrompt)(text).pipe(Effect.orDie)
      const queued: Model = {
        ...model,
        queue: [...model.queue, { number: model.next, promptId: prompt_id }],
        accepted: { ...model.accepted, [prompt_id]: (model.accepted[prompt_id] ?? 0) + 1 },
        next: Number.increment(model.next)
      }
      return [queued, answer(request, 200, { prompt_id, number: model.next })] as const
    }
    if (request.method === "GET" && path === "/api/queue") {
      const items = Array.map(model.queue, ({ number, promptId }) => [number, promptId, {}, {}, []])
      return [model, answer(request, 200, { queue_running: [], queue_pending: items })] as const
    }
    if (request.method === "GET" && String.startsWith(path, "/api/history/")) {
      const promptId = decodeURIComponent(String.slice(path, "/api/history/".length))
      const entry = Option.map(Record.get(model.history, promptId), (number) => ({
        [promptId]: { prompt: [number, promptId, {}, {}, []], outputs: {}, status: { status_str: "success" } }
      }))
      return [
        model,
        answer(
          request,
          200,
          Option.getOrElse(entry, () => ({}))
        )
      ] as const
    }
    return yield* Effect.die(`the model has no ${request.method} ${path}`)
  })

// ComfyUI as the model, reached through the faults of the generated steps.
const modelServer = (model: Ref.Ref<Model>) =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      const before = yield* Ref.get(model)
      const [step, ...steps] = before.steps
      const { fault, finishes } = step ?? { fault: "none", finishes: false }
      const now = { ...(finishes ? finishOldest(before) : before), steps }
      yield* Ref.set(model, now)
      if (fault === "lostRequest") {
        return yield* lost(request)
      }
      if (fault === "busy") {
        return answer(request, 503, {})
      }
      const [after, response] = yield* serve(now, request)
      yield* Ref.set(model, after)
      return fault === "lostAnswer" ? yield* lost(request) : response
    })
  )

const prompts = (model: Ref.Ref<Model>) =>
  Effect.map(
    Layer.build(
      Prompts.layer.pipe(
        Layer.provide(ComfyHttp.layer),
        Layer.provideMerge(ComfyConnection.layer({ baseUrl: new URL("http://comfy.test"), clientId: "client" })),
        Layer.provide(Layer.succeed(HttpClient.HttpClient, modelServer(model))),
        Layer.provide(Socket.layerWebSocketConstructorGlobal)
      )
    ),
    (context) => Context.get(context, Prompts.Prompts)
  )

describe("Prompts.queuePrompt", () => {
  // Planted bugs, each seen to fail this before it was trusted:
  // - the retry posted again without looking in the queue (a lost answer queued the prompt twice);
  // - the retry looked in the queue but not the history (a prompt that finished in between was queued twice);
  // - a caller's own id was posted without looking first (the caller's retry queued it twice).
  it.effect.prop(
    "queues each prompt id at most once, however requests fail and the caller retries",
    {
      steps: Schema.Array(Step).check(Schema.isMaxLength(24)),
      retries: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))
    },
    ({ retries, steps }) =>
      Effect.gen(function* () {
        const model = yield* Ref.make<Model>({ queue: [], history: {}, accepted: {}, next: 0, steps })
        const comfy = yield* prompts(model)
        for (const promptId of promptIds) {
          const call = comfy.queuePrompt({ workflow: {}, promptId })
          // The caller retries a failed call with the same id, as QueuePrompt asks.
          const exit = yield* Effect.exit(Effect.retry(call, { times: retries }))
          const after = yield* Ref.get(model)
          assert.isAtMost(after.accepted[promptId] ?? 0, 1, `${promptId} was queued more than once`)
          assert.isFalse(Exit.hasDies(exit))
          if (Exit.isSuccess(exit)) {
            const queued = Array.findFirst(after.queue, (entry) => entry.promptId === promptId)
            const number = Option.orElse(
              Option.map(queued, (entry) => entry.number),
              () => Record.get(after.history, promptId)
            )
            assert.deepStrictEqual(number, Option.some(exit.value.queueNumber))
          } else {
            assert.isTrue(
              Option.exists(Exit.findErrorOption(exit), (error) => Schema.is(ComfyError.ComfyRequestError)(error))
            )
          }
        }
      }).pipe(Effect.scoped)
  )
})

const postedBody = (request: HttpClientRequest.HttpClientRequest) =>
  request.body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(request.body.body) : ""

// A ComfyUI whose answers come from `answering`, and whose events are the
// ones the test sends. Events sent together arrive together, as a socket
// delivers frames that come at once.
const handMade = (
  answering: (
    request: HttpClientRequest.HttpClientRequest,
    path: string
  ) => Effect.Effect<HttpClientResponse.HttpClientResponse>
) =>
  Effect.gen(function* () {
    const pubsub = yield* PubSub.unbounded<ComfyEvents.ServerEvent>()
    const server = HttpClient.make((request) => answering(request, new URL(request.url).pathname))
    const connection = ComfyConnection.ComfyConnection.of({
      baseUrl: new URL("http://comfy.test"),
      clientId: "client",
      http: HttpClient.mapRequest(server, (request) => HttpClientRequest.prependUrl(request, "http://comfy.test")),
      events: PubSub.subscribe(pubsub),
      connects: Effect.succeed(1),
      state: Stream.make(ComfyConnection.ConnectionState.cases.Connected.make({})),
      reactivity: yield* Reactivity.make,
      checkAfter: Duration.seconds(5),
      unreachableAfter: Duration.seconds(30)
    })
    const context = yield* Layer.build(
      Prompts.layer.pipe(
        Layer.provide(ComfyHttp.layer),
        Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, connection))
      )
    )
    return {
      prompts: Context.get(context, Prompts.Prompts),
      send: (events: ReadonlyArray<ComfyEvents.ServerEvent>) => PubSub.publishAll(pubsub, events)
    }
  })

// Queues every prompt as number 1, lists an empty queue, and answers
// `GET /history` with something that is not JSON.
const unreadableHistory = handMade((request, path) =>
  Effect.gen(function* () {
    if (request.method === "POST" && path === "/api/prompt") {
      const { prompt_id } = yield* Schema.decodeEffect(PostedPrompt)(postedBody(request)).pipe(Effect.orDie)
      return answer(request, 200, { prompt_id, number: 1 })
    }
    if (request.method === "GET" && path === "/api/queue") {
      return answer(request, 200, { queue_running: [], queue_pending: [] })
    }
    if (request.method === "GET" && String.startsWith(path, "/api/history/")) {
      return HttpClientResponse.fromWeb(
        request,
        new Response("<html>not json", { headers: { "content-type": "application/json" } })
      )
    }
    return yield* Effect.die(`no ${request.method} ${path}`)
  })
)

describe("Prompts.run", () => {
  it.effect("ends with the failure its events report, though the check they also ask for fails", () =>
    Effect.gen(function* () {
      const comfy = yield* unreadableHistory
      const events = yield* Stream.toQueue(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }) }), {
        capacity: "unbounded"
      })
      const first = yield* Queue.take(events)
      const promptId = ComfySchema.RunEvent.guards.Queued(first) ? first.promptId : assert.fail("not Queued")
      const failure = { promptId, nodeId: "3", classType: "KSampler", exceptionType: "RuntimeError" }
      // ComfyUI reports the error, writes the history, then sends `executing`
      // with no node, which asks for the history.
      yield* comfy.send([
        ComfyEvents.ServerEvent.cases.ExecutionError.make({ ...failure, message: "out of memory" }),
        ComfyEvents.ServerEvent.cases.Executing.make({ promptId, nodeId: null })
      ])
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(events)),
        new ComfyError.RunFailed({ ...failure, message: "out of memory" })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("emits steps in a batch before checking after an earlier Executing(node: null)", () =>
    Effect.gen(function* () {
      const comfy = yield* unreadableHistory
      const events = yield* Stream.toQueue(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }) }), {
        capacity: "unbounded"
      })
      const first = yield* Queue.take(events)
      const promptId = ComfySchema.RunEvent.guards.Queued(first) ? first.promptId : assert.fail("not Queued")
      const output = { images: [{ filename: "out.png", subfolder: "", type: "output" }] }
      const failure = { promptId, nodeId: "3", classType: "KSampler", exceptionType: "RuntimeError" }
      // An unattributed `executing` with `node: null` (e.g. an earlier prompt
      // finishing) arrives in the same batch ahead of our prompt's events.
      yield* comfy.send([
        ComfyEvents.ServerEvent.cases.Executing.make({ promptId: undefined, nodeId: null }),
        ComfyEvents.ServerEvent.cases.Executed.make({ promptId, nodeId: "9", output }),
        ComfyEvents.ServerEvent.cases.ExecutionError.make({ ...failure, message: "out of memory" })
      ])
      assert.deepStrictEqual(
        yield* Queue.take(events),
        ComfySchema.RunEvent.cases.Executed.make({ promptId, nodeId: "9", output })
      )
      assert.deepStrictEqual(
        yield* Effect.flip(Queue.collect(events)),
        new ComfyError.RunFailed({ ...failure, message: "out of memory" })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("checks the history once per batch even when multiple Executing(node: null) arrive together", () =>
    Effect.gen(function* () {
      const historyCalls = yield* Ref.make(0)
      const comfy = yield* handMade((request, path) =>
        Effect.gen(function* () {
          if (request.method === "POST" && path === "/api/prompt") {
            const { prompt_id } = yield* Schema.decodeEffect(PostedPrompt)(postedBody(request)).pipe(Effect.orDie)
            return answer(request, 200, { prompt_id, number: 1 })
          }
          if (request.method === "GET" && path === "/api/queue") {
            return answer(request, 200, { queue_running: [], queue_pending: [] })
          }
          if (request.method === "GET" && String.startsWith(path, "/api/history/")) {
            const promptId = decodeURIComponent(String.slice(path, "/api/history/".length))
            yield* Ref.update(historyCalls, (count) => count + 1)
            return answer(request, 200, {
              [promptId]: { prompt: [1, promptId, {}, {}, []], outputs: {}, status: { status_str: "success" } }
            })
          }
          return yield* Effect.die(`no ${request.method} ${path}`)
        })
      )
      const events = yield* Stream.toQueue(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }) }), {
        capacity: "unbounded"
      })
      const first = yield* Queue.take(events)
      const promptId = ComfySchema.RunEvent.guards.Queued(first) ? first.promptId : assert.fail("not Queued")
      yield* comfy.send([
        ComfyEvents.ServerEvent.cases.Executing.make({ promptId: undefined, nodeId: null }),
        ComfyEvents.ServerEvent.cases.Executing.make({ promptId, nodeId: null })
      ])
      const rest = yield* Queue.collect(events)
      assert.deepStrictEqual(rest, [ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })])
      assert.strictEqual(yield* Ref.get(historyCalls), 1)
    }).pipe(Effect.scoped)
  )
})

// ComfyUI's report on a node whose outputs it left out of a workflow it
// queued, as `validate_prompt` writes it.
const leftOut = {
  "4": {
    errors: [
      {
        type: "value_not_in_list",
        message: "Value not in list",
        details: "ckpt_name: 'gone.safetensors' not in []",
        extra_info: { input_name: "ckpt_name" }
      }
    ],
    dependent_outputs: ["9"],
    class_type: "CheckpointLoaderSimple"
  }
}

// How the client reads `leftOut`.
const leftOutReport: ComfySchema.NodeErrors = {
  "4": {
    classType: "CheckpointLoaderSimple",
    dependentOutputs: ["9"],
    errors: [
      {
        type: "value_not_in_list",
        message: "Value not in list",
        details: "ckpt_name: 'gone.safetensors' not in []",
        extraInfo: { inputName: "ckpt_name" }
      }
    ]
  }
}

const PostedWorkflow = Schema.fromJsonString(
  Schema.Struct({ prompt_id: Schema.String, prompt: Schema.Record(Schema.String, Schema.Unknown) })
)

// Queues every workflow as number 1, leaving out the outputs of a workflow
// with a node "4" as ComfyUI leaves out outputs that fail validation, and
// lists an empty queue.
const leavesOut = handMade((request, path) =>
  Effect.gen(function* () {
    if (request.method === "POST" && path === "/api/prompt") {
      const { prompt, prompt_id } = yield* Schema.decodeEffect(PostedWorkflow)(postedBody(request)).pipe(Effect.orDie)
      return answer(request, 200, { prompt_id, number: 1, node_errors: Record.has(prompt, "4") ? leftOut : {} })
    }
    if (request.method === "GET" && path === "/api/queue") {
      return answer(request, 200, { queue_running: [], queue_pending: [] })
    }
    return yield* Effect.die(`no ${request.method} ${path}`)
  })
)

describe("A workflow ComfyUI queues without some of its outputs", () => {
  it.effect("comes with ComfyUI's report on the nodes it left out, from queuePrompt and in Queued", () =>
    Effect.gen(function* () {
      const comfy = yield* leavesOut
      const workflow = { "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "gone.safetensors" } } }
      const queued = yield* comfy.prompts.queuePrompt({ workflow })
      assert.deepStrictEqual(queued, { promptId: queued.promptId, queueNumber: 1, nodeErrors: leftOutReport })
      // A workflow queued whole has no report.
      const whole = yield* comfy.prompts.queuePrompt({ workflow: {} })
      assert.deepStrictEqual(whole, { promptId: whole.promptId, queueNumber: 1 })

      const events = yield* Stream.toQueue(comfy.prompts.run({ prompt: Effect.succeed({ workflow }) }), {
        capacity: "unbounded"
      })
      const first = yield* Queue.take(events)
      assert.deepStrictEqual(ComfySchema.RunEvent.guards.Queued(first) ? first.nodeErrors : undefined, leftOutReport)
    }).pipe(Effect.scoped)
  )
})

// A report a custom node, or a server that is not ComfyUI, might send: an
// entry that is not an object, fields of the wrong type, a known key under
// the client's own name, and a key of its own.
const oddReport = {
  "4": "not an object",
  "5": {
    errors: [
      "a bare string",
      { type: 7, message: null, extra_info: [1, 2] },
      {
        type: "custom_validation_failed",
        message: "Custom validation failed for node",
        details: "image - Invalid image file: cat.png",
        extra_info: { input_name: "image", inputName: 3, input_config: null, traceback: "not a list", hint: "x" }
      }
    ],
    dependent_outputs: ["9", 9, null],
    class_type: ["LoadImage"]
  },
  "6": { errors: "none", dependent_outputs: "9", class_type: "SaveImage" }
}

// What the client keeps of `oddReport`.
const oddReportRead: ComfySchema.NodeErrors = {
  "4": { classType: "", dependentOutputs: [], errors: [] },
  "5": {
    classType: "",
    dependentOutputs: ["9"],
    errors: [
      { type: "", message: "", details: "", extraInfo: {} },
      {
        type: "custom_validation_failed",
        message: "Custom validation failed for node",
        details: "image - Invalid image file: cat.png",
        extraInfo: { inputName: "image", inputConfig: null, hint: "x" }
      }
    ]
  },
  "6": { classType: "SaveImage", dependentOutputs: [], errors: [] }
}

// Rejects a workflow with a node "4", and queues any other with `oddReport`
// for the outputs it left out.
const answersOddly = handMade((request, path) =>
  Effect.gen(function* () {
    if (request.method === "POST" && path === "/api/prompt") {
      const { prompt, prompt_id } = yield* Schema.decodeEffect(PostedWorkflow)(postedBody(request)).pipe(Effect.orDie)
      return Record.has(prompt, "4")
        ? answer(request, 400, {
            error: {
              type: "prompt_outputs_failed_validation",
              message: "Prompt outputs failed validation",
              details: "",
              extra_info: { node_id: 5, class_type: null }
            },
            node_errors: oddReport
          })
        : answer(request, 200, { prompt_id, number: 1, node_errors: oddReport })
    }
    return yield* Effect.die(`no ${request.method} ${path}`)
  })
)

describe("A validation report a custom node or another server wrote", () => {
  it.effect("keeps what it can read, so neither the rejection nor the queued prompt is lost", () =>
    Effect.gen(function* () {
      const comfy = yield* answersOddly
      const rejected = yield* Effect.flip(comfy.prompts.queuePrompt({ workflow: { "4": {} } }))
      assert.instanceOf(rejected, ComfyError.PromptValidationError)
      assert.isUndefined(rejected.details)
      // Neither `node_id` nor `class_type` is a string, which leaves nothing.
      assert.isUndefined(rejected.extraInfo)
      assert.deepStrictEqual(rejected.nodeErrors, oddReportRead)
      assert.deepStrictEqual(ComfyError.missingInputFiles(rejected), [
        { nodeId: "5", classType: "", inputName: "image", file: "cat.png" }
      ])
      const queued = yield* comfy.prompts.queuePrompt({ workflow: {} })
      assert.deepStrictEqual(queued, { promptId: queued.promptId, queueNumber: 1, nodeErrors: oddReportRead })
    }).pipe(Effect.scoped)
  )
})

describe("Prompts.queueStatus", () => {
  it.effect("reads the queue again after a read that failed, though other events keep coming", () =>
    Effect.gen(function* () {
      const queued = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000011")
      const running = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000012")
      const pending = yield* Ref.make<ReadonlyArray<string>>([])
      const busy = yield* Ref.make(false)
      const refused = yield* Deferred.make<void>()
      const comfy = yield* handMade((request, path) =>
        Effect.gen(function* () {
          if (request.method !== "GET" || path !== "/api/queue") {
            return yield* Effect.die(`no ${request.method} ${path}`)
          }
          if (yield* Ref.getAndSet(busy, false)) {
            yield* Deferred.succeed(refused, undefined)
            return answer(request, 503, {})
          }
          const items = Array.map(yield* Ref.get(pending), (promptId, number) => [number, promptId, {}, {}, []])
          return answer(request, 200, { queue_running: [], queue_pending: items })
        })
      )
      const queues = yield* Stream.toQueue(comfy.prompts.queueStatus, { capacity: "unbounded" })
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      // A prompt is queued, and the read its status asks for is answered 503.
      yield* Ref.set(pending, [queued])
      yield* Ref.set(busy, true)
      yield* comfy.send([ComfyEvents.ServerEvent.cases.Status.make({ queueRemaining: 1 })])
      yield* Deferred.await(refused)
      // The running prompt's progress comes more often than `checkAfter`.
      for (const value of [1, 2]) {
        yield* TestClock.adjust("3 seconds")
        yield* comfy.send([
          ComfyEvents.ServerEvent.cases.Progress.make({ promptId: running, nodeId: "3", value, max: 20 })
        ])
      }
      assert.deepStrictEqual(yield* Queue.take(queues), {
        running: [],
        pending: [{ promptId: queued, queueNumber: 0 }]
      })
    }).pipe(Effect.scoped)
  )

  it.effect("waits checkAfter from the end of a slow GET /queue rather than polling back to back", () =>
    Effect.gen(function* () {
      const gates = yield* Queue.unbounded<Deferred.Deferred<void>>()
      const comfy = yield* handMade((request, path) =>
        Effect.gen(function* () {
          if (request.method !== "GET" || path !== "/api/queue") {
            return yield* Effect.die(`no ${request.method} ${path}`)
          }
          const gate = yield* Deferred.make<void>()
          yield* Queue.offer(gates, gate)
          yield* Deferred.await(gate)
          return answer(request, 200, { queue_running: [], queue_pending: [] })
        })
      )
      const queues = yield* Stream.toQueue(comfy.prompts.queueStatus, { capacity: "unbounded" })

      // Initial GET /queue takes longer than checkAfter (5s).
      const first = yield* Queue.take(gates)
      yield* TestClock.adjust("6 seconds")
      yield* Deferred.succeed(first, undefined)
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })

      // Next poll waits a full checkAfter (5s) after the initial read completed.
      yield* TestClock.adjust("4 seconds")
      assert.strictEqual(yield* Queue.size(gates), 0)
      yield* TestClock.adjust("1 second")
      const second = yield* Queue.take(gates)

      // Subsequent slow GET /queue also resets its deadline after completing.
      yield* TestClock.adjust("6 seconds")
      yield* Deferred.succeed(second, undefined)
      yield* TestClock.adjust("4 seconds")
      assert.strictEqual(yield* Queue.size(gates), 0)
      yield* TestClock.adjust("1 second")
      const third = yield* Queue.take(gates)
      yield* Deferred.succeed(third, undefined)
    }).pipe(Effect.scoped)
  )
})
