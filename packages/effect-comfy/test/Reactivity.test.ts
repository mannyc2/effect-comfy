import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  Layer,
  MutableRef,
  Option,
  Queue,
  Record,
  Stream,
  String
} from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { AsyncResult, Atom, AtomRegistry, Reactivity } from "effect/reactivity"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyEvents, ComfyRpcs, ComfySchema } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import { EditorWorkflow } from "../src/workflow/index.ts"
import { fakeComfyNodeWith } from "./FakeComfyNode.ts"
import { listen } from "./listen.ts"

const { ReactivityKeys, allReactivityKeys } = ComfyRpcs
const { assets, assetTags, connection, history, models, objectInfo, queue, systemStats, vram, workflows } =
  ReactivityKeys

const FakeWithAssets = fakeComfyNodeWith({ assets: true, assetHashing: true })
const ReactiveEnv = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(Layer.mergeAll(FakeWithAssets, Reactivity.layer))
)

const workflow = {
  "3": { class_type: "KSampler", inputs: { seed: 1 } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

const everyKeyOnce = Record.fromEntries(Array.map(allReactivityKeys, (key) => [key, 1] as const))

// Closes the socket once it has been up for a second, so the connection opens
// another at once.
const dropSocket = Effect.gen(function* () {
  yield* TestClock.adjust("1 second")
  yield* (yield* FakeComfy.Fake).dropSockets
})

// Waits for the states the connection goes through from now on, the first the
// one it is in.
const followState = Effect.gen(function* () {
  const { state } = yield* ComfyConnection.ComfyConnection
  const seen = yield* Stream.toQueue(state, { capacity: "unbounded" })
  const { guards } = ComfyConnection.ConnectionState
  const until = (wanted: (state: ComfyConnection.ConnectionState) => boolean) =>
    Effect.repeat(Queue.take(seen), { until: (next) => wanted(next) })
  return {
    idle: until((next) => guards.Idle(next)),
    connected: until((next) => guards.Connected(next)),
    reconnecting: until((next) => guards.Reconnecting(next))
  }
})

layer(ReactiveEnv, { buildPerTest: true })("Reactivity and Events", (it) => {
  it.effect("invalidates the keys of what each write changes, and no others", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { woken } = yield* listen(yield* Reactivity.Reactivity, allReactivityKeys)

      yield* comfy("QueuePrompt", { workflow })
      assert.deepStrictEqual(yield* woken, { [queue]: 1 })
      yield* comfy("ClearQueue", undefined)
      assert.deepStrictEqual(yield* woken, { [queue]: 1 })
      yield* comfy("ClearHistory", undefined)
      assert.deepStrictEqual(yield* woken, { [history]: 1 })
      yield* comfy("FreeMemory", {})
      assert.deepStrictEqual(yield* woken, { [systemStats]: 1, [vram]: 1 })

      const original = yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "note.png" })
      assert.deepStrictEqual(yield* woken, { [objectInfo]: 1, [assets]: 1, [assetTags]: 1 })
      yield* comfy("UploadMask", { image: FakeComfy.imageBytes, filename: "mask.png", originalRef: original })
      assert.deepStrictEqual(yield* woken, { [objectInfo]: 1, [assets]: 1, [assetTags]: 1 })

      const path = ComfySchema.WorkflowPath.make("reactive.json")
      yield* comfy("SaveWorkflow", { path, workflow: yield* EditorWorkflow.decode(Samples.txt2imgEditor) })
      assert.deepStrictEqual(yield* woken, { [workflows]: 1 })
      yield* comfy("DeleteWorkflow", { path })
      assert.deepStrictEqual(yield* woken, { [workflows]: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates the lists of assets, and the asset, that a write changes", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const reactivity = yield* Reactivity.Reactivity
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      const upload = (filename: string, tags: ReadonlyArray<string>) =>
        comfy("UploadAsset", { content: new TextEncoder().encode(filename), filename, tags })

      const cat = yield* upload("cat.png", ["input"])
      assert.deepStrictEqual(yield* woken, { [assets]: 1, [assetTags]: 1, [objectInfo]: 1 })
      yield* upload("ink.safetensors", ["models", "model_type:loras"])
      assert.deepStrictEqual(yield* woken, { [assets]: 1, [assetTags]: 1, [objectInfo]: 1, [models]: 1 })
      const { hash, id: other } = yield* upload("dog.png", ["input"])
      yield* woken
      yield* comfy("CreateAssetFromHash", { hash: Option.getOrThrow(Option.fromUndefinedOr(hash)) })
      assert.deepStrictEqual(yield* woken, { [assets]: 1, [assetTags]: 1, [objectInfo]: 1 })

      const { id } = cat
      const [one, another] = [`${assets}:${id}`, `${assets}:${other}`]
      const { woken: wokenAlone } = yield* listen(reactivity, [one, another])
      const queried = MutableRef.make(0)
      const unregister = reactivity.registerUnsafe({ [assets]: [other] }, () => {
        MutableRef.increment(queried)
      })
      yield* Effect.addFinalizer(() => Effect.sync(unregister))
      const writes = [
        comfy("UpdateAsset", { id, name: "renamed.png" }),
        comfy("AddAssetTags", { id, tags: ["pet"] }),
        comfy("RemoveAssetTags", { id, tags: ["pet"] }),
        comfy("DeleteAsset", { id })
      ]
      for (const write of writes) {
        yield* write
        assert.deepStrictEqual(yield* woken, { [assets]: 1, [assetTags]: 1 })
        assert.deepStrictEqual(yield* wokenAlone, { [one]: 1 })
      }
      // A query of one asset by `{ [assets]: [id] }` hears of every asset.
      assert.strictEqual(MutableRef.get(queried), writes.length)

      // What ComfyUI refuses changes nothing.
      yield* Effect.flip(comfy("DeleteAsset", { id }))
      yield* Effect.flip(upload("nowhere.png", []))
      assert.deepStrictEqual(yield* woken, {})
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates the queue as a run is queued, and what it leaves as it ends", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      // The first stream opens the socket, which refreshes everything.
      yield* (yield* ComfyConnection.ComfyConnection).events
      const reactivity = yield* Reactivity.Reactivity
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      yield* comfy("Run", { workflow }).pipe(
        Stream.runForEach(
          Effect.fnUntraced(function* (event) {
            if (ComfySchema.RunEvent.guards.Queued(event)) {
              assert.deepStrictEqual(yield* woken, { [queue]: 1 })
            }
          })
        )
      )
      assert.deepStrictEqual(yield* woken, { [queue]: 1, [history]: 1, [assets]: 1, [assetTags]: 1 })
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates what a run left when it gives no Queued: a finished prompt, or one interrupted early", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const base = yield* ComfyConnection.ComfyConnection
      yield* base.events
      const reactivity = yield* Reactivity.Reactivity
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      const left = { [queue]: 1, [history]: 1, [assets]: 1, [assetTags]: 1 }

      const promptId = yield* ComfySchema.randomPromptId
      yield* Stream.runDrain(comfy("Run", { workflow, promptId }))
      yield* woken
      const again = yield* Stream.runCollect(comfy("Run", { workflow, promptId }))
      assert.strictEqual(again.length, 1)
      assert.isTrue(Array.every(again, (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
      assert.deepStrictEqual(yield* woken, left)

      // ComfyUI has the prompt, and the client never gets its answer.
      const accepted = yield* Deferred.make<void>()
      const cut = ComfyConnection.ComfyConnection.of({
        ...base,
        http: HttpClient.transform(base.http, (effect, request) =>
          request.method === "POST" && String.endsWith(request.url, "/prompt")
            ? Effect.andThen(Effect.andThen(effect, Deferred.succeed(accepted, undefined)), Effect.never)
            : effect
        )
      })
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, cut))
        )
      )
      const interrupted = yield* Context.get(context, ComfyClient.ComfyClient)("Run", {
        workflow: { "1": { class_type: "Busy", inputs: {} } }
      }).pipe(Stream.runDrain, Effect.forkScoped)
      yield* Deferred.await(accepted)
      yield* woken
      yield* Fiber.interrupt(interrupted)
      assert.deepStrictEqual(yield* Effect.repeat(woken, { until: (keys) => !Record.isEmptyRecord(keys) }), left)
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates uploads from RunTemplate, and what a run reads even when ComfyUI rejects it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* (yield* ComfyConnection.ComfyConnection).events
      const reactivity = yield* Reactivity.Reactivity
      const { woken } = yield* listen(reactivity, allReactivityKeys)

      yield* Effect.flip(
        comfy("Run", { workflow: { "1": { class_type: "BadNode", inputs: {} } } }).pipe(Stream.runDrain)
      )
      assert.deepStrictEqual(yield* woken, { [queue]: 1, [history]: 1, [assets]: 1, [assetTags]: 1 })
      // Nothing is uploaded for a template that does not fit.
      yield* Effect.flip(
        comfy("RunTemplate", {
          source: { _tag: "Inline", workflow: Samples.upscale },
          uploads: { missingInput: { bytes: FakeComfy.imageBytes, filename: "in.png" } }
        }).pipe(Stream.runDrain)
      )
      assert.isUndefined((yield* woken)[objectInfo])

      // A template run with uploads invalidates objectInfo alongside the run's keys.
      yield* comfy("RunTemplate", {
        source: { _tag: "Inline", workflow: Samples.upscale },
        uploads: { "Photo.image": { bytes: FakeComfy.imageBytes, filename: "in.png" } }
      }).pipe(Stream.runDrain)
      assert.deepStrictEqual(yield* woken, {
        [objectInfo]: 1,
        [queue]: 2,
        [history]: 1,
        [assets]: 2,
        [assetTags]: 2
      })
    }).pipe(Effect.scoped)
  )

  it.effect("cancels an interrupted run before Reactivity listeners wake", () =>
    Effect.gen(function* () {
      const base = yield* ComfyConnection.ComfyConnection
      const reactivity = yield* Reactivity.Reactivity
      yield* base.events
      const trace = MutableRef.make<ReadonlyArray<string>>([])
      const traced = ComfyConnection.ComfyConnection.of({
        ...base,
        http: HttpClient.transform(base.http, (effect, request) =>
          String.endsWith(request.url, "/interrupt")
            ? Effect.tap(effect, () =>
                Effect.sync(() => {
                  MutableRef.update(trace, (items) => [...items, "interrupt:done"])
                })
              )
            : effect
        )
      })
      const context = yield* Layer.build(
        Layer.fresh(ComfyClient.layerFromConnection).pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, traced))
        )
      )
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      const started = yield* Deferred.make<void>()
      const invalidated = yield* Deferred.make<void>()
      const unregister = reactivity.registerUnsafe([history], () => {
        MutableRef.update(trace, (items) => [...items, "invalidate:history"])
        Deferred.doneUnsafe(invalidated, Exit.void)
      })
      yield* Effect.addFinalizer(() => Effect.sync(unregister))

      const fiber = yield* comfy("Run", {
        workflow: { "1": { class_type: "Busy", inputs: {} } }
      }).pipe(
        Stream.tap((event) =>
          ComfySchema.RunEvent.guards.Started(event) ? Deferred.succeed(started, undefined) : Effect.void
        ),
        Stream.runDrain,
        Effect.forkScoped
      )
      yield* Deferred.await(started)
      yield* Fiber.interrupt(fiber)
      yield* Deferred.await(invalidated)
      assert.deepStrictEqual(MutableRef.get(trace), ["interrupt:done", "invalidate:history"])
    }).pipe(Effect.scoped)
  )

  it.effect("runs a query again when what it read changes", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const reactivity = yield* Reactivity.Reactivity
      const totals = yield* reactivity
        .stream(
          [assets],
          Effect.map(comfy("ListAssets", {}), (page) => page.total)
        )
        .pipe(Stream.toQueue({ capacity: "unbounded" }))
      assert.strictEqual(yield* Queue.take(totals), 0)
      yield* comfy("UploadAsset", { content: FakeComfy.imageBytes, filename: "cat.png", tags: ["input"] })
      assert.strictEqual(yield* Queue.take(totals), 1)
      // So does a new connection, whatever changed before it.
      yield* (yield* ComfyConnection.ComfyConnection).events
      assert.strictEqual(yield* Queue.take(totals), 1)
    }).pipe(Effect.scoped)
  )

  it.effect("invalidates every key in one pass each time the socket connects", () =>
    Effect.gen(function* () {
      const { events } = yield* ComfyConnection.ComfyConnection
      const reactivity = yield* Reactivity.Reactivity
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      // One listener on every key runs once a pass, however many it is of.
      const passes = MutableRef.make(0)
      const unregister = reactivity.registerUnsafe(allReactivityKeys, () => {
        MutableRef.increment(passes)
      })
      yield* Effect.addFinalizer(() => Effect.sync(unregister))
      const state = yield* followState

      yield* state.idle
      yield* events
      yield* state.connected
      // `Connecting`, then `Connected`.
      assert.deepStrictEqual(yield* woken, { ...everyKeyOnce, [connection]: 2 })
      assert.strictEqual(MutableRef.getAndSet(passes, 0), 2)

      yield* dropSocket
      yield* state.reconnecting
      yield* state.connected
      // `Reconnecting`, then `Connected`.
      assert.deepStrictEqual(yield* woken, { ...everyKeyOnce, [connection]: 2 })
      assert.strictEqual(MutableRef.get(passes), 2)
    }).pipe(Effect.scoped)
  )

  it.effect("still refreshes when the socket was opened in a batch that is over", () =>
    Effect.gen(function* () {
      const { events } = yield* ComfyConnection.ComfyConnection
      const reactivity = yield* Reactivity.Reactivity
      const state = yield* followState
      yield* reactivity.withBatch(events)
      yield* state.connected
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      yield* dropSocket
      yield* state.reconnecting
      yield* state.connected
      assert.deepStrictEqual(yield* woken, { ...everyKeyOnce, [connection]: 2 })
    }).pipe(Effect.scoped)
  )

  it.effect("keeps the socket when a listener throws", () =>
    Effect.gen(function* () {
      const { connects, events } = yield* ComfyConnection.ComfyConnection
      const reactivity = yield* Reactivity.Reactivity
      const state = yield* followState
      const unregister = reactivity.registerUnsafe([connection], () => Option.getOrThrow(Option.none()))
      yield* Effect.addFinalizer(() => Effect.sync(unregister))
      yield* events
      yield* state.connected
      yield* dropSocket
      yield* state.reconnecting
      yield* state.connected
      assert.strictEqual(yield* connects, 2)
    }).pipe(Effect.scoped)
  )

  it.effect("streams server events through Events, filtering previews unless asked", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const readyWithout = yield* Deferred.make<void>()
      const readyWith = yield* Deferred.make<void>()
      const seenWithout = yield* Queue.unbounded<ComfyEvents.ServerEvent>()
      const seenWith = yield* Queue.unbounded<ComfyEvents.ServerEvent>()
      const watch = (previews: boolean, ready: Deferred.Deferred<void>, seen: Queue.Queue<ComfyEvents.ServerEvent>) =>
        comfy("Events", previews ? { previews: true } : {}).pipe(
          Stream.tap((event) =>
            ComfyEvents.ServerEvent.guards.Status(event) ? Deferred.succeed(ready, undefined) : Effect.void
          ),
          Stream.runForEach((event) => Queue.offer(seen, event)),
          Effect.forkScoped
        )
      const withoutFiber = yield* watch(false, readyWithout, seenWithout)
      const withFiber = yield* watch(true, readyWith, seenWith)
      yield* Effect.all([Deferred.await(readyWithout), Deferred.await(readyWith)], { concurrency: 2 })
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow, previews: true }))
      assert.isDefined(outputs["9"])
      yield* Fiber.interrupt(withoutFiber)
      yield* Fiber.interrupt(withFiber)
      const eventsWithout = yield* Queue.takeAll(seenWithout)
      const eventsWith = yield* Queue.takeAll(seenWith)
      assert.isTrue(Array.some(eventsWithout, (event) => ComfyEvents.ServerEvent.guards.ExecutionStart(event)))
      assert.isFalse(Array.some(eventsWithout, (event) => ComfyEvents.ServerEvent.guards.Preview(event)))
      assert.isTrue(Array.some(eventsWith, (event) => ComfyEvents.ServerEvent.guards.Preview(event)))
    }).pipe(Effect.scoped)
  )

  it.effect("gives a custom node's own messages, a chat's and progress text through Events, in order", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const { cases, guards } = ComfyEvents.ServerEvent
      const events = yield* Stream.toQueue(comfy("Events", {}), { capacity: "unbounded" })
      // The connection's first events: `Connected`, `Status` and `FeatureFlags`.
      yield* Stream.fromQueue(events).pipe(
        Stream.takeUntil((event) => guards.FeatureFlags(event)),
        Stream.runDrain
      )
      const monitor = { cpu_utilization: 12.5, gpus: [{ vram_used: 1024 }] }
      yield* fake.send("crystools.monitor", monitor)
      yield* fake.send("chat.input_closed", { prompt_id: "p", request_id: "r", node_id: "3" })
      yield* fake.sendProgressText("9", "Status: Queued", "p")
      yield* fake.sendProgressText("9", "Status: Queued")
      yield* fake.send("status", { status: { exec_info: { queue_remaining: 7 } } })
      assert.deepStrictEqual(yield* Queue.take(events), cases.Other.make({ type: "crystools.monitor", data: monitor }))
      const promptId = ComfySchema.PromptId.make("p")
      assert.deepStrictEqual(
        yield* Queue.take(events),
        cases.ChatInputClosed.make({ promptId, requestId: "r", node: "3" })
      )
      const text = { node: "9", text: "Status: Queued" }
      assert.deepStrictEqual(yield* Queue.take(events), cases.ProgressText.make({ promptId, ...text }))
      assert.deepStrictEqual(yield* Queue.take(events), cases.ProgressText.make({ promptId: undefined, ...text }))
      assert.deepStrictEqual(yield* Queue.take(events), cases.Status.make({ queueRemaining: 7 }))
    }).pipe(Effect.scoped)
  )
})

// A client of the fake, with its own connection over `connect`'s `Reactivity`.
const clientOf = <R>(
  connect: (options: ComfyConnection.Options) => Layer.Layer<ComfyConnection.ComfyConnection, never, R>
) =>
  Layer.unwrap(
    Effect.map(ComfyConnection.ComfyConnection, ({ baseUrl }) =>
      ComfyClient.layerFromConnection.pipe(Layer.provideMerge(connect({ baseUrl })))
    )
  )

const Merged = Layer.mergeAll(
  clientOf((options) => ComfyConnection.layer(options)),
  Reactivity.layer
).pipe(Layer.provide(FakeWithAssets))

layer(Merged)("ComfyConnection.layer", (it) => {
  it.effect("invalidates in the Reactivity a program has from Reactivity.layer", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const reactivity = yield* Reactivity.Reactivity
      assert.strictEqual((yield* ComfyConnection.ComfyConnection).reactivity, reactivity)
      const { woken } = yield* listen(reactivity, allReactivityKeys)
      yield* comfy("ClearHistory", undefined)
      assert.deepStrictEqual(yield* woken, { [history]: 1 })
    }).pipe(Effect.scoped)
  )
})

layer(Layer.merge(FakeWithAssets, Reactivity.layer))("ComfyConnection.layerWithoutReactivity", (it) => {
  it.effect("invalidates in the caller's own Reactivity, and in no other", () =>
    Effect.gen(function* () {
      const own = yield* Reactivity.make
      const shared = yield* listen(yield* Reactivity.Reactivity, allReactivityKeys)
      const { woken } = yield* listen(own, allReactivityKeys)
      const context = yield* Layer.build(
        clientOf((options) => ComfyConnection.layerWithoutReactivity(options)).pipe(
          Layer.provide(Layer.succeed(Reactivity.Reactivity, own))
        )
      )
      yield* Context.get(context, ComfyClient.ComfyClient)("ClearHistory", undefined)
      assert.deepStrictEqual(yield* woken, { [history]: 1 })
      assert.deepStrictEqual(yield* shared.woken, {})
    }).pipe(Effect.scoped)
  )
})

layer(FakeWithAssets, { buildPerTest: true })("Atom.runtime reactivity sharing", (it) => {
  it.effect("refreshes an Atom.withReactivity query when ComfyClient.layer writes", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const runtime = Atom.runtime(
        ComfyClient.layer({ baseUrl }).pipe(
          Layer.provide(Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor))
        )
      )
      const listAtom = runtime
        .atom(
          Effect.flatMap(ComfyClient.ComfyClient, (comfy) => Effect.map(comfy("ListAssets", {}), (page) => page.total))
        )
        .pipe(Atom.withReactivity([assets]))
      const uploadAtom = runtime.fn<string>()((filename) =>
        Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
          comfy("UploadAsset", { content: new TextEncoder().encode(filename), filename, tags: ["input"] })
        )
      )
      const registry = AtomRegistry.make()
      yield* Effect.addFinalizer(() => Effect.sync(() => registry.dispose()))

      const seen = yield* Queue.unbounded<number>()
      const stopList = registry.subscribe(
        listAtom,
        (result) => {
          if (AsyncResult.isSuccess(result) && !result.waiting) {
            Queue.offerUnsafe(seen, result.value)
          }
        },
        { immediate: true }
      )
      const stopUpload = registry.subscribe(uploadAtom, () => {})
      yield* Effect.addFinalizer(() =>
        Effect.sync(() => {
          stopList()
          stopUpload()
        })
      )

      // Trigger initial read and verify 0 -> 1 refresh through the shared Reactivity.layer.
      assert.strictEqual(yield* Queue.take(seen), 0)
      registry.set(uploadAtom, "atom-cat.png")
      assert.strictEqual(yield* Queue.take(seen), 1)
    }).pipe(Effect.scoped)
  )
})
