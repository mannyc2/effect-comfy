import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Formatter, Layer, MutableRef, Option, Record, Schema, Stream, String } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyPool, PoolError, PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { down, only, passesAfter, refused, up } from "../network.ts"
import { gpu0, gpu1, gpu2, openPool } from "../pools.ts"
import { bytesOf, filesOf, loading, type Pool, queuedOn, reading, textOf, uploadTo } from "../uploads.ts"

const promptId = ComfySchema.PromptId.make("4f9a2c1e-6d1b-4c55-9a4e-7a8f2b1c0d22")

/** Saves a picture for `who`, after loading `images`. */
const picture = (who: string, ...images: ReadonlyArray<string>) => ({
  who: { class_type: "CLIPTextEncode", inputs: { text: who } },
  save: { class_type: "SaveImage", inputs: { images: ["who", 0], filename_prefix: "ComfyUI" } },
  ...Record.fromEntries(
    Array.map(images, (image, n) => [`load ${n}`, { class_type: "LoadImage", inputs: { image } }] as const)
  )
})

const decodePicture = Schema.decodeUnknownOption(
  Schema.Struct({ who: Schema.Struct({ inputs: Schema.Struct({ text: Schema.String }) }) })
)

/** The name each ComfyUI gives the first picture it saves. */
const firstPicture: ComfySchema.ImageRef = { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }

/** As a ComfyUI with an output folder of its own: it numbers its pictures from 1, and each says whose it is. */
const numbering = (): { readonly fake: FakeComfy.Options } => {
  const saved = MutableRef.make(0)
  return {
    fake: {
      onPrompt: ({ workflow }) =>
        Effect.sync(() => {
          const number = String.padStart(`${MutableRef.incrementAndGet(saved)}`, 5, "0")
          const file = { ...firstPicture, filename: `ComfyUI_${number}_.png` }
          const who = Option.map(decodePicture(workflow), (decoded) => `${decoded.who.inputs.text}'s picture`)
          return FakeComfy.Outcome.cases.Succeed.make({
            outputs: { save: { images: [file] } },
            files: [{ file, bytes: bytesOf(Option.getOrElse(who, () => "nobody's")) }]
          })
        })
    }
  }
}

const runOn = ({ pool }: Pick<Pool, "pool">, backend: string, workflow: ReturnType<typeof picture>) =>
  Stream.runDrain(PoolRouting.withBackend(pool("Run", { workflow }), backend))

/** Ann's first picture is on `gpu-0`, and Bob's, of the same name, on `gpu-1`. */
const openTwoOfAName = Effect.gen(function* () {
  const opened = yield* openPool([numbering(), numbering()])
  yield* runOn(opened, gpu0, picture("Ann"))
  yield* runOn(opened, gpu1, picture("Bob"))
  return opened
})

const backendsOf = (outputs: ComfySchema.Outputs) => Array.map(ComfySchema.imagesOf(outputs), ({ backend }) => backend)

type Asks<A> = (pool: Pool["pool"]) => Effect.Effect<A, ComfyError.ComfyRequestError | PoolError.PoolError>

layer(NodeSocket.layerWebSocketConstructor)("Outputs of one name on several backends", (test) => {
  test.effect("are each the picture of the run that made it", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([numbering(), numbering()])
      const people = Array.makeBy(12, (n) => `Person ${n}`)
      const outputs = yield* Effect.forEach(
        people,
        (who) => ComfySchema.outputsOf(pool("Run", { workflow: picture(who) })),
        { concurrency: 12 }
      )
      const pictures = yield* Effect.forEach(
        Array.flatMap(outputs, (each) => ComfySchema.imagesOf(each)),
        (image) => pool("GetImage", image)
      )
      assert.deepStrictEqual(
        Array.map(pictures, (bytes) => textOf(bytes)),
        Array.map(people, (who) => `${who}'s picture`)
      )
    })
  )

  test.effect.each<readonly [answer: string, backends: Asks<ReadonlyArray<string | undefined>>]>([
    [
      "GetHistory of the prompt",
      (pool) =>
        Effect.map(pool("GetHistory", { promptId }), (all) => Array.flatMap(all, ({ outputs }) => backendsOf(outputs)))
    ],
    [
      "GetHistory of all",
      (pool) => Effect.map(pool("GetHistory", {}), (all) => Array.flatMap(all, ({ outputs }) => backendsOf(outputs)))
    ],
    [
      "ListJobs",
      (pool) =>
        Effect.map(pool("ListJobs", {}), ({ jobs }) => Array.map(jobs, ({ previewOutput }) => previewOutput?.backend))
    ]
  ])("say in the answer of %s which backend made them", ([, backends]) =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([numbering(), numbering()])
      const run = PoolRouting.withBackend(pool("Run", { workflow: picture("Ann"), promptId }), gpu1)
      const events = yield* Stream.runCollect(run)
      const made = Array.filter(events, (event) => ComfySchema.RunEvent.guards.Executed(event))
      assert.deepStrictEqual(
        Array.flatMap(made, ({ nodeId, output }) => backendsOf({ [nodeId]: output })),
        ["gpu-1"]
      )
      assert.deepStrictEqual(yield* backends(pool), ["gpu-1"])
      const watched = yield* ComfySchema.outputsOf(pool("WatchPrompt", { promptId }))
      const job = yield* pool("GetJob", { promptId })
      assert.deepStrictEqual(
        [...backendsOf(watched), ...backendsOf(job.outputs ?? {}), job.previewOutput?.backend],
        ["gpu-1", "gpu-1", "gpu-1"]
      )
    })
  )

  test.effect.each<readonly [call: string, read: (ref: ComfySchema.ImageRef) => Asks<string>]>([
    ["GetImage", (ref) => (pool) => Effect.map(pool("GetImage", ref), (bytes) => textOf(bytes))],
    ["GetImageStream", (ref) => (pool) => Stream.mkString(Stream.decodeText(pool("GetImageStream", ref)))]
  ])("are read by %s with their backend, and not without: neither before nor after a restart", ([, read]) =>
    Effect.gen(function* () {
      const opened = yield* openTwoOfAName
      const again = yield* opened.start
      yield* Effect.forEach([opened.pool, again.pool], (pool) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(read(firstPicture)(pool))
          assert.instanceOf(error, PoolError.BackendRequired)
          assert.deepStrictEqual(error.file, firstPicture)
          assert.sameMembers([...error.availableBackends], [gpu0, gpu1])
          assert.include(error.message, "several ComfyUI servers have a file of that name")
          assert.strictEqual(yield* read({ ...firstPicture, backend: gpu1 })(pool), "Bob's picture")
          const gone = yield* Effect.flip(read({ ...firstPicture, backend: "gpu-9" })(pool))
          assert.instanceOf(gone, PoolError.UnknownBackend)
        })
      )
      const client = yield* Effect.provide(Layer.build(ComfyPool.toComfyClient), opened.context)
      const answer = yield* Effect.flip(Context.get(client, ComfyClient.ComfyClient)("GetImage", firstPicture))
      assert.strictEqual(answer.status, 400)
    })
  )

  test.effect("are read by their name alone while there is one", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([numbering(), numbering()])
      yield* runOn(opened, gpu1, picture("Bob"))
      assert.strictEqual(textOf(yield* opened.pool("GetImage", firstPicture)), "Bob's picture")
    })
  )

  test.effect("are found on the backend that made them before the pool was there, though it is slow", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([numbering(), numbering()])
      yield* opened.on(gpu1, ({ Run }) =>
        Effect.forEach(["Ann", "Bob"], (who) => Stream.runDrain(Run({ workflow: picture(who) })), { discard: true })
      )
      yield* opened.reach(gpu1, { ...up, http: only("/api/view", passesAfter(TestClock.adjust("20 seconds"))) })
      const second = yield* opened.pool("GetImage", { ...firstPicture, filename: "ComfyUI_00002_.png" })
      assert.strictEqual(textOf(second), "Bob's picture")
    })
  )

  test.effect("are not read from another backend while the one that made them can't answer", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([numbering(), numbering()])
      // Bob's was made before the pool was there.
      yield* opened.on(gpu1, (comfy) => Stream.runDrain(comfy.Run({ workflow: picture("Bob") })))
      yield* runOn(opened, gpu0, picture("Ann"))
      yield* opened.reach(gpu0, down)
      yield* Effect.forEach([firstPicture, { ...firstPicture, backend: gpu0 }], (ref) =>
        Effect.gen(function* () {
          const error = yield* Effect.flip(opened.pool("GetImage", ref))
          assert.instanceOf(error, ComfyError.ComfyRequestError)
          assert.instanceOf(error.reason, ComfyError.ComfyUnreachable)
        })
      )
    })
  )

  test.effect("are loaded by a run that says where it runs, and refused to one that does not", () =>
    Effect.gen(function* () {
      const opened = yield* openTwoOfAName
      const run = opened.pool("QueuePrompt", {
        workflow: picture("Cy", ComfySchema.filePath(firstPicture)),
        promptId
      })
      const error = yield* Effect.flip(run)
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(error.file, firstPicture)
      yield* PoolRouting.withBackend(run, gpu1)
      // Sent again, it is where it was.
      yield* run
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 2])
    })
  )

  test.effect("are asked for by a pool that starts again, so that a run goes where the one it loads is", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([numbering(), numbering()], { order: [gpu1, gpu0] })
      // Each fake has a first picture that nobody made.
      const load = { workflow: picture("Cy", "ComfyUI_00002_.png [output]") }
      yield* Effect.forEach(["Ann", "Ann"], (who) => runOn(opened, gpu0, picture(who)))
      yield* (yield* opened.start).pool("QueuePrompt", load)
      assert.deepStrictEqual(yield* queuedOn(opened), [3, 0])
      yield* Effect.forEach(["Bob", "Bob"], (who) => runOn(opened, gpu1, picture(who)))
      const error = yield* Effect.flip((yield* opened.start).pool("QueuePrompt", load))
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(yield* queuedOn(opened), [3, 2])
    })
  )

  test.effect("send a run that loads several to the backend that made them all", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([numbering(), numbering(), numbering()], { order: [gpu2, gpu0, gpu1] })
      yield* runOn(opened, gpu0, picture("Ann"))
      yield* Effect.forEach(["Ann", "Bob", "Cy"], (who) => runOn(opened, gpu1, picture(who)), { discard: true })
      const [second, third] = ["ComfyUI_00002_.png [output]", "ComfyUI_00003_.png [output]"] as const
      yield* opened.pool("QueuePrompt", { workflow: loading(second, third) })
      assert.deepStrictEqual(yield* queuedOn(opened), [1, 4, 0])
      assert.deepStrictEqual(yield* filesOf(opened), [[], [], []])
    })
  )
})

/** Loads each file on both backends, so it is copied to the one without it. */
const everywhere = (opened: Pool, ...files: ReadonlyArray<ComfySchema.ImageRef>) =>
  Effect.forEach(
    Array.cartesian(files, [gpu0, gpu1]),
    ([file, id]) =>
      PoolRouting.withBackend(opened.pool("QueuePrompt", { workflow: loading(ComfySchema.filePath(file)) }), id),
    { discard: true }
  )

/** What `photo.png` is called when another file has the name: after the SHA-256 of what is in it. */
const annsOwn = "photo-be8809f8be1fa7c6.png"
const bobsOwn = "photo-83eebdaab81dfe2f.png"

layer(NodeSocket.layerWebSocketConstructor)("Uploads of one name", (test) => {
  test.effect.each<readonly [how: string, first: string | undefined, second: string | undefined]>([
    ["wherever the pool puts them", undefined, undefined],
    ["on two backends", gpu0, gpu1],
    ["on one", gpu0, gpu0]
  ])("are kept apart %s", ([, first, second]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const send = (text: string, to: string | undefined) => {
        const upload = opened.pool("UploadImage", { image: bytesOf(text), filename: "photo.png" })
        return to === undefined ? upload : PoolRouting.withBackend(upload, to)
      }
      const anns = yield* send("Ann's", first)
      const bobs = yield* send("Bob's", second)
      assert.deepStrictEqual([anns.filename, bobs.filename], ["photo.png", bobsOwn])
      yield* everywhere(opened, anns, bobs)
      yield* Effect.forEach(yield* filesOf(opened), (files) =>
        Effect.sync(() => assert.sameMembers([...files], ["photo.png: Ann's", `${bobsOwn}: Bob's`]))
      )
    })
  )

  test.effect("are kept apart when they come at once", () =>
    Effect.gen(function* () {
      const { pool } = yield* openPool([{}, {}])
      const files = yield* Effect.forEach(
        Array.makeBy(8, (n) => `photo ${n}`),
        (text) => pool("UploadImage", { image: bytesOf(text), filename: "photo.png" }),
        { concurrency: 8 }
      )
      assert.lengthOf(Array.dedupe(Array.map(files, ({ filename }) => filename)), 8)
    })
  )

  // Files that came another way than through this pool, as those of before it started again.
  test.effect.each<
    readonly [
      what: string,
      there: ReadonlyArray<readonly [backend: typeof gpu0, filename: string, text: string]>,
      to: typeof gpu0,
      name: string
    ]
  >([
    ["another file", [[gpu0, "photo.png", "Ann's"]], gpu1, bobsOwn],
    ["the same file", [[gpu0, "photo.png", "Bob's"]], gpu1, "photo.png"],
    [
      "another on each backend",
      [
        [gpu0, "photo.png", "Ann's"],
        [gpu1, "photo.png", "Cy's"]
      ],
      gpu0,
      bobsOwn
    ]
  ])("get a name of their own when the pool has no record of %s", ([, there, to, name]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Effect.forEach(there, ([id, filename, text]) =>
        opened.on(id, ({ UploadImage }) => UploadImage({ image: bytesOf(text), filename }))
      )
      const before = yield* filesOf(opened)
      const bobs = yield* uploadTo(opened, to, "photo.png", "Bob's")
      assert.strictEqual(bobs.filename, name)
      yield* everywhere(opened, bobs)
      const after = yield* filesOf(opened)
      assert.includeMembers(after[0]!, [...before[0]!, `${name}: Bob's`])
      assert.includeMembers(after[1]!, [...before[1]!, `${name}: Bob's`])
    })
  )

  test.effect("take no number that is another file's when only ComfyUI saw that the name is taken", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* opened.on(gpu0, ({ UploadImage }) => UploadImage({ image: bytesOf("Ann's"), filename: "photo.png" }))
      yield* opened.on(gpu1, ({ UploadImage }) => UploadImage({ image: bytesOf("Cy's"), filename: "photo (1).png" }))
      yield* opened.reach(gpu0, { ...up, http: only("/api/view", refused) })
      assert.strictEqual((yield* uploadTo(opened, gpu0, "photo.png", "Bob's")).filename, bobsOwn)
    })
  )

  test.effect("ask no backend about the names with a number", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Effect.forEach(
        Array.cartesian([gpu0, gpu1], ["photo.png", "photo (1).png", "photo (2).png"]),
        ([id, filename]) =>
          opened.on(id, ({ UploadImage }) => UploadImage({ image: bytesOf(`${id}'s ${filename}`), filename }))
      )
      const asked = yield* reading(opened)
      yield* Effect.forEach([gpu0, gpu1], (id) => uploadTo(opened, id, "photo.png", "Bob's"))
      // Each backend says that it has the name, and then the two files are compared.
      assert.isAtMost(MutableRef.get(asked).length, 8)
      assert.deepStrictEqual(
        Array.map(yield* filesOf(opened), (files) => Array.last(files)),
        Array.replicate(Option.some(`${bobsOwn}: Bob's`), 2)
      )
    })
  )

  test.effect("are one file when they hold the same, wherever they are sent", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const upload = opened.pool("UploadImage", { image: bytesOf("a logo"), filename: "logo.png" })
      const files = yield* Effect.all([
        upload,
        upload,
        PoolRouting.withBackend(upload, gpu0),
        PoolRouting.withBackend(upload, gpu1)
      ])
      assert.deepStrictEqual(
        Array.map(files, ({ filename }) => filename),
        Array.replicate("logo.png", 4)
      )
      assert.deepStrictEqual(yield* filesOf(opened), [["logo.png: a logo"], ["logo.png: a logo"]])
    })
  )

  test.effect("are sent to the backend that has the file, whichever the router prefers", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* uploadTo(opened, gpu1, "logo.png", "a logo")
      yield* opened.pool("UploadImage", { image: bytesOf("a logo"), filename: "logo.png" })
      assert.deepStrictEqual(yield* filesOf(opened), [[], ["logo.png: a logo"]])
    })
  )

  test.effect("replace each other with `overwrite`, on every backend", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const old = yield* uploadTo(opened, gpu0, "cat.gif", "old")
      yield* everywhere(opened, old)
      yield* uploadTo(opened, gpu1, "cat.gif", "new", { overwrite: true })
      yield* everywhere(opened, old)
      assert.deepStrictEqual(yield* filesOf(opened), [["cat.gif: new"], ["cat.gif: new"]])
    })
  )

  test.effect.each<readonly [state: string, isDown: boolean, text: string, name: string]>([
    ["drains, which can still say it is the same file", false, "Ann's", "photo.png"],
    ["drains, which can still say it is another", false, "Bob's", bobsOwn],
    ["can't be reached, so it may be another", true, "Ann's", annsOwn]
  ])("are stored elsewhere while the backend with the first %s", ([, isDown, text, name]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* uploadTo(opened, gpu0, "photo.png", "Ann's")
      yield* isDown ? opened.reach(gpu0, down) : opened.backends.drain(gpu0)
      yield* opened.pool("UploadImage", { image: bytesOf(text), filename: "photo.png" })
      assert.deepStrictEqual(yield* filesOf(opened), [["photo.png: Ann's"], [`${name}: ${text}`]])
    })
  )

  test.effect.each<readonly [what: string, text: string, name: string]>([
    ["the same file", "Ann's", "photo.png"],
    ["another", "Bob's", bobsOwn]
  ])("are compared with a copy once the first backend has lost the file: %s", ([, text, name]) =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* everywhere(opened, yield* uploadTo(opened, gpu0, "photo.png", "Ann's"))
      yield* opened.fakes[0]!.clearUploads
      assert.strictEqual((yield* uploadTo(opened, gpu0, "photo.png", text)).filename, name)
      assert.deepStrictEqual(yield* filesOf(opened), [[`${name}: ${text}`], ["photo.png: Ann's"]])
    })
  )

  test.effect("are kept apart from those that go with a template's run", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const anns = yield* uploadTo(opened, gpu0, "photo.png", "Ann's")
      const run = opened.pool("RunTemplate", {
        source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.upscale }),
        uploads: { "Photo.image": { bytes: bytesOf("Bob's"), filename: "photo.png" } },
        withWorkflow: true
      })
      const events = yield* Stream.runCollect(PoolRouting.withBackend(run, gpu1))
      const queued = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Queued(event))
      assert.include(Formatter.format(queued), bobsOwn)
      yield* everywhere(opened, anns)
      assert.deepStrictEqual((yield* filesOf(opened))[1], [`${bobsOwn}: Bob's`, "photo.png: Ann's"])
    })
  )

  test.effect("are one name however the folder is given, and found by runs on every backend", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const anns = yield* uploadTo(opened, gpu0, "masks/photo.png", "Ann's")
      const bobs = yield* uploadTo(opened, gpu1, "photo.png", "Bob's", { subfolder: "masks" })
      assert.deepStrictEqual(
        [anns, bobs],
        [
          { filename: "photo.png", subfolder: "masks", type: "input" },
          { filename: bobsOwn, subfolder: "masks", type: "input" }
        ]
      )
      yield* everywhere(opened, anns, bobs)
      assert.strictEqual(textOf(yield* opened.pool("GetImage", anns)), "Ann's")
      yield* Effect.forEach(yield* filesOf(opened), (files) =>
        Effect.sync(() => assert.sameMembers([...files], ["masks/photo.png: Ann's", `masks/${bobsOwn}: Bob's`]))
      )
    })
  )
})
