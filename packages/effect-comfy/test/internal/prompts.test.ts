/**
 * Queueing checked against a model of ComfyUI over generated histories of
 * lost requests, answers that are lost, break off or come from a proxy that gave
 * up, prompts that ComfyUI queues only after it answered another call, busy
 * answers and prompts that finish between calls. The real code must agree with
 * the model on one thing: whatever goes wrong, and however often the caller
 * retries with the same prompt id, ComfyUI queues each prompt id at most once,
 * and a call that succeeds reports where ComfyUI has it.
 *
 * Then following prompts and the queue over a ComfyUI made by hand, whose
 * events the test sends in the batches it needs.
 */
import { assert, describe, it } from "@effect/vitest"
import {
  Array,
  Clock,
  Context,
  Deferred,
  Duration,
  Effect,
  Exit,
  Fiber,
  Latch,
  Layer,
  MutableRef,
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
import * as Network from "../network.ts"

// What happens to one request: it arrives and is answered, it is lost on
// the way, its answer is lost or breaks off after ComfyUI acted on it, a proxy
// answers 504 in its place, its connection is lost and ComfyUI acts on it all the
// same, but only after the next one (a large prompt), or ComfyUI answers 503
// without acting. `finishes` moves the oldest queued prompt to the history before
// the request arrives.
const Step = Schema.Struct({
  fault: Schema.Literals(["none", "lostRequest", "lostAnswer", "cutAnswer", "gaveUp", "late", "busy"]),
  finishes: Schema.Boolean
})
type Step = typeof Step.Type
const Steps = Schema.Array(Step).check(Schema.isMaxLength(12))

const promptIds = Array.map(["1", "2", "3"], (n) =>
  ComfySchema.PromptId.make(`00000000-0000-4000-8000-00000000000${n}`)
)

interface Model {
  readonly queue: ReadonlyArray<{ readonly number: number; readonly promptId: string }>
  readonly history: Readonly<Record<string, number>>
  // How many times ComfyUI queued each prompt id.
  readonly accepted: Readonly<Record<string, number>>
  readonly next: number
  // What ComfyUI has yet to act on.
  readonly late: Option.Option<HttpClientRequest.HttpClientRequest>
  // What happens to the next requests that queue a prompt, and to those that look for one.
  readonly posts: ReadonlyArray<Step>
  readonly looks: ReadonlyArray<Step>
}

const PostedPrompt = Schema.fromJsonString(Schema.Struct({ prompt_id: Schema.String }))
const DeletedPrompts = Schema.fromJsonString(Schema.Struct({ delete: Schema.Array(Schema.String) }))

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
const answerOf = (model: Ref.Ref<Model>, request: HttpClientRequest.HttpClientRequest) =>
  Effect.gen(function* () {
    const before = yield* Ref.get(model)
    const kind = request.method === "POST" ? "posts" : "looks"
    const [step, ...later] = before[kind]
    const { fault, finishes } = step ?? { fault: "none", finishes: false }
    const now = { ...(finishes ? finishOldest(before) : before), [kind]: later }
    yield* Ref.set(model, now)
    if (fault === "lostRequest") {
      return yield* lost(request)
    }
    if (fault === "busy") {
      return answer(request, 503, {})
    }
    if (fault === "late") {
      yield* Ref.set(model, { ...now, late: Option.some(request) })
      return yield* lost(request)
    }
    const [after, response] = yield* serve(now, request)
    yield* Ref.set(model, after)
    if (fault === "gaveUp") {
      return answer(request, 504, {})
    }
    if (fault === "cutAnswer") {
      return yield* Network.cutShort.answer(request, Effect.succeed(response))
    }
    return fault === "lostAnswer" ? yield* lost(request) : response
  })

const modelServer = (model: Ref.Ref<Model>) =>
  HttpClient.make((request) =>
    Effect.gen(function* () {
      const { late } = yield* Ref.getAndUpdate(model, (now) => ({ ...now, late: Option.none() }))
      const answered = yield* Effect.exit(answerOf(model, request))
      if (Option.isSome(late)) {
        const [after] = yield* serve(yield* Ref.get(model), late.value)
        yield* Ref.set(model, after)
      }
      return yield* answered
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
  // - the retry looked for the prompt once only (one that ComfyUI was slow to queue was queued twice);
  // - the retry posted again without looking in the queue (a lost answer queued the prompt twice);
  // - the retry looked in the queue but not the history (a prompt that finished in between was queued twice);
  // - a caller's own id was posted without looking first (the caller's retry queued it twice).
  it.effect.prop(
    "queues each prompt id at most once, however requests fail and the caller retries",
    {
      posts: Steps,
      looks: Steps,
      retries: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 3 }))
    },
    ({ looks, posts, retries }) =>
      Effect.gen(function* () {
        const model = yield* Ref.make<Model>({
          queue: [],
          history: {},
          accepted: {},
          next: 0,
          late: Option.none(),
          posts,
          looks
        })
        const comfy = yield* prompts(model)
        for (const promptId of promptIds) {
          const call = comfy.queuePrompt({ workflow: {}, promptId })
          // The caller retries a failed call with the same id, as QueuePrompt asks.
          const exit = yield* Network.inTime(Effect.exit(Effect.retry(call, { times: retries })))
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
      }).pipe(Effect.scoped),
    { arbitrary: { runs: 500 } }
  )
})

const postedBody = (request: HttpClientRequest.HttpClientRequest) =>
  request.body instanceof HttpBody.Uint8Array ? new TextDecoder().decode(request.body.body) : ""

const CheckAfter = Context.Reference("test/CheckAfter", { defaultValue: () => Duration.seconds(5) })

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
      checkAfter: yield* CheckAfter,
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

// A ComfyUI that is slow to queue a prompt: it reads a large one in parts, or a
// node of it checks its inputs elsewhere, and answers others meanwhile. Before
// that it can be `busy`, as with a list of all its nodes, and answers nobody.
// `hangs` leaves the first look at its queue without an answer.
const slowToQueue = Effect.fnUntraced(function* (busy: Duration.Input, { hangs = false } = {}) {
  const isFirst = yield* Ref.make(hangs)
  const isFree = yield* Latch.make(true)
  const posted = yield* Latch.make()
  const waiting = yield* Ref.make<ReadonlyArray<string>>([])
  const taken = yield* Ref.make<ReadonlyArray<string>>([])
  const comfy = yield* handMade((request, path) =>
    Effect.gen(function* () {
      if (request.method === "POST" && path === "/api/prompt") {
        const { prompt_id } = yield* Schema.decodeEffect(PostedPrompt)(postedBody(request)).pipe(Effect.orDie)
        yield* isFree.close
        yield* Effect.forkDetach(Effect.delay(isFree.open, busy))
        yield* posted.open
        // It goes on when its caller has gone.
        const queueing = Effect.andThen(
          isFree.await,
          Effect.delay(
            Ref.update(waiting, (ids) => [...ids, prompt_id]),
            "300 millis"
          )
        )
        yield* Fiber.join(yield* Effect.forkDetach(queueing))
        return answer(request, 200, { prompt_id, number: 1 })
      }
      yield* isFree.await
      if (request.method === "POST" && path === "/api/queue") {
        const deleted = yield* Schema.decodeEffect(DeletedPrompts)(postedBody(request)).pipe(Effect.orDie)
        yield* Ref.update(taken, (ids) => [...ids, ...deleted.delete])
        yield* Ref.update(waiting, (ids) => Array.difference(ids, deleted.delete))
        return answer(request, 200, {})
      }
      if (yield* Ref.getAndSet(isFirst, false)) {
        return yield* Effect.never
      }
      const items = Array.map(yield* Ref.get(waiting), (promptId) => [1, promptId, {}, {}, []])
      return answer(request, 200, path === "/api/queue" ? { queue_running: [], queue_pending: items } : {})
    })
  )
  return { prompts: comfy.prompts, posted: posted.await, waiting: Ref.get(waiting), taken: Ref.get(taken) }
})

describe("A call that stops while ComfyUI is still to queue its prompt", () => {
  const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000021")

  it.effect.each([
    ["answers others meanwhile", "0 seconds"],
    ["answers nobody for three seconds", "3 seconds"]
  ] as const)("takes the prompt off the queue when it is a run, of a ComfyUI that %s", ([, busy]) =>
    Effect.gen(function* () {
      const comfy = yield* slowToQueue(busy)
      const run = yield* Effect.forkScoped(
        Stream.runDrain(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }), promptId }))
      )
      yield* comfy.posted
      // Under this clock, a stop that waited for anything would never end.
      yield* Fiber.interrupt(run)
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* comfy.taken, [promptId])
      assert.deepStrictEqual(yield* comfy.waiting, [])
    }).pipe(Effect.scoped)
  )

  it.effect("leaves it to the next call with its id, which does not queue it again", () =>
    Effect.gen(function* () {
      const comfy = yield* slowToQueue("0 seconds")
      const queueing = yield* Effect.forkScoped(comfy.prompts.queuePrompt({ workflow: {}, promptId }))
      yield* comfy.posted
      yield* Fiber.interrupt(queueing)
      const again = yield* Effect.forkScoped(comfy.prompts.queuePrompt({ workflow: {}, promptId }))
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual((yield* Fiber.join(again)).promptId, promptId)
      assert.deepStrictEqual(yield* comfy.waiting, [promptId])
    }).pipe(Effect.scoped)
  )
})

describe("A run with the id of one that was stopped, and that ComfyUI still runs", () => {
  it.effect("waits for it to end and runs again, also when a proxy answered the interrupt with a 504", () =>
    Effect.gen(function* () {
      const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000022")
      const running = yield* Ref.make<ReadonlyArray<string>>([])
      const posts = yield* Ref.make(0)
      const comfy = yield* handMade((request, path) =>
        Effect.gen(function* () {
          if (path === "/api/interrupt") {
            return answer(request, 504, {})
          }
          if (request.method === "POST" && path === "/api/prompt") {
            yield* Ref.update(posts, (count) => count + 1)
            yield* Ref.set(running, [promptId])
            return answer(request, 200, { prompt_id: promptId, number: 1 })
          }
          const items = Array.map(yield* Ref.get(running), (id) => [1, id, {}, {}, []])
          return answer(request, 200, path === "/api/queue" ? { queue_running: items, queue_pending: [] } : {})
        })
      )
      const run = Stream.runDrain(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }), promptId }))
      const stopped = yield* Effect.forkScoped(run, { startImmediately: true })
      yield* TestClock.adjust("1 second")
      yield* Fiber.interrupt(stopped)
      yield* Effect.forkScoped(run, { startImmediately: true })
      yield* TestClock.adjust("1 second")
      yield* Ref.set(running, [])
      yield* TestClock.adjust("10 seconds")
      assert.strictEqual(yield* Ref.get(posts), 2)
    }).pipe(Effect.scoped)
  )
})

describe("A run that is stopped while another stream's look at the queue hangs", () => {
  it.effect("takes its prompt off the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* slowToQueue("0 seconds", { hangs: true })
      const watching = Stream.runDrain(comfy.prompts.watch({ promptId: yield* ComfySchema.randomPromptId }))
      yield* Effect.forkScoped(watching, { startImmediately: true })
      const running = Stream.runDrain(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }) }))
      const run = yield* Effect.forkScoped(running)
      yield* TestClock.adjust("1 second")
      const queued = yield* comfy.waiting
      assert.lengthOf(queued, 1)
      yield* Effect.forkScoped(Fiber.interrupt(run))
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(yield* comfy.taken, queued)
    }).pipe(Effect.scoped, Effect.provideService(CheckAfter, Duration.seconds(15)))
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
      const rejected = yield* Effect.flip(
        comfy.prompts.queuePrompt({ workflow: { "4": { class_type: "Odd", inputs: {} } } })
      )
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

// The test clock, but its monotonic time also goes on while the program stands
// still, as when a laptop sleeps or a browser freezes a tab: `standStill` moves
// it on and no timer fires, so all that was due by then comes late.
const makeClock = Effect.gen(function* () {
  const clock = yield* Clock.Clock
  const ahead = MutableRef.make(0n)
  const monotonicTimeNanosUnsafe = () => clock.monotonicTimeNanosUnsafe() + MutableRef.get(ahead)
  return {
    clock: {
      currentTimeMillisUnsafe: () => clock.currentTimeMillisUnsafe(),
      currentTimeMillis: clock.currentTimeMillis,
      currentTimeNanosUnsafe: () => clock.currentTimeNanosUnsafe(),
      currentTimeNanos: clock.currentTimeNanos,
      monotonicTimeNanosUnsafe,
      monotonicTimeNanos: Effect.sync(() => monotonicTimeNanosUnsafe()),
      sleep: (duration: Duration.Duration) => clock.sleep(duration)
    } satisfies Clock.Clock,
    standStill: (duration: Duration.Input) =>
      Effect.sync(() => {
        MutableRef.update(ahead, (nanos) => nanos + Duration.toNanosUnsafe(duration))
      })
  }
})

// A run on a ComfyUI that has its prompt in the queue until `finish`. `reach` says whether
// requests get through: refused, or left without an answer. `checks` counts
// those for the queue, which each check starts with, and `posts` lists every path that something was posted to.
const runOver = Effect.gen(function* () {
  const { clock, standStill } = yield* makeClock
  const reach = yield* Ref.make<"answers" | "refuses" | "silent">("answers")
  const isDone = yield* Ref.make(false)
  const checks = yield* Ref.make(0)
  const posts = yield* Ref.make<ReadonlyArray<string>>([])
  const promptId = yield* ComfySchema.randomPromptId
  const item = [1, promptId, {}, {}, []]
  const comfy = yield* handMade((request, path) =>
    Effect.gen(function* () {
      if (request.method === "POST") {
        yield* Ref.update(posts, (paths) => Array.append(paths, path))
        return answer(request, 200, { prompt_id: promptId, number: 1 })
      }
      const isCheck = path === "/api/queue"
      if (isCheck) {
        yield* Ref.update(checks, (count) => count + 1)
      }
      const how = yield* Ref.get(reach)
      if (how !== "answers") {
        return yield* how === "silent" ? Effect.never : Effect.succeed(answer(request, 502, {}))
      }
      const done = yield* Ref.get(isDone)
      return answer(
        request,
        200,
        isCheck
          ? { queue_running: [], queue_pending: done ? [] : [item] }
          : { [promptId]: { prompt: item, outputs: {}, status: { status_str: "success" } } }
      )
    })
  )
  const events = yield* Stream.toQueue(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }) }), {
    capacity: "unbounded"
  }).pipe(Effect.provideService(Clock.Clock, clock))
  assert.deepStrictEqual(
    yield* Queue.take(events),
    ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })
  )
  return {
    promptId,
    send: comfy.send,
    standStill,
    reach: (how: "answers" | "refuses" | "silent") => Ref.set(reach, how),
    finish: Ref.set(isDone, true),
    checks: Ref.get(checks),
    posts: Ref.get(posts),
    // Whether the run goes on, with nothing more to tell.
    isWaiting: Effect.sync(() => Queue.takeUnsafe(events) === undefined),
    rest: Queue.collect(events)
  }
})

const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })
const succeeded = (promptId: ComfySchema.PromptId) => [
  ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
]

describe("A run whose program stood still", () => {
  it.effect("asks ComfyUI again before it gives up", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      yield* run.standStill("10 minutes")
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* run.checks, 1)
      assert.isTrue(yield* run.isWaiting)
      // It ends as it would have, though it stands still once more.
      yield* run.finish
      yield* run.standStill("10 minutes")
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* run.rest, succeeded(run.promptId))
      assert.deepStrictEqual(yield* run.posts, ["/api/prompt"])
    }).pipe(Effect.scoped)
  )

  it.effect("waits for a network that takes a while to come back", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      // The network goes before the laptop sleeps, and comes after it wakes.
      yield* run.reach("refuses")
      yield* TestClock.adjust("20 seconds")
      yield* run.standStill("10 minutes")
      yield* TestClock.adjust("20 seconds")
      assert.isTrue(yield* run.isWaiting)
      yield* run.reach("answers")
      yield* run.finish
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* run.rest, succeeded(run.promptId))
      assert.deepStrictEqual(yield* run.posts, ["/api/prompt"])
    }).pipe(Effect.scoped)
  )

  it.effect("asks again when it was waiting for an answer", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      yield* run.reach("silent")
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* run.checks, 1)
      yield* run.standStill("10 minutes")
      yield* run.reach("answers")
      yield* run.finish
      // The check has its 25 seconds, and the next one comes 5 seconds later.
      yield* TestClock.adjust("30 seconds")
      assert.deepStrictEqual(yield* run.rest, succeeded(run.promptId))
      assert.deepStrictEqual(yield* run.posts, ["/api/prompt"])
    }).pipe(Effect.scoped)
  )

  it.effect("still fails within 30 seconds when ComfyUI refuses it, and leaves the prompt", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      yield* run.reach("refuses")
      yield* run.standStill("10 minutes")
      yield* TestClock.adjust("29 seconds")
      assert.isTrue(yield* run.isWaiting)
      yield* TestClock.adjust("1 second")
      const error = yield* Effect.flip(run.rest)
      assert.strictEqual(error.message, "ComfyUI answered with status 502")
      assert.strictEqual(yield* run.checks, 5)
      assert.deepStrictEqual(yield* run.posts, ["/api/prompt"])
    }).pipe(Effect.scoped)
  )

  it.effect("still fails when ComfyUI never answers, however often it stands still", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      yield* run.reach("silent")
      yield* run.standStill("10 minutes")
      yield* TestClock.adjust("5 seconds")
      yield* run.standStill("10 minutes")
      yield* TestClock.adjust("25 seconds")
      assert.isTrue(yield* run.isWaiting)
      // 30 seconds after the check that the second pause cut short.
      yield* TestClock.adjust("29 seconds")
      assert.isTrue(yield* run.isWaiting)
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Effect.flip(run.rest), unreachable)
      assert.strictEqual(yield* run.checks, 2)
      assert.deepStrictEqual(yield* run.posts, ["/api/prompt"])
    }).pipe(Effect.scoped)
  )
})

describe("A run that hears only of other prompts", () => {
  it.effect("fails when ComfyUI has been silent for 30 seconds from the last of them", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      yield* run.reach("silent")
      yield* TestClock.adjust("4 seconds")
      const promptId = yield* ComfySchema.randomPromptId
      yield* run.send([ComfyEvents.ServerEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 10 })])
      yield* TestClock.adjust("29 seconds")
      assert.isTrue(yield* run.isWaiting)
      yield* TestClock.adjust("1 second")
      assert.deepStrictEqual(yield* Effect.flip(run.rest), unreachable)
    }).pipe(Effect.scoped)
  )
})

describe("A run with a check that failed long ago", () => {
  it.effect("asks again before it gives up, as its events have put off the next check", () =>
    Effect.gen(function* () {
      const run = yield* runOver
      const { promptId } = run
      // The socket is back before ComfyUI answers requests again.
      yield* run.reach("refuses")
      yield* run.send([ComfyEvents.ServerEvent.cases.Connected.make({})])
      yield* TestClock.adjust("1 second")
      assert.strictEqual(yield* run.checks, 1)
      yield* run.reach("answers")
      yield* Effect.forEach(
        Array.range(1, 10),
        (value) =>
          Effect.andThen(
            run.send([ComfyEvents.ServerEvent.cases.Progress.make({ promptId, nodeId: "3", value, max: 10 })]),
            TestClock.adjust("4 seconds")
          ),
        { discard: true }
      )
      assert.strictEqual(yield* run.checks, 1)
      yield* run.finish
      yield* run.send([ComfyEvents.ServerEvent.cases.Executing.make({ promptId, nodeId: null })])
      assert.deepStrictEqual(
        Array.last(yield* run.rest),
        Option.some(ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} }))
      )
      assert.deepStrictEqual(yield* run.posts, ["/api/prompt"])
    }).pipe(Effect.scoped)
  )
})

// A ComfyUI that takes a second to list its queue, as it was when it was asked.
// What is in it runs when `runs` says so, and waits otherwise.
const slowToList = Effect.fnUntraced(function* ({
  has = [],
  runs = false
}: {
  readonly has?: ReadonlyArray<ComfySchema.PromptId>
  readonly runs?: boolean
}) {
  const listed = yield* Ref.make<ReadonlyArray<string>>(has)
  const reads = yield* Ref.make(0)
  const comfy = yield* handMade((request, path) =>
    Effect.gen(function* () {
      if (request.method === "POST" && path === "/api/prompt") {
        const { prompt_id } = yield* Schema.decodeEffect(PostedPrompt)(postedBody(request)).pipe(Effect.orDie)
        yield* Ref.update(listed, (ids) => [...ids, prompt_id])
        return answer(request, 200, { prompt_id, number: 1 })
      }
      if (path !== "/api/queue") {
        return answer(request, 200, {})
      }
      yield* Ref.update(reads, (count) => count + 1)
      const items = Array.map(yield* Ref.get(listed), (promptId) => [1, promptId, {}, {}, []])
      const queue = { queue_running: runs ? items : [], queue_pending: runs ? [] : items }
      return yield* Effect.delay(Effect.succeed(answer(request, 200, queue)), "1 second")
    })
  )
  return {
    send: comfy.send,
    reads: Ref.get(reads),
    watch: (promptId: ComfySchema.PromptId) =>
      Stream.toQueue(comfy.prompts.watch({ promptId }), { capacity: "unbounded" }),
    // It leaves its prompt when it stops, so it asks for nothing once the test is over.
    run: (promptId?: ComfySchema.PromptId) =>
      Stream.toQueue(comfy.prompts.run({ prompt: Effect.succeed({ workflow: {} }), promptId }), {
        capacity: "unbounded"
      }).pipe(Effect.provideService(Prompts.CallerGone, () => true))
  }
})

describe("The streams of a client", () => {
  const { Connected, Status } = ComfyEvents.ServerEvent.cases

  it.effect("share one look at the queue, after it changed as when they hear nothing", () =>
    Effect.gen(function* () {
      const has = yield* Effect.replicateEffect(ComfySchema.randomPromptId, 100)
      const comfy = yield* slowToList({ has })
      const watches = yield* Effect.forEach(has, (promptId) => comfy.watch(promptId))
      yield* Network.inTime(Effect.forEach(watches, (events) => Queue.take(events)))
      // The first look of the first, and one for all who came during it.
      assert.strictEqual(yield* comfy.reads, 2)
      yield* comfy.send([Status.make({ queueRemaining: 100 })])
      yield* TestClock.adjust("2 seconds")
      assert.strictEqual(yield* comfy.reads, 3)
      yield* TestClock.adjust("5 seconds")
      assert.strictEqual(yield* comfy.reads, 4)
    }).pipe(Effect.scoped)
  )

  it.effect("do not take a prompt for gone that was posted while ComfyUI was listing its queue", () =>
    Effect.gen(function* () {
      const comfy = yield* slowToList({})
      yield* Effect.flatMap(comfy.run(), (events) => Queue.take(events))
      yield* comfy.send([Connected.make({})])
      yield* TestClock.adjust("500 millis")
      const later = yield* comfy.run()
      yield* Queue.take(later)
      yield* comfy.send([Connected.make({})])
      yield* TestClock.adjust("3 seconds")
      assert.strictEqual(yield* comfy.reads, 2)
      assert.isUndefined(Queue.takeUnsafe(later))
    }).pipe(Effect.scoped)
  )
})

describe("A prompt that is found running", () => {
  const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000031")
  const { Queued, Started } = ComfySchema.RunEvent.cases

  it.effect("has begun, which its stream says once", () =>
    Effect.gen(function* () {
      const comfy = yield* slowToList({ runs: true })
      // Its events do not reach the run, so a check finds it.
      const run = yield* comfy.run(promptId)
      yield* TestClock.adjust("10 seconds")
      const watch = yield* comfy.watch(promptId)
      yield* TestClock.adjust("20 seconds")
      const queued = Queued.make({ promptId, queueNumber: 1 })
      const started = Started.make({ promptId, found: true })
      assert.deepStrictEqual(yield* Queue.takeAll(run), [queued, started])
      assert.deepStrictEqual(yield* Queue.takeAll(watch), [{ ...queued, found: true }, started])
    }).pipe(Effect.scoped)
  )

  it.effect("gives its start alone when ComfyUI tells that while it lists its queue", () =>
    Effect.gen(function* () {
      const comfy = yield* slowToList({ runs: true })
      const run = yield* comfy.run(promptId)
      // The check begins 5 seconds after the prompt was queued, and takes one.
      yield* TestClock.adjust("6500 millis")
      yield* comfy.send([ComfyEvents.ServerEvent.cases.ExecutionStart.make({ promptId })])
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(yield* Queue.takeAll(run), [
        Queued.make({ promptId, queueNumber: 1 }),
        Started.make({ promptId })
      ])
    }).pipe(Effect.scoped)
  )
})

describe("A post that is never answered", () => {
  it.effect("is waited for only until ComfyUI has its prompt, though a look for it fails", () =>
    Effect.gen(function* () {
      const posted = yield* Ref.make<ReadonlyArray<string>>([])
      const looks = yield* Ref.make(0)
      const comfy = yield* handMade((request, path) =>
        Effect.gen(function* () {
          if (request.method === "POST") {
            const { prompt_id } = yield* Schema.decodeEffect(PostedPrompt)(postedBody(request)).pipe(Effect.orDie)
            yield* Ref.update(posted, (ids) => [...ids, prompt_id])
            return yield* Effect.never
          }
          if (path !== "/api/queue") {
            return answer(request, 200, {})
          }
          const items = Array.map(yield* Ref.get(posted), (promptId) => [1, promptId, {}, {}, []])
          return (yield* Ref.updateAndGet(looks, (count) => count + 1)) === 1
            ? answer(request, 503, {})
            : answer(request, 200, { queue_running: [], queue_pending: items })
        })
      )
      const queueing = yield* Effect.forkScoped(comfy.prompts.queuePrompt({ workflow: {} }))
      yield* TestClock.adjust("10 seconds")
      assert.deepStrictEqual(yield* Ref.get(posted), [(yield* Fiber.join(queueing)).promptId])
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

  it.effect("goes on after the program stood still for longer than unreachableAfter", () =>
    Effect.gen(function* () {
      const { clock, standStill } = yield* makeClock
      const pending = yield* Ref.make<ReadonlyArray<string>>([])
      const comfy = yield* handMade((request) =>
        Effect.map(Ref.get(pending), (ids) =>
          answer(request, 200, {
            queue_running: [],
            queue_pending: Array.map(ids, (promptId, number) => [number, promptId, {}, {}, []])
          })
        )
      )
      const queues = yield* Stream.toQueue(comfy.prompts.queueStatus, { capacity: "unbounded" }).pipe(
        Effect.provideService(Clock.Clock, clock)
      )
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [] })
      const promptId = yield* ComfySchema.randomPromptId
      yield* Ref.set(pending, [promptId])
      yield* standStill("10 minutes")
      yield* TestClock.adjust("5 seconds")
      assert.deepStrictEqual(yield* Queue.take(queues), { running: [], pending: [{ promptId, queueNumber: 0 }] })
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
