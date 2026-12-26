import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Fiber, Latch, Layer, MutableRef, Stream } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyPool, PoolError, PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { down, type Network, passes, passesAfter, refused, type Route, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openPool } from "../pools.ts"
import { filesOf, loading, type Pool, queuedOn, uploadTo } from "../uploads.ts"

const promptId = ComfySchema.PromptId.make("4f9a2c1e-6d1b-4c55-9a4e-7a8f2b1c0d21")

const photoRef: ComfySchema.ImageRef = { filename: "photo.png", subfolder: "", type: "input" }

const loadsPhoto = { workflow: loading("photo.png") }

/** How often each ComfyUI was sent a file. */
const sentTo = ({ fakes }: Pick<Pool, "fakes">) =>
  Effect.forEach(fakes, (fake) => Effect.map(fake.uploadBodies, (bodies) => bodies.length))

const network = (method: string, path: string, route: () => Route): Network => ({
  ...up,
  http: (request) => (request.method === method && request.path === path ? route() : passes)
})
const unwritable = network("POST", "/api/upload/image", () => refused)
const unreadable = network("GET", "/api/view", () => refused)

layer(NodeSocket.layerWebSocketConstructor)("A run on another ComfyUI than its uploads", (test) => {
  test.effect.each<readonly [call: string, send: (pool: Pool["pool"], image: string) => Effect.Effect<boolean>]>([
    ["QueuePrompt", (pool, image) => Effect.isSuccess(pool("QueuePrompt", { workflow: loading(image) }))],
    ["Run", (pool, image) => Effect.isSuccess(Stream.runDrain(pool("Run", { workflow: loading(image) })))],
    [
      "RunTemplate",
      (pool, image) =>
        Effect.isSuccess(
          Stream.runDrain(
            pool("RunTemplate", {
              source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.upscale }),
              params: { "Photo.image": image }
            })
          )
        )
    ]
  ])("has those it loads copied there, and no others, by %s", ([, send]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* uploadTo(opened, gpu1, "photo.png", "a photo", { subfolder: "pets/" })
      yield* uploadTo(opened, gpu1, "unused.png", "not loaded")
      assert.isTrue(yield* send(opened.pool, "pets/photo.png"))
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
      assert.deepStrictEqual((yield* filesOf(opened))[0], ["pets/photo.png: a photo"])
    })
  )

  test.effect("has them copied from wherever they are to the backend its caller asks for", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, { tags: ["big"] }], { order: [gpu0, gpu1, gpu2] })
      yield* uploadTo(opened, gpu0, "a.png", "one")
      yield* uploadTo(opened, gpu1, "b.png", "two")
      const run = opened.pool("QueuePrompt", { workflow: loading("a.png", "b.png") })
      yield* PoolRouting.withTags(run, ["big"])
      yield* PoolRouting.withBackend(run, gpu1)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1, 1])
      assert.deepStrictEqual(yield* filesOf(opened), [
        ["a.png: one"],
        ["b.png: two", "a.png: one"],
        ["a.png: one", "b.png: two"]
      ])
    })
  )

  test.effect("has a file copied once, however many load it, at once or again", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      const queue = opened.pool("QueuePrompt", loadsPhoto)
      yield* Effect.all([queue, queue, queue, queue], { concurrency: 4 })
      const run = Stream.runDrain(opened.pool("Run", { ...loadsPhoto, promptId }))
      yield* Effect.andThen(run, run)
      assert.deepStrictEqual(yield* queuedOn(opened), [5, 0])
      assert.deepStrictEqual(yield* sentTo(opened), [1, 1])
    })
  )

  test.effect.each<
    readonly [why: string, storage: PoolSchema.StorageMode, image: string, missing: ReadonlyArray<string>]
  >([
    ["the backends share a disk", "shared", "photo.png", ["photo.png"]],
    ["the pool never saw the file", "local", "cat.png", []],
    ["the backend with the file has left", "local", "gone.png", ["gone.png"]]
  ])("has nothing copied when %s, and ComfyUI says what is missing", ([, storage, image, missing]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}], { order: [gpu0, gpu1], storage })
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      yield* uploadTo(opened, gpu2, "gone.png", "a photo")
      yield* opened.dynamic.deregister(gpu2)
      const found = yield* opened.pool("QueuePrompt", { workflow: loading(image) }).pipe(
        Effect.as<ReadonlyArray<string>>([]),
        Effect.catchTag("PromptValidationError", (error) =>
          Effect.succeed(Array.map(ComfyError.missingInputFiles(error), ({ file }) => file))
        )
      )
      assert.deepStrictEqual(found, missing)
      assert.deepStrictEqual(yield* sentTo(opened), [0, 1, 1])
    })
  )

  test.effect.each<
    readonly [
      why: string,
      reach: readonly [PoolSchema.BackendId, Network],
      queued: ReadonlyArray<number>,
      tried: ReadonlyArray<readonly [from: string, to: string]>
    ]
  >([
    ["the first can't be given the file", [gpu0, unwritable], [0, 0, 1], [["gpu-0", "gpu-2"]]],
    [
      "the file can't be read",
      [gpu1, unreadable],
      [0, 1, 0],
      [
        ["gpu-0", "gpu-2"],
        ["gpu-2", "gpu-1"]
      ]
    ]
  ])("goes on to the next backend when %s", ([, reach, queued, tried]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}], { order: [gpu0, gpu2, gpu1] })
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      yield* opened.reach(...reach)
      yield* opened.pool("QueuePrompt", loadsPhoto)
      assert.deepStrictEqual(yield* queuedOn(opened), queued)
      assert.deepStrictEqual(
        yield* opened.failovers,
        Array.map(tried, ([from, to]) => ["QueuePrompt", from, to] as const)
      )
    })
  )

  test.effect.each<
    readonly [
      step: "download" | "upload",
      failing: PoolSchema.BackendId,
      failsAs: Network,
      circuits: ReadonlyArray<PoolSchema.BackendSnapshot["circuit"]>,
      message: string
    ]
  >([
    ["upload", gpu0, unwritable, ["Open", "Closed"], `writing it to "gpu-0" failed`],
    ["download", gpu1, unreadable, ["Closed", "Open"], `reading it from "gpu-1" failed`]
  ])("fails at the %s when it may go nowhere else, and is not queued", ([step, failing, failsAs, circuits, message]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { breaker: { tripPolicy: CircuitBreaker.consecutive(1) } })
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      yield* opened.reach(failing, failsAs)
      const run = PoolRouting.withBackend(opened.pool("QueuePrompt", { ...loadsPhoto, promptId }), gpu0)
      const error = yield* Effect.flip(run)
      assert.instanceOf(error, PoolError.UploadNotCopied)
      assert.deepStrictEqual([error.file, error.from, error.to, error.step], [photoRef, gpu1, gpu0, step])
      assert.include(error.message, `Could not copy input/photo.png from backend "gpu-1" to "gpu-0": ${message}`)
      const snapshots = yield* opened.backends.snapshots
      assert.deepStrictEqual(
        Array.map(snapshots, ({ circuit }) => circuit),
        circuits
      )
      // The id is free for the next try.
      yield* opened.reach(failing, up)
      yield* opened.backends.resetCircuit(failing)
      yield* run
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
    })
  )

  test.effect("fails with status 502 through a ComfyClient", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      yield* opened.reach(gpu1, unreadable)
      const client = yield* Effect.provide(Layer.build(ComfyPool.toComfyClient), opened.context)
      const run = Context.get(client, ComfyClient.ComfyClient)("QueuePrompt", loadsPhoto)
      const error = yield* Effect.flip(PoolRouting.withBackend(run, gpu0))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.strictEqual(error.status, 502)
    })
  )
})

layer(NodeSocket.layerWebSocketConstructor)("A file with copies", (test) => {
  test.effect("replaced where a copy is on its way, stays as it was replaced", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      const isCopying = yield* Latch.make(false)
      const mayLand = yield* Latch.make(false)
      const sent = MutableRef.make(0)
      const holdsTheFirst = network("POST", "/api/upload/image", () =>
        MutableRef.incrementAndGet(sent) === 1 ? passesAfter(Effect.andThen(isCopying.open, mayLand.await)) : passes
      )
      yield* opened.reach(gpu0, holdsTheFirst)
      const run = yield* Effect.forkChild(PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0))
      yield* isCopying.await
      const replacing = yield* Effect.forkChild(uploadTo(opened, gpu0, "photo.png", "a new photo", { overwrite: true }))
      yield* Effect.forEach(Array.range(1, 50), () => Effect.yieldNow, { discard: true })
      assert.strictEqual(MutableRef.get(sent), 1)
      yield* mayLand.open
      yield* Effect.all([Fiber.join(run), Fiber.join(replacing)])
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu1)
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a new photo"], ["photo.png: a new photo"]])
    })
  )

  test.effect("replaced where a copy was read from, is copied anew for the next run", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      const isCopying = yield* Latch.make(false)
      const mayLand = yield* Latch.make(false)
      const holds = passesAfter(Effect.andThen(isCopying.open, mayLand.await))
      yield* opened.reach(
        gpu0,
        network("POST", "/api/upload/image", () => holds)
      )
      const queue = PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0)
      const run = yield* Effect.forkChild(queue)
      yield* isCopying.await
      yield* uploadTo(opened, gpu1, "photo.png", "a new photo", { overwrite: true })
      yield* mayLand.open
      yield* Fiber.join(run)
      yield* queue
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a new photo"], ["photo.png: a new photo"]])
    })
  )

  test.effect("is not said to be gone while a backend that has it can't be reached", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0)
      yield* opened.fakes[1]!.clearUploads
      yield* opened.reach(gpu0, down)
      const error = yield* Effect.flip(opened.pool("GetImage", photoRef))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.instanceOf(error.reason, ComfyError.ComfyUnreachable)
    })
  )
})

const joins = (opened: Pool, machine: Pool["specs"][number]) =>
  Effect.isSuccess(Effect.andThen(opened.dynamic.deregister(gpu0), opened.dynamic.register(gpu0, machine)))

layer(NodeSocket.layerWebSocketConstructor)("A machine that takes over an id", (test) => {
  // gpu-0 and gpu-1 have the photo. Then gpu-0 is another machine, `fakes[2]`.
  const takenOver = Effect.fnUntraced(function* (
    by: (opened: Pool, machine: Pool["specs"][number]) => Effect.Effect<boolean>
  ) {
    const opened = yield* openPool([{}, {}, {}], { order: [gpu0, gpu1] })
    yield* uploadTo(opened, gpu1, "photo.png", "a photo")
    yield* PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0)
    yield* opened.dynamic.deregister(gpu2)
    assert.isTrue(yield* by(opened, opened.specs[2]!))
    return opened
  })

  test.effect.each<readonly [how: string, by: typeof joins]>([
    ["joins once the first has left", joins],
    ["is registered in its place", (opened, machine) => Effect.isSuccess(opened.dynamic.register(gpu0, machine))],
    ["is given its address", (opened, machine) => Effect.isSuccess(opened.dynamic.update(gpu0, machine))]
  ])("has the uploads of a run copied to it when it %s", ([, by]) =>
    Effect.gen(function* () {
      const opened = yield* takenOver(by)
      yield* opened.pool("QueuePrompt", loadsPhoto)
      yield* opened.pool("QueuePrompt", loadsPhoto)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0, 2])
      assert.deepStrictEqual((yield* filesOf(opened))[2], ["photo.png: a photo"])
      assert.deepStrictEqual(yield* sentTo(opened), [1, 1, 1])
    })
  )

  test.effect("does not take the name of another's upload", () =>
    Effect.gen(function* () {
      const opened = yield* takenOver((pool, machine) => joins(pool, machine))
      const { filename } = yield* uploadTo(opened, gpu0, "photo.png", "another photo")
      assert.strictEqual(filename, "photo (1).png")
    })
  )

  test.effect("is asked for a file no other has: it may be the same one, back with its disk", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu0, "photo.png", "a photo")
      yield* joins(opened, opened.specs[0]!)
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0)
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu1)
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a photo"], ["photo.png: a photo"]])
      assert.deepStrictEqual(yield* sentTo(opened), [1, 1])
    })
  )
})
