import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Fiber, Latch, MutableRef, Queue, Record, Stream } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { TestClock } from "effect/testing"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import { PoolError, PoolRouting, type PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { answers, down, type Network, passes, passesAfter, refused, type Route, silent, up } from "../network.ts"
import { gpu0, gpu1, gpu2, gpu3, openPool } from "../pools.ts"
import { bytesOf, filesOf, loading, type Pool, queuedOn, reading, uploadTo } from "../uploads.ts"

const promptId = ComfySchema.PromptId.make("4f9a2c1e-6d1b-4c55-9a4e-7a8f2b1c0d21")

const photoRef: ComfySchema.ImageRef = { filename: "photo.png", subfolder: "", type: "input" }

const { Succeed } = FakeComfy.Outcome.cases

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
const wiped = network("GET", "/api/view", () => answers({}, 404))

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
      const [first, second, third] = yield* filesOf(opened)
      assert.deepStrictEqual([first, second], [["a.png: one"], ["b.png: two", "a.png: one"]])
      // These two are copied at once.
      assert.sameMembers([...third!], ["a.png: one", "b.png: two"])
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
      tried: ReadonlyArray<readonly [from: string, to: string, failedStep: string]>
    ]
  >([
    ["the first can't be given the file", [gpu0, unwritable], [0, 0, 1], [["gpu-0", "gpu-2", "upload"]]],
    [
      "the file can't be read",
      [gpu1, unreadable],
      [0, 1, 0],
      [
        ["gpu-0", "gpu-2", "download"],
        ["gpu-2", "gpu-1", "download"]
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
        Array.map(tried, ([from, to, step]) => ["QueuePrompt", from, to, `UploadNotCopied(${step})`] as const)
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
      const opened = yield* openPool([{}, {}], { circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1) } })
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
})

/** Gives a ComfyUI a file that the pool has no record of, as of one uploaded before it started again. */
const put = ({ on }: Pick<Pool, "on">, id: PoolSchema.BackendId, text: string, filename = photoRef.filename) =>
  on(id, ({ UploadImage }) => UploadImage({ image: bytesOf(text), filename }))

layer(NodeSocket.layerWebSocketConstructor)("A run that loads a file the pool has no record of", (test) => {
  test.effect("has it copied from the backend that says it has it, which is asked once", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* put(opened, gpu1, "a photo")
      const asked = yield* reading(opened)
      yield* opened.pool("QueuePrompt", loadsPhoto)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a photo"], ["photo.png: a photo"]])
      // Each is asked for it, it is read from the one that has it, and the other is asked before it is sent it.
      assert.sameMembers([...MutableRef.getAndSet(asked, [])], [gpu0, gpu1, gpu1, gpu0])
      yield* opened.pool("QueuePrompt", loadsPhoto)
      assert.deepStrictEqual(MutableRef.get(asked), [])
    })
  )

  test.effect.each<readonly [what: string, second: string, queued: ReadonlyArray<number>]>([
    ["runs with one that several have", "a photo", [1, 0]],
    ["is refused one that is another on each, unless it says where it runs", "another photo", [0, 0]]
  ])("%s", ([, second, queued]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* put(opened, gpu0, "a photo")
      yield* put(opened, gpu1, second)
      // Shown first, as a page does: that one was read settles nothing.
      yield* opened.pool("GetImage", photoRef)
      const run = opened.pool("QueuePrompt", loadsPhoto)
      const refusal = yield* Effect.as(run, "").pipe(
        Effect.catchTag("BackendRequired", ({ message }) => Effect.succeed(message))
      )
      assert.deepStrictEqual(yield* queuedOn(opened), queued)
      if (refusal !== "") {
        assert.include(
          refusal,
          "QueuePrompt names photo.png, and several ComfyUI servers have a file of that name, which may differ"
        )
        yield* PoolRouting.withBackend(run, gpu1)
      }
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a photo"], [`photo.png: ${second}`]])
    })
  )

  test.effect("runs a template with values for other inputs only with the picture that its workflow means", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* put(opened, gpu1, "a photo")
      const photo = { class_type: "LoadImage", inputs: { image: "photo.png" } }
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: { ...Samples.upscale, "1": photo } })
      const run = Stream.runDrain(opened.pool("RunTemplate", { source, params: { "2.scale_by": 3 } }))
      yield* run
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a photo"], ["photo.png: a photo"]])
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])

      const other = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* put(other, gpu0, "a photo")
      yield* put(other, gpu1, "another photo")
      const unclear = Stream.runDrain(other.pool("RunTemplate", { source, params: { "2.scale_by": 3 } }))
      assert.instanceOf(yield* Effect.flip(unclear), PoolError.BackendRequired)
      assert.deepStrictEqual(yield* queuedOn(other), [0, 0])
    })
  )

  test.effect("runs a template whose own picture is another on each once the caller gives one in its place", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* put(opened, gpu0, "a photo")
      yield* put(opened, gpu1, "another photo")
      const photo = { class_type: "LoadImage", inputs: { image: "photo.png" }, _meta: { title: "Photo" } }
      const source = ComfySchema.TemplateSource.cases.Inline.make({ workflow: { ...Samples.upscale, "1": photo } })
      const uploads = { "Photo.image": { bytes: bytesOf("a bird"), filename: "bird.png" } }
      const error = yield* Effect.flip(Stream.runDrain(opened.pool("RunTemplate", { source })))
      assert.instanceOf(error, PoolError.BackendRequired)
      yield* Stream.runDrain(opened.pool("RunTemplate", { source, uploads }))
      yield* Stream.runDrain(opened.pool("RunTemplate", { source, params: { "Photo.image": "bird.png" } }))
      assert.deepStrictEqual(yield* queuedOn(opened), [2, 0])
      // Nor is the photo copied that the run doesn't load.
      yield* uploadTo(opened, gpu0, "photo.png", "a photo", { overwrite: true })
      const there = Stream.runDrain(opened.pool("RunTemplate", { source, uploads }))
      yield* PoolRouting.withBackend(there, gpu1)
      assert.include((yield* filesOf(opened))[1] ?? [], "photo.png: another photo")
    })
  )

  test.effect("is refused when one that has it can't be read to compare", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* Effect.forEach([gpu0, gpu1], (id) => put(opened, id, "a photo"))
      const reads = MutableRef.make(0)
      const second = network("GET", "/api/view", () => (MutableRef.incrementAndGet(reads) === 2 ? refused : passes))
      yield* opened.reach(gpu0, second)
      const error = yield* Effect.flip(opened.pool("QueuePrompt", loadsPhoto))
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 0])
    })
  )

  test.effect("neither loads nor replaces another file of a backend that couldn't say whether it has one", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* put(opened, gpu0, "its own photo")
      yield* put(opened, gpu1, "a photo")
      yield* opened.reach(gpu0, unreadable)
      yield* opened.pool("QueuePrompt", loadsPhoto)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 1])
      assert.deepStrictEqual(yield* opened.failovers, [["QueuePrompt", "gpu-0", "gpu-1", "UploadNotCopied(upload)"]])
      assert.include(Array.flatten(yield* filesOf(opened)), "photo.png: its own photo")
    })
  )

  test.effect("replaces no file of a backend that was out of use while the others were asked", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}], {
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" },
        order: [gpu0, gpu1, gpu2]
      })
      yield* put(opened, gpu0, "a photo")
      yield* put(opened, gpu2, "its own photo")
      yield* opened.reach(gpu2, down)
      yield* Effect.exit(PoolRouting.withBackend(opened.pool("GetSystemStats"), gpu2))
      yield* opened.pool("QueuePrompt", loadsPhoto)
      yield* opened.reach(gpu2, up)
      yield* TestClock.adjust("60 seconds")
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu2)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0, 1])
      assert.deepStrictEqual((yield* filesOf(opened))[2], ["photo.png: its own photo"])
    })
  )

  test.effect.each([false, true])(
    "replaces the file of a backend that was out of use when it was uploaded only if it was to, overwrite: %s",
    (overwrite) =>
      Effect.gen(function* () {
        const opened = yield* openPool([{}, {}], {
          circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" },
          order: [gpu1, gpu0]
        })
        yield* put(opened, gpu1, "its own photo")
        yield* opened.reach(gpu1, down)
        yield* Effect.exit(PoolRouting.withBackend(opened.pool("GetSystemStats"), gpu1))
        const { filename } = yield* uploadTo(opened, gpu0, "photo.png", "a photo", { overwrite })
        assert.strictEqual(filename, "photo.png")
        yield* opened.reach(gpu1, up)
        yield* TestClock.adjust("60 seconds")
        yield* opened.pool("QueuePrompt", loadsPhoto)
        assert.deepStrictEqual(yield* queuedOn(opened), overwrite ? [0, 1] : [1, 0])
        // ComfyUI saves a file that is not to replace another under a new name.
        assert.include((yield* filesOf(opened))[1] ?? [], `photo.png: ${overwrite ? "a photo" : "its own photo"}`)
      })
  )

  test.effect("replaces no file with one that it found, though an upload that left with its backend was to", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}, {}], { order: [gpu3, gpu1, gpu2, gpu0] })
      const [, , third] = opened.specs
      assert.isDefined(third)
      yield* put(opened, gpu2, "its own photo")
      yield* opened.dynamic.deregister(gpu2)
      yield* uploadTo(opened, gpu0, "photo.png", "a photo", { overwrite: true })
      yield* opened.dynamic.deregister(gpu0)
      yield* put(opened, gpu1, "another photo")
      yield* opened.pool("QueuePrompt", loadsPhoto)
      yield* opened.dynamic.register(gpu2, third)
      yield* Effect.exit(PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu2))
      assert.include((yield* filesOf(opened))[2] ?? [], "photo.png: its own photo")
    })
  )

  // As a node that shows the picture it loaded does.
  const showsPhoto = {
    fake: { onPrompt: () => Effect.succeed(Succeed.make({ outputs: { "1": { images: [photoRef] } } })) }
  }
  test.effect("still replaces an older copy after a run told of the file as one of its own", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([showsPhoto, {}], { order: [gpu0, gpu1] })
      const onOther = PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu1)
      yield* uploadTo(opened, gpu0, "photo.png", "an old photo", { overwrite: true })
      yield* onOther
      yield* uploadTo(opened, gpu0, "photo.png", "a new photo", { overwrite: true })
      yield* Stream.runDrain(opened.pool("Run", loadsPhoto))
      yield* onOther
      assert.deepStrictEqual((yield* filesOf(opened))[1], ["photo.png: a new photo"])
    })
  )

  test.effect("replaces no file with one that a run told of, though an upload that left with its backend was to", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, showsPhoto, {}], { order: [gpu1, gpu0, gpu2] })
      const [, , third] = opened.specs
      assert.isDefined(third)
      yield* put(opened, gpu2, "its own photo")
      yield* opened.dynamic.deregister(gpu2)
      yield* uploadTo(opened, gpu0, "photo.png", "a photo", { overwrite: true })
      yield* opened.dynamic.deregister(gpu0)
      yield* put(opened, gpu1, "another photo")
      yield* Stream.runDrain(opened.pool("Run", loadsPhoto))
      yield* opened.dynamic.register(gpu2, third)
      yield* Effect.exit(PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu2))
      assert.include((yield* filesOf(opened))[2] ?? [], "photo.png: its own photo")
    })
  )

  test.effect("replaces no file with one uploaded to a pool of one that lost the last to replace any", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      const [, second] = opened.specs
      const [first] = opened.fakes
      assert.isDefined(second)
      assert.isDefined(first)
      yield* put(opened, gpu1, "its own photo")
      yield* opened.dynamic.deregister(gpu1)
      yield* uploadTo(opened, gpu0, "photo.png", "an old photo", { overwrite: true })
      yield* first.clearUploads
      yield* uploadTo(opened, gpu0, "photo.png", "a photo")
      yield* opened.dynamic.register(gpu1, second)
      yield* Effect.exit(PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu1))
      assert.include((yield* filesOf(opened))[1] ?? [], "photo.png: its own photo")
    })
  )

  test.effect("replaces no file with one uploaded since the last to replace any was lost", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}], {
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" },
        order: [gpu1, gpu0, gpu2]
      })
      yield* uploadTo(opened, gpu2, "photo.png", "an old photo", { overwrite: true })
      yield* opened.reach(gpu2, wiped)
      yield* put(opened, gpu1, "its own photo")
      yield* opened.reach(gpu1, down)
      yield* Effect.exit(PoolRouting.withBackend(opened.pool("GetSystemStats"), gpu1))
      assert.strictEqual((yield* uploadTo(opened, gpu0, "photo.png", "a photo")).filename, "photo.png")
      yield* opened.reach(gpu1, up)
      yield* TestClock.adjust("60 seconds")
      yield* opened.pool("QueuePrompt", loadsPhoto)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0, 0])
      assert.include((yield* filesOf(opened))[1] ?? [], "photo.png: its own photo")
    })
  )

  test.effect("is sent to a backend with another of its name neither once nor again, and leaves nothing there", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], {
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1), openDuration: "60 seconds" },
        order: [gpu1, gpu0]
      })
      yield* put(opened, gpu1, "its own photo")
      yield* opened.reach(gpu1, down)
      yield* Effect.exit(PoolRouting.withBackend(opened.pool("GetSystemStats"), gpu1))
      yield* uploadTo(opened, gpu0, "photo.png", "a photo")
      yield* opened.reach(gpu1, up)
      yield* TestClock.adjust("60 seconds")
      const run = opened.pool("QueuePrompt", loadsPhoto)
      yield* Effect.andThen(run, run)
      assert.deepStrictEqual(yield* queuedOn(opened), [2, 0])
      assert.deepStrictEqual(yield* sentTo(opened), [1, 1])
      assert.deepStrictEqual((yield* filesOf(opened))[1], ["photo.png: its own photo"])
      // Once that one is gone, the next run has the file copied there.
      yield* opened.fakes[1]!.clearUploads
      yield* run
      assert.deepStrictEqual(yield* queuedOn(opened), [2, 1])
      assert.deepStrictEqual((yield* filesOf(opened))[1], ["photo.png: a photo"])
    })
  )

  test.effect("has it compared once, however many runs load it at once", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Effect.forEach([gpu0, gpu1], (id) => put(opened, id, "a photo"))
      const asked = yield* reading(opened)
      const run = opened.pool("QueuePrompt", loadsPhoto)
      yield* Effect.all([run, run, run], { concurrency: 3 })
      // Each run asks both, and one of them reads both.
      assert.lengthOf(MutableRef.get(asked), 8)
    })
  )

  test.effect("waits five seconds for a frozen backend that may have it, and again when ComfyUI lacks it", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], {
        circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1) },
        order: [gpu0, gpu1]
      })
      const asked = yield* Queue.unbounded<void>()
      yield* opened.reach(gpu1, {
        ...up,
        http: passesAfter(Effect.andThen(Queue.offer(asked, undefined), Effect.never))
      })
      const run = yield* Effect.forkChild(Effect.flip(opened.pool("QueuePrompt", loadsPhoto)))
      yield* Queue.take(asked)
      yield* TestClock.adjust("5 seconds")
      yield* Queue.take(asked)
      yield* TestClock.adjust("5 seconds")
      assert.instanceOf(yield* Fiber.join(run), ComfyError.PromptValidationError)
      // It may only be busy, so its circuit stays closed.
      const circuits = Array.map(yield* opened.backends.snapshots, ({ circuit }) => circuit)
      assert.deepStrictEqual(circuits, ["Closed", "Closed"])
    })
  )

  test.effect("asks nobody when its caller says where it runs, until the ComfyUI there lacks it", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* put(opened, gpu0, "a photo")
      const asked = yield* reading(opened)
      const runOn = (id: PoolSchema.BackendId) => PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), id)
      yield* runOn(gpu0)
      assert.deepStrictEqual(MutableRef.get(asked), [])
      yield* runOn(gpu1)
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 1])
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: a photo"], ["photo.png: a photo"]])
    })
  )

  test.effect("is refused by a ComfyUI that lacks it when the others have several of that name", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}])
      yield* put(opened, gpu0, "a photo")
      yield* put(opened, gpu1, "another photo")
      const error = yield* Effect.flip(PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu2))
      assert.instanceOf(error, ComfyError.PromptValidationError)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 0, 0])
    })
  )

  test.effect("asks nobody of its prompts and its models", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const asked = yield* reading(opened)
      const inputs = { text: "a cat, 4.5 stars", ckpt_name: "a.safetensors", sampler_name: "euler" }
      yield* opened.pool("QueuePrompt", { workflow: { "1": { class_type: "Any", inputs } } })
      assert.deepStrictEqual(MutableRef.get(asked), [])
    })
  )
})

const sourceOf = (path: string) =>
  ComfySchema.TemplateSource.cases.Saved.make({ path: ComfySchema.WorkflowPath.make(path) })

layer(NodeSocket.layerWebSocketConstructor)("A saved template that any backend may run", (test) => {
  // Each loads `cat.png`. The fakes keep the first from the start, in the API format.
  const paths = ["api/upscale.json", "editor.json"]
  const open = Effect.gen(function* () {
    const empty = { fake: { files: [] } }
    const opened = yield* openPool([empty, empty], { order: [gpu0, gpu1], userdataBackend: "shared" })
    const saving = { path: ComfySchema.WorkflowPath.make("editor.json"), workflow: Samples.subgraphEditor }
    yield* Effect.forEach([gpu0, gpu1], (id) => opened.on(id, ({ SaveWorkflow }) => SaveWorkflow(saving)))
    return opened
  })

  test.effect.each(paths)("runs with the picture that was uploaded elsewhere: %s", (path) =>
    Effect.gen(function* () {
      const opened = yield* open
      yield* put(opened, gpu0, "its own photo", "cat.png")
      yield* uploadTo(opened, gpu1, "cat.png", "a photo", { overwrite: true })
      yield* Stream.runDrain(opened.pool("RunTemplate", { source: sourceOf(path) }))
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
      assert.deepStrictEqual(yield* filesOf(opened), [["cat.png: a photo"], ["cat.png: a photo"]])
    })
  )

  test.effect.each(paths)("is refused when its picture is another on each, unless given one: %s", (path) =>
    Effect.gen(function* () {
      const opened = yield* open
      yield* put(opened, gpu0, "a photo", "cat.png")
      yield* put(opened, gpu1, "another photo", "cat.png")
      const source = sourceOf(path)
      const error = yield* Effect.flip(Stream.runDrain(opened.pool("RunTemplate", { source })))
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 0])
      yield* PoolRouting.withBackend(Stream.runDrain(opened.pool("RunTemplate", { source })), gpu1)
      const uploads = { "Photo.image": { bytes: bytesOf("a bird"), filename: "bird.png" } }
      yield* Stream.runDrain(opened.pool("RunTemplate", { source, uploads }))
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 1])
    })
  )

  test.effect("is read from one that answers, and is said to be missing when it is", () =>
    Effect.gen(function* () {
      const opened = yield* open
      yield* uploadTo(opened, gpu1, "cat.png", "a photo", { overwrite: true })
      const path = `/api/userdata/${encodeURIComponent("workflows/api/upscale.json")}`
      const reads = MutableRef.make(0)
      const frozen = network("GET", path, () => {
        MutableRef.increment(reads)
        return silent
      })
      yield* opened.reach(gpu1, frozen)
      yield* Stream.runDrain(opened.pool("RunTemplate", { source: sourceOf("api/upscale.json") }))
      assert.strictEqual(MutableRef.get(reads), 1)
      assert.deepStrictEqual((yield* filesOf(opened))[0], ["cat.png: a photo"])
      yield* Effect.forEach([gpu1, gpu0], (frozenOne) =>
        Effect.gen(function* () {
          const name = `none-${frozenOne}.json`
          const none = `/api/userdata/${encodeURIComponent(`workflows/${name}`)}`
          yield* opened.reach(
            frozenOne,
            network("GET", none, () => silent)
          )
          const error = yield* Effect.flip(Stream.runDrain(opened.pool("RunTemplate", { source: sourceOf(name) })))
          assert.instanceOf(error, ComfyError.WorkflowNotFound)
        })
      )
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 0])
    })
  )
})

layer(NodeSocket.layerWebSocketConstructor)("A machine made anew at its address", (test) => {
  const load = { workflow: loading("pets/photo.png") }
  const template = {
    source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.upscale }),
    params: { "Photo.image": "pets/photo.png" }
  }
  const sends = {
    QueuePrompt: (pool: Pool["pool"]) => Effect.asVoid(pool("QueuePrompt", load)),
    Run: (pool: Pool["pool"]) => Stream.runDrain(pool("Run", load)),
    RunTemplate: (pool: Pool["pool"]) => Stream.runDrain(pool("RunTemplate", template))
  }

  test.effect.each(Record.keys(sends))("is given the uploads that its ComfyUI says it lacks, by %s", (call) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu1, "photo.png", "a photo", { subfolder: "pets" })
      const run = PoolRouting.withBackend(sends[call](opened.pool), gpu0)
      yield* run
      yield* opened.fakes[0]!.clearUploads
      yield* run
      assert.deepStrictEqual(yield* queuedOn(opened), [2, 0])
      assert.deepStrictEqual((yield* filesOf(opened))[0], ["pets/photo.png: a photo"])
    })
  )

  test.effect("is given a file once, however many runs it refused for it", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      const run = PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0)
      yield* run
      yield* opened.fakes[0]!.clearUploads
      const [before] = yield* sentTo(opened)
      yield* Effect.all([run, run, run, run], { concurrency: 4 })
      assert.deepStrictEqual(yield* sentTo(opened), [before! + 1, 1])
      assert.deepStrictEqual(yield* queuedOn(opened), [5, 0])
    })
  )

  test.effect("is given the upload on record, and not an older one that a third still has", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}])
      const runOn = (id: PoolSchema.BackendId) => PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), id)
      yield* uploadTo(opened, gpu1, "photo.png", "a photo")
      yield* runOn(gpu2)
      yield* uploadTo(opened, gpu1, "photo.png", "a new photo", { overwrite: true })
      yield* runOn(gpu0)
      yield* opened.fakes[0]!.clearUploads
      yield* runOn(gpu0)
      const [first, , third] = yield* filesOf(opened)
      assert.deepStrictEqual([first, third], [["photo.png: a new photo"], ["photo.png: a photo"]])
    })
  )

  test.effect("is asked for them no more than once more when no other has them, or only a file of that name", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu0, "photo.png", "a photo")
      yield* put(opened, gpu1, "another photo")
      yield* opened.fakes[0]!.clearUploads
      const error = yield* Effect.flip(PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), gpu0))
      assert.instanceOf(error, ComfyError.PromptValidationError)
      assert.isTrue(ComfyError.isMissingInputFile(error))
      assert.deepStrictEqual(yield* queuedOn(opened), [0, 0])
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

  test.effect("still replaces another's of its name once the pool has asked who has it", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}, {}])
      const runOn = (id: PoolSchema.BackendId) => PoolRouting.withBackend(opened.pool("QueuePrompt", loadsPhoto), id)
      yield* put(opened, gpu2, "its own photo")
      yield* uploadTo(opened, gpu0, "photo.png", "a photo", { overwrite: true })
      yield* runOn(gpu1)
      // It says that it lacks the file, which the pool then asks after.
      yield* opened.fakes[1]!.clearUploads
      yield* runOn(gpu1)
      yield* runOn(gpu2)
      assert.deepStrictEqual((yield* filesOf(opened))[2], ["photo.png: a photo"])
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
      assert.strictEqual(filename, "photo-c33f56295a68c574.png")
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
