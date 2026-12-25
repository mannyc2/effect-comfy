import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Formatter, Layer, Option, Predicate, Record, Ref, Stream, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, PoolError, PoolRouting, PoolSchema, PromptDirectory } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const gpu0 = PoolSchema.BackendId.make("gpu-0")
const gpu1 = PoolSchema.BackendId.make("gpu-1")

const bytesOf = (text: string) => new TextEncoder().encode(text)
const textOf = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

const input = (filename: string): ComfySchema.ImageRef => ({ filename, subfolder: "", type: "input" })

// The name every backend gives the first picture it saves.
const firstPicture: ComfySchema.ImageRef = { filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }

// Saves a picture for `who`. What `load` names is loaded first.
const picture = (who: string, load?: string) => ({
  "1": { class_type: "CLIPTextEncode", inputs: { text: who } },
  "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "ComfyUI" } },
  ...(load === undefined ? {} : { "3": { class_type: "LoadImage", inputs: { image: load } } })
})

const users = ["ann", "bob", ...Array.makeBy(12, (n) => `user ${n}`)]

const asker = (workflow: Readonly<Record<string, unknown>>): string =>
  Option.getOrElse(
    Array.findFirst(users, (name) => String.includes(Formatter.format(workflow), `"${name}"`)),
    () => "nobody"
  )

// What tells whose run saved a picture; for `nobody`, one ComfyUI can put a mask on.
const pictureFor = (who: string) => (who === "nobody" ? FakeComfy.imageBytes : bytesOf(`for ${who}`))

// A ComfyUI with an output folder of its own: it numbers the pictures it saves from 1.
const numbering = Effect.gen(function* () {
  const saved = yield* Ref.make(0)
  const context = yield* Layer.build(
    FakeComfy.layerWith({
      onPrompt: (prompt) =>
        Effect.map(
          Ref.updateAndGet(saved, (n) => n + 1),
          (n) => {
            const file: ComfySchema.ImageRef = {
              filename: `ComfyUI_${String.padStart(`${n}`, 5, "0")}_.png`,
              subfolder: "",
              type: "output"
            }
            return FakeComfy.Outcome.cases.Succeed.make({
              outputs: { "2": { images: [file] } },
              files: [{ file, bytes: pictureFor(asker(prompt.workflow)) }]
            })
          }
        )
    }).pipe(Layer.provide(nodeHttpServer))
  )
  return Context.get(context, ComfyConnection.ComfyConnection).baseUrl
})

// The clients of a new pool over `urls`, which knows of no file yet. A
// request to a backend in `down` is refused.
const poolOver = (urls: ReadonlyArray<readonly [PoolSchema.BackendId, URL]>) =>
  Effect.gen(function* () {
    const down = yield* Ref.make<ReadonlyArray<string>>([])
    const network = Layer.effect(
      HttpClient.HttpClient,
      Effect.map(HttpClient.HttpClient, (client) =>
        HttpClient.transform(client, (sent, request) =>
          Effect.flatMap(Ref.get(down), (origins) =>
            Array.contains(origins, new URL(request.url).origin)
              ? Effect.fail(
                  new HttpClientError.HttpClientError({
                    reason: new HttpClientError.TransportError({ request, description: "connection refused" })
                  })
                )
              : sent
          )
        )
      )
    )
    const context = yield* Layer.build(
      Layer.mergeAll(ComfyPool.layerClient(), ComfyPool.layerComfyClient()).pipe(
        Layer.provideMerge(
          Layer.merge(
            ComfyBackends.layer(
              Record.fromEntries(Array.map(urls, ([id, baseUrl]) => [id, { connection: { baseUrl } }])),
              {
                healthCheckInterval: false
              }
            ).pipe(Layer.provide(network)),
            PromptDirectory.layerMemory()
          )
        )
      )
    )
    const own = yield* Effect.forEach(urls, ([id, baseUrl]) =>
      Effect.map(
        Layer.build(ComfyClient.layer({ baseUrl })),
        (built) => [id, Context.get(built, ComfyClient.ComfyClient)] as const
      )
    )
    return {
      pool: Context.get(context, ComfyPool.PoolClient),
      comfy: Context.get(context, ComfyClient.ComfyClient),
      directory: Context.get(context, PromptDirectory.PromptDirectory),
      backends: Context.get(context, ComfyBackends.ComfyBackends),
      refuse: (id: PoolSchema.BackendId) =>
        Ref.set(
          down,
          Array.map(
            Array.filter(urls, ([one]) => one === id),
            ([, url]) => url.origin
          )
        ),
      // What a backend itself has under a name in its input folder.
      inputOn: (id: PoolSchema.BackendId, filename: string) =>
        Effect.flatMap(Effect.fromOption(Array.findFirst(own, ([one]) => one === id)), ([, client]) =>
          Effect.map(client("GetImage", { filename, subfolder: "", type: "input" }), (bytes) => textOf(bytes))
        )
    }
  })

const twoBackends = Effect.gen(function* () {
  return [
    [gpu0, yield* numbering],
    [gpu1, yield* numbering]
  ] as const
})

layer(PlatformLayer, { buildPerTest: true })("files of one name on several backends", (it) => {
  it.effect("gives each caller the picture of its own run", () =>
    Effect.gen(function* () {
      const { comfy } = yield* poolOver(yield* twoBackends)
      const read = (image: ComfySchema.ImageRef) => Effect.map(comfy("GetImage", image), (bytes) => textOf(bytes))
      // As the README saves a run's pictures.
      const downloads = yield* Effect.forEach(
        Array.makeBy(12, (n) => `user ${n}`),
        Effect.fnUntraced(function* (who) {
          const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: picture(who) }))
          const [image] = ComfySchema.imagesOf(outputs)
          assert.isDefined(image)
          return { who, image, got: yield* read(image) }
        }),
        { concurrency: 12 }
      )
      for (const { got, image, who } of downloads) {
        assert.strictEqual(got, `for ${who}`)
        assert.strictEqual(yield* read(image), `for ${who}`, "read again once every run ended")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("names the backend on the files of every answer that lists a run's outputs", () =>
    Effect.gen(function* () {
      const { comfy } = yield* poolOver(yield* twoBackends)
      const promptId = yield* ComfySchema.randomPromptId
      const events = yield* Stream.runCollect(
        comfy("Run", { workflow: picture("ann"), promptId }).pipe(PoolRouting.withBackend("gpu-1"))
      )
      const made = { ...firstPicture, backend: "gpu-1" }
      const executed = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Executed(event))
      assert.deepStrictEqual(
        Option.map(executed, ({ nodeId, output }) => ComfySchema.imagesOf({ [nodeId]: output })),
        Option.some([made])
      )
      const outputs = yield* ComfySchema.outputsOf(comfy("WatchPrompt", { promptId }))
      const [entry] = yield* comfy("GetHistory", { promptId })
      const [listed] = yield* comfy("GetHistory", {})
      const job = yield* comfy("GetJob", { promptId })
      for (const found of [outputs, entry?.outputs, listed?.outputs, job.outputs]) {
        assert.deepStrictEqual(ComfySchema.imagesOf(found ?? {}), [made])
      }
      const { jobs } = yield* comfy("ListJobs", {})
      assert.deepStrictEqual(
        Array.map([...jobs, job], (one) => one.previewOutput?.backend),
        ["gpu-1", "gpu-1"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("asks whose file is meant rather than give another's, before and after a restart", () =>
    Effect.gen(function* () {
      const urls = yield* twoBackends
      const { comfy, pool } = yield* poolOver(urls)
      yield* Stream.runDrain(pool("Run", { workflow: picture("ann") }).pipe(PoolRouting.withBackend("gpu-0")))
      assert.strictEqual(textOf(yield* pool("GetImage", firstPicture)), "for ann", "only one has it")
      yield* Stream.runDrain(pool("Run", { workflow: picture("bob") }).pipe(PoolRouting.withBackend("gpu-1")))

      const restarted = yield* poolOver(urls)
      for (const client of [pool, restarted.pool]) {
        const errors = [
          yield* Effect.flip(client("GetImage", firstPicture)),
          yield* Effect.flip(Stream.runDrain(client("GetImageStream", firstPicture))),
          yield* Effect.flip(
            client("UploadMask", { image: FakeComfy.imageBytes, filename: "mask.png", originalRef: firstPicture })
          )
        ]
        for (const error of errors) {
          assert.instanceOf(error, PoolError.BackendRequired)
          assert.deepStrictEqual(error.file, firstPicture)
          assert.sameMembers([...error.availableBackends], [gpu0, gpu1])
          assert.include(error.message, "several ComfyUI servers made a file of that name")
        }
        const bobs = { ...firstPicture, backend: "gpu-1" }
        assert.strictEqual(textOf(yield* client("GetImage", bobs)), "for bob")
        const streamed = yield* Stream.runCollect(client("GetImageStream", bobs))
        assert.strictEqual(
          Array.join(
            Array.map(streamed, (bytes) => textOf(bytes)),
            ""
          ),
          "for bob"
        )
      }
      const refused = yield* Effect.flip(comfy("GetImage", firstPicture))
      assert.strictEqual(refused.status, 400)
      const gone = yield* Effect.flip(pool("GetImage", { ...firstPicture, backend: "gpu-9" }))
      assert.instanceOf(gone, PoolError.UnknownBackend)
    }).pipe(Effect.scoped)
  )

  it.effect("does not give another backend's file when the one that made it cannot answer", () =>
    Effect.gen(function* () {
      const urls = yield* twoBackends
      const { pool, refuse } = yield* poolOver(urls)
      // gpu-1 made its file before this pool was there.
      yield* Stream.runDrain(
        (yield* poolOver(urls)).pool("Run", { workflow: picture("bob") }).pipe(PoolRouting.withBackend("gpu-1"))
      )
      yield* Stream.runDrain(pool("Run", { workflow: picture("ann") }).pipe(PoolRouting.withBackend("gpu-0")))
      yield* refuse(gpu0)
      for (const ref of [firstPicture, { ...firstPicture, backend: "gpu-0" }]) {
        const error = yield* Effect.flip(pool("GetImage", ref))
        assert.instanceOf(error, ComfyError.ComfyRequestError)
        assert.isTrue(Predicate.isTagged(error.reason, "ComfyUnreachable"))
      }
    }).pipe(Effect.scoped)
  )

  it.effect("refuses a run that loads an output several backends made one of, unless it says where to run", () =>
    Effect.gen(function* () {
      const { directory, pool } = yield* poolOver(yield* twoBackends)
      for (const [who, id] of [
        ["ann", gpu0],
        ["bob", gpu1]
      ] as const) {
        yield* Stream.runDrain(pool("Run", { workflow: picture(who) }).pipe(PoolRouting.withBackend(id)))
      }
      const workflow = picture("ann", ComfySchema.filePath(firstPicture))
      const promptId = yield* ComfySchema.randomPromptId
      const error = yield* Effect.flip(pool("QueuePrompt", { workflow, promptId }))
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(error.file, firstPicture)
      assert.isTrue(Option.isNone(yield* directory.get(promptId)), "the id is free for the next try")
      yield* pool("QueuePrompt", { workflow, promptId }).pipe(PoolRouting.withBackend("gpu-1"))
      // Sent again, it goes where it is.
      const again = yield* pool("QueuePrompt", { workflow, promptId })
      assert.strictEqual(again.promptId, promptId)
      assert.isTrue(Option.exists(yield* directory.get(promptId), ({ backendId }) => backendId === gpu1))
    }).pipe(Effect.scoped)
  )

  it.effect("puts a mask on the output its ref names, and keeps masks of one name apart", () =>
    Effect.gen(function* () {
      const { directory, pool } = yield* poolOver(yield* twoBackends)
      for (const id of [gpu0, gpu1]) {
        yield* Stream.runDrain(pool("Run", { workflow: picture("nobody") }).pipe(PoolRouting.withBackend(id)))
      }
      const masks = yield* Effect.forEach([gpu0, gpu1], (backend) =>
        pool("UploadMask", {
          image: FakeComfy.imageBytes,
          filename: "mask.png",
          originalRef: { ...firstPicture, backend }
        })
      )
      assert.deepStrictEqual(masks, [input("mask.png"), input("mask (1).png")])
      assert.deepStrictEqual(yield* Effect.forEach(masks, (mask) => directory.locateArtifact(mask)), [[gpu0], [gpu1]])
    }).pipe(Effect.scoped)
  )

  it.effect("keeps two callers' uploads of one name apart, on whichever backends they are", () =>
    Effect.gen(function* () {
      const { directory, inputOn, pool } = yield* poolOver(yield* twoBackends)
      for (const n of Array.range(1, 6)) {
        const filename = `photo-${n}.png`
        const ann = yield* pool("UploadImage", { image: bytesOf("ann's"), filename })
        const bob = yield* pool("UploadImage", { image: bytesOf("bob's"), filename })
        assert.deepStrictEqual([ann.filename, bob.filename], [filename, `photo-${n} (1).png`])
        // Each runs on both backends, so both files are copied to the one without them.
        for (const [who, ref] of [
          ["ann", ann],
          ["bob", bob]
        ] as const) {
          for (const id of [gpu0, gpu1]) {
            yield* pool("QueuePrompt", { workflow: picture(who, ref.filename) }).pipe(PoolRouting.withBackend(id))
            assert.strictEqual(yield* inputOn(id, ref.filename), `${who}'s`)
          }
        }
        assert.lengthOf(yield* directory.locateArtifact(ann), 2)
      }
    }).pipe(Effect.scoped)
  )

  it.effect("keeps a name for the bytes it already has, wherever they are sent", () =>
    Effect.gen(function* () {
      const { directory, pool } = yield* poolOver(yield* twoBackends)
      const upload = pool("UploadImage", { image: bytesOf("a logo"), filename: "logo.png" })
      for (const send of [
        upload,
        upload,
        upload.pipe(PoolRouting.withBackend("gpu-0")),
        upload.pipe(PoolRouting.withBackend("gpu-1"))
      ]) {
        assert.strictEqual((yield* send).filename, "logo.png")
      }
      assert.sameMembers([...(yield* directory.locateArtifact(input("logo.png")))], [gpu0, gpu1])
    }).pipe(Effect.scoped)
  )

  it.effect("tells apart uploads of one name sent at once, and those pinned to a backend", () =>
    Effect.gen(function* () {
      const { inputOn, pool } = yield* poolOver(yield* twoBackends)
      const refs = yield* Effect.forEach(
        Array.makeBy(8, (n) => n),
        (n) => pool("UploadImage", { image: bytesOf(`photo of user ${n}`), filename: "photo.png" }),
        { concurrency: 8 }
      )
      assert.lengthOf(Array.dedupe(Array.map(refs, (ref) => ref.filename)), 8)

      const ann = yield* pool("UploadImage", { image: bytesOf("ann's"), filename: "cat.gif" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      const bob = yield* pool("UploadImage", { image: bytesOf("bob's"), filename: "cat.gif" }).pipe(
        PoolRouting.withBackend("gpu-1")
      )
      assert.deepStrictEqual([ann.filename, bob.filename], ["cat.gif", "cat (1).gif"])
      assert.strictEqual(yield* inputOn(gpu1, "cat (1).gif"), "bob's")

      // Replacing the file is what `overwrite` asks for.
      const replaced = yield* pool("UploadImage", { image: bytesOf("new"), filename: "cat.gif", overwrite: true })
      assert.strictEqual(replaced.filename, "cat.gif")
      for (const id of [gpu0, gpu1]) {
        yield* pool("QueuePrompt", { workflow: picture("ann", "cat.gif") }).pipe(PoolRouting.withBackend(id))
        assert.strictEqual(yield* inputOn(id, "cat.gif"), "new")
      }
    }).pipe(Effect.scoped)
  )

  it.effect("stores an upload elsewhere, under a free name, while the backend with a file of its name is away", () =>
    Effect.gen(function* () {
      const { backends, directory, inputOn, pool, refuse } = yield* poolOver(yield* twoBackends)
      yield* pool("UploadImage", { image: bytesOf("ann's"), filename: "photo.png" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      // Draining, it can still be read, so the same bytes keep the name.
      yield* backends.drain(gpu0)
      const same = yield* pool("UploadImage", { image: bytesOf("ann's"), filename: "photo.png" })
      assert.strictEqual(same.filename, "photo.png")
      assert.deepStrictEqual(yield* directory.locateArtifact(same), [gpu0, gpu1])
      yield* pool("UploadImage", { image: bytesOf("ann's too"), filename: "other.png" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      yield* backends.undrain(gpu0)
      yield* refuse(gpu0)
      const bob = yield* pool("UploadImage", { image: bytesOf("bob's"), filename: "other.png" })
      assert.strictEqual(bob.filename, "other (1).png")
      assert.strictEqual(yield* inputOn(gpu1, bob.filename), "bob's")
    }).pipe(Effect.scoped)
  )

  it.effect("keeps the files uploaded with a template's run apart from others", () =>
    Effect.gen(function* () {
      const { inputOn, pool } = yield* poolOver(yield* twoBackends)
      const loading = { ...Samples.upscale, "1": { class_type: "LoadImage", inputs: { image: "cat.png" } } }
      yield* pool("UploadImage", { image: bytesOf("ann's"), filename: "photo.png" }).pipe(
        PoolRouting.withBackend("gpu-0")
      )
      const events = yield* Stream.runCollect(
        pool("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: loading }),
          uploads: { "1.image": { bytes: bytesOf("bob's"), filename: "photo.png" } },
          withWorkflow: true
        }).pipe(PoolRouting.withBackend("gpu-1"))
      )
      const queued = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Queued(event))
      assert.isTrue(
        Option.exists(queued, ({ workflow }) => String.includes(Formatter.format(workflow), "photo (1).png"))
      )
      // A run of ann's on the same backend gets her photo, and bob's stays.
      yield* pool("QueuePrompt", { workflow: picture("ann", "photo.png") }).pipe(PoolRouting.withBackend("gpu-1"))
      assert.strictEqual(yield* inputOn(gpu1, "photo.png"), "ann's")
      assert.strictEqual(yield* inputOn(gpu1, "photo (1).png"), "bob's")
    }).pipe(Effect.scoped)
  )
})
