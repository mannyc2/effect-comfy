/** Runs under an id the caller picked: which prompt a call with the id of an earlier one follows, or queues. */
import { assert, layer } from "@effect/vitest"
import { Array, type Cause, Duration, Effect, Fiber, Latch, MutableRef, Queue, type Scope, Stream } from "effect"
import { Socket } from "effect/socket"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { upscale } from "../../src/testing/Samples.ts"
import * as Network from "../network.ts"
import {
  cancelled,
  Env,
  envWith,
  inBackground,
  names,
  posted,
  postedIds,
  stoppedOnceStarted,
  workflow
} from "../runs.ts"

type Client = ComfyClient.ComfyClient["Service"]

// The ways to queue a workflow under an id of the caller's.
const queueings: ReadonlyArray<
  readonly [procedure: string, queue: (comfy: Client, promptId: ComfySchema.PromptId) => Effect.Effect<unknown>]
> = [
  [
    "Run",
    (comfy, promptId) => Effect.orDie(Stream.runDrain(comfy("Run", { workflow: workflow("KSampler"), promptId })))
  ],
  [
    "QueuePrompt",
    (comfy, promptId) => Effect.orDie(comfy("QueuePrompt", { workflow: workflow("KSampler"), promptId }))
  ],
  [
    "RunTemplate",
    (comfy, promptId) =>
      Effect.orDie(
        Stream.runDrain(
          comfy("RunTemplate", {
            source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: upscale }),
            uploads: { "Photo.image": { filename: "new.png", bytes: new Uint8Array([1, 2, 3]) } },
            promptId
          })
        )
      )
  ]
]

layer(Env, { buildPerTest: true })("Two calls at once with one prompt id", (it) => {
  it.effect.each(Array.cartesian(queueings, queueings))("queue it once, and both succeed: %s", ([[, one], [, other]]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const promptId = yield* ComfySchema.randomPromptId
      yield* Effect.all([one(comfy, promptId), other(comfy, promptId)], { concurrency: "unbounded" })
      assert.deepStrictEqual(yield* postedIds, [promptId])
      assert.isAtMost((yield* fake.uploadBodies).length, 1)
    })
  )

  it.effect(
    "the second queues a prompt of its own when the first stops while it posts, once that one is cancelled",
    () =>
      Effect.gen(function* () {
        const fake = yield* FakeComfy.Fake
        const network = yield* Network.cuttable
        const promptId = yield* ComfySchema.randomPromptId
        const run = network.comfy("Run", { workflow: workflow("Waits"), promptId })
        // ComfyUI has the first post, and its answer never comes.
        const arrived = yield* Latch.make()
        const posts = MutableRef.make(0)
        yield* network.reach({
          http: ({ path }) =>
            path === "/api/prompt" && MutableRef.getAndIncrement(posts) === 0
              ? Network.answersAfter(Effect.andThen(arrived.open, Effect.never))
              : Network.passes,
          sockets: true
        })
        const first = yield* Effect.forkScoped(Stream.runDrain(run))
        yield* arrived.await
        const second = yield* inBackground(run)
        yield* Fiber.interrupt(first)
        assert.deepStrictEqual(names([yield* Queue.take(second)]), ["Queued 1"])
        yield* fake.release
        assert.strictEqual(names(yield* Queue.collect(second)).at(-1), "Succeeded")
        assert.deepStrictEqual(yield* cancelled, { interrupted: [], deleted: [{ delete: [promptId] }] })
        assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
      }).pipe(Effect.scoped)
  )

  it.effect("the second can be stopped while it waits for the first", () =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const arrived = yield* Latch.make()
      yield* network.reach({
        http: Network.only("/api/prompt", Network.answersAfter(Effect.andThen(arrived.open, Effect.never))),
        sockets: true
      })
      const queue = network.comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      yield* Effect.forkScoped(queue)
      yield* arrived.await
      const second = yield* Effect.forkScoped(queue, { startImmediately: true })
      yield* Fiber.interrupt(second)
      assert.deepStrictEqual(yield* postedIds, [promptId])
    }).pipe(Effect.scoped)
  )
})

layer(Env, { buildPerTest: true })("A run with the id of an earlier prompt", (it) => {
  it.effect("follows it while it is queued, and gives its end once it is over", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const promptId = yield* ComfySchema.randomPromptId
      const queued = yield* comfy("QueuePrompt", { workflow: workflow("Waits"), promptId })
      const run = comfy("Run", { workflow: workflow("Waits"), promptId, outputs: ["9"] })
      const following = yield* inBackground(run)
      assert.deepStrictEqual(
        yield* Queue.take(following),
        ComfySchema.RunEvent.cases.Queued.make({ ...queued, outputs: ["9"], found: true })
      )
      yield* fake.release
      assert.strictEqual(names(yield* Queue.collect(following)).at(-1), "Succeeded")
      assert.deepStrictEqual(names(yield* Stream.runCollect(run)), ["Succeeded"])
      assert.deepStrictEqual(yield* postedIds, [promptId])
    }).pipe(Effect.scoped)
  )

  it.effect("found it there, but not when its own post had brought it there, whatever became of the answer", () =>
    Effect.gen(function* () {
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = network.comfy("Run", { workflow: workflow("Waits"), promptId })
      yield* network.reach({ http: Network.first("/api/prompt", Network.lost), sockets: true })
      const [first, second] = [yield* inBackground(run), yield* inBackground(run)]
      const entry = { promptId, queueNumber: 0 }
      assert.deepStrictEqual(yield* Queue.take(first), ComfySchema.RunEvent.cases.Queued.make(entry))
      assert.deepStrictEqual(
        yield* Queue.take(second),
        ComfySchema.RunEvent.cases.Queued.make({ ...entry, found: true })
      )
      assert.deepStrictEqual(yield* postedIds, [promptId])
    }).pipe(Effect.scoped)
  )

  it.effect("fails as it did when it failed, since running it again takes a new id", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const run = Effect.flip(Stream.runDrain(comfy("Run", { workflow: workflow("Fails"), promptId })))
      const failed = yield* run
      assert.instanceOf(failed, ComfyError.RunFailed)
      assert.deepStrictEqual(yield* run, failed)
      assert.deepStrictEqual(yield* postedIds, [promptId])
    })
  )

  it.effect.each<readonly [number: string, options: { readonly queueNumber?: number }, queued: string]>([
    ["the number ComfyUI gives it", {}, "Queued 1"],
    // The history keeps the interrupted prompt until the new one ends, and nothing in it tells the two apart.
    ["the caller's own number, the same as before", { queueNumber: 5 }, "Queued 5"]
  ])("queues it again when it was interrupted, with %s, and follows that one to its end", ([, options, queued]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = network.comfy("Run", { workflow: workflow("Busy"), promptId, ...options })
      const watch = network.comfy("WatchPrompt", { promptId })
      yield* stoppedOnceStarted(run)
      assert.instanceOf(yield* Effect.flip(Stream.runDrain(watch)), ComfyError.RunInterrupted)

      const again = yield* inBackground(run)
      assert.deepStrictEqual(names(yield* Queue.takeN(again, 2)), [queued, "Started"])
      const watching = yield* inBackground(watch)
      assert.deepStrictEqual(names([yield* Queue.take(watching)]), [queued])
      // After 5 seconds without news of it both look for the prompt, in one read of the queue.
      const looked = yield* Latch.make()
      yield* network.reach({
        http: Network.only("/api/queue", Network.passesAfter(looked.open)),
        sockets: true
      })
      yield* TestClock.adjust("5 seconds")
      yield* looked.await
      yield* fake.release
      assert.strictEqual(names(yield* Queue.collect(again)).at(-1), "Succeeded")
      assert.strictEqual(names(yield* Queue.collect(watching)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
      assert.deepStrictEqual(yield* posted("/interrupt"), [{ prompt_id: promptId }])
      assert.lengthOf(yield* comfy("GetHistory", { promptId }), 1)
    }).pipe(Effect.scoped)
  )

  // The history has the interrupted prompt still, under the same number.
  it.effect("does not find it interrupted when it was, was queued again, and was taken off the queue", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const run = comfy("Run", { workflow: workflow("Busy"), promptId, queueNumber: 5 })
      yield* stoppedOnceStarted(run)
      yield* comfy("QueuePrompt", { workflow: workflow("Busy") })
      const again = yield* inBackground(run)
      assert.deepStrictEqual(names([yield* Queue.take(again)]), ["Queued 5"])
      yield* comfy("CancelQueued", { promptIds: [promptId] })
      const ended = yield* Effect.forkScoped(Effect.flip(Queue.collect(again)))
      yield* TestClock.adjust("5 seconds")
      assert.instanceOf(yield* Fiber.join(ended), ComfyError.PromptNotFound)
    }).pipe(Effect.scoped)
  )

  // Two interrupted runs of a prompt under one number look the same in the history.
  it.effect("finds it interrupted a second time, though it does not hear of it", () =>
    Effect.gen(function* () {
      const direct = yield* ComfyClient.ComfyClient
      const sockets = yield* Network.breakableSockets
      const network = yield* Effect.provideService(Network.cuttable, Socket.WebSocketConstructor, sockets.constructor)
      const promptId = yield* ComfySchema.randomPromptId
      const run = network.comfy("Run", { workflow: workflow("Busy"), promptId, queueNumber: 5 })
      yield* stoppedOnceStarted(run)
      const again = yield* inBackground(run)
      assert.deepStrictEqual(names(yield* Queue.takeN(again, 2)), ["Queued 5", "Started"])
      yield* network.reach({ http: Network.passes, sockets: false })
      yield* sockets.cut
      yield* direct("Interrupt", { promptId })
      const ended = yield* Effect.forkScoped(Effect.flip(Queue.collect(again)))
      yield* TestClock.adjust("20 seconds")
      assert.instanceOf(yield* Fiber.join(ended), ComfyError.RunInterrupted)
    }).pipe(Effect.scoped)
  )

  it.effect("follows it as before when an Interrupt of it never reached ComfyUI", () =>
    Effect.gen(function* () {
      const fake = yield* FakeComfy.Fake
      const network = yield* Network.cuttable
      const promptId = yield* ComfySchema.randomPromptId
      const run = network.comfy("Run", { workflow: workflow("Busy"), promptId })
      yield* Queue.takeN(yield* inBackground(run), 2)
      yield* network.reach({ http: Network.only("/api/interrupt", Network.refused), sockets: true })
      yield* Effect.flip(network.comfy("Interrupt", { promptId }))
      const again = yield* inBackground(run)
      assert.deepStrictEqual(names([yield* Queue.take(again)]), ["Queued 0"])
      yield* fake.release
      assert.strictEqual(names(yield* Queue.collect(again)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* postedIds, [promptId])
    }).pipe(Effect.scoped)
  )

  it.effect("queues it again at once when it was stopped before it ran", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const promptId = yield* ComfySchema.randomPromptId
      const run = comfy("Run", { workflow: workflow("Waits"), promptId })
      assert.deepStrictEqual(names(yield* Stream.runCollect(Stream.take(run, 1))), ["Queued 0"])
      const again = yield* inBackground(run)
      assert.deepStrictEqual(names([yield* Queue.take(again)]), ["Queued 1"])
      yield* fake.release
      assert.strictEqual(names(yield* Queue.collect(again)).at(-1), "Succeeded")
      assert.deepStrictEqual(yield* cancelled, { interrupted: [], deleted: [{ delete: [promptId] }] })
    }).pipe(Effect.scoped)
  )
})

// ComfyUI ends an interrupted prompt once its node next looks: here, two
// seconds after the node started, as in the middle of loading a model.
const slowly = (nodeId: string) =>
  envWith({
    onPrompt: () => Effect.succeed(FakeComfy.Outcome.cases.Succeed.make({ takes: { [nodeId]: Duration.seconds(2) } }))
  })

type Stop = (
  network: Effect.Success<typeof Network.cuttable>,
  run: Stream.Stream<ComfySchema.RunEvent>,
  promptId: ComfySchema.PromptId
) => Effect.Effect<unknown, ComfyError.ComfyRequestError | Cause.Done, Scope.Scope>

const interruptsOnceStarted =
  (
    which: (promptId: ComfySchema.PromptId) => { readonly promptId: ComfySchema.PromptId } | { readonly any: true }
  ): Stop =>
  ({ comfy }, run, promptId) =>
    Effect.gen(function* () {
      yield* Queue.takeN(yield* inBackground(run), 2)
      yield* comfy("Interrupt", which(promptId))
    })

const interruptsIt = interruptsOnceStarted((promptId) => ({ promptId }))

const interruptsAnotherToo =
  (queue: Network.Route): Stop =>
  (network, run, promptId) =>
    Effect.gen(function* () {
      yield* interruptsIt(network, run, promptId)
      yield* network.reach({ http: Network.only("/api/queue", queue), sockets: true })
      yield* network.comfy("Interrupt", { promptId: yield* ComfySchema.randomPromptId })
    })

const stops: ReadonlyArray<readonly [how: string, stop: Stop]> = [
  ["stops the stream", (_, run) => stoppedOnceStarted(run)],
  ["calls Interrupt", interruptsIt],
  ["calls Interrupt for whatever runs", interruptsOnceStarted(() => ({ any: true }))],
  ["calls Interrupt, and then for another prompt", interruptsAnotherToo(Network.passes)],
  ["calls Interrupt, and then for another prompt while the queue cannot be read", interruptsAnotherToo(Network.refused)]
]

layer(slowly("3"), { buildPerTest: true })(
  "A run made again while ComfyUI still ends the prompt it interrupted",
  (it) => {
    it.effect.each(stops)("waits for that, and queues it again: the caller %s", ([, stop]) =>
      Effect.gen(function* () {
        const network = yield* Network.cuttable
        const promptId = yield* ComfySchema.randomPromptId
        const run = network.comfy("Run", { workflow: workflow("KSampler"), promptId })
        yield* stop(network, Stream.orDie(run), promptId)
        const looked = yield* Latch.make()
        yield* network.reach({ http: Network.only("/api/queue", Network.answersAfter(looked.open)), sockets: true })
        const again = yield* inBackground(run)
        yield* looked.await
        assert.deepStrictEqual(yield* postedIds, [promptId])
        yield* TestClock.adjust("2 seconds")
        assert.deepStrictEqual(names(yield* Queue.takeN(again, 2)), ["Queued 1", "Started"])
        yield* TestClock.adjust("2 seconds")
        assert.strictEqual(names(yield* Queue.collect(again)).at(-1), "Succeeded")
        assert.deepStrictEqual(yield* postedIds, [promptId, promptId])
      }).pipe(Effect.scoped)
    )
  }
)
