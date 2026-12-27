import { NodeSocket } from "@effect/platform-node"
import { assert, describe, layer } from "@effect/vitest"
import { Array, Context, Effect, Formatter, Layer, Record, Ref } from "effect"
import { FetchHttpClient } from "effect/http"
import { KeyValueStore } from "effect/persistence"
import { Artifact, ComfyEval, EvalError } from "../../src/eval/index.ts"
import { OnStepCall } from "../../src/eval/internal/records.ts"
import type { StepCall } from "../../src/eval/Step.ts"
import { ComfyClient, ComfyConnection, ComfyError, ComfyUploads } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, ComfyRouter, PoolSchema } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"
import { untyped } from "../untyped.ts"
import { newRun, withLayer } from "./runs.ts"

const Platform = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

// A ComfyUI that is not running.
const Off = Layer.fresh(
  ComfyUploads.layer.pipe(Layer.provideMerge(ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:9") })))
).pipe(Layer.provide(Platform))

const Fake = ComfyUploads.layer.pipe(Layer.provideMerge(FakeComfy.layerClient))

// A fake whose two output nodes each give an image, a saved one and a preview.
const TwoImages = FakeComfy.layerClientWith({
  onPrompt: () =>
    Effect.succeed(
      FakeComfy.Outcome.cases.Succeed.make({
        outputs: {
          "3": { images: [FakeComfy.outputImage] },
          "4": { images: [{ filename: "preview.png", subfolder: "", type: "temp" }], text: ["a cat"] },
          "5": { text: ["a cat"] }
        }
      })
    )
})

const rendersOf = Effect.map(
  Effect.flatMap(FakeComfy.Fake, (fake) => fake.submittedWorkflows),
  (workflows) => workflows.length
)

const photoEdit = (photo: string, scale: number) => ({
  ...Samples.upscale,
  "1": { class_type: "LoadImage", inputs: { image: photo } },
  "2": { class_type: "ImageScaleBy", inputs: { image: ["1", 0], upscale_method: "area", scale_by: scale } }
})

// A pool over two servers made by `server`, each with files of its own.
const poolOfTwo = Effect.fnUntraced(function* (server: typeof FakeComfy.layer) {
  const urls = yield* Effect.forEach([1, 2], () =>
    Effect.map(
      Layer.build(Layer.fresh(server.pipe(Layer.provide(nodeHttpServer)))),
      (context) => Context.get(context, ComfyConnection.ComfyConnection).baseUrl
    )
  )
  return ComfyPool.layerComfyClient().pipe(
    Layer.provide([
      ComfyBackends.layer(
        Record.fromEntries(
          Array.map(urls, (baseUrl, index) => [PoolSchema.BackendId.make(`gpu-${index}`), { connection: { baseUrl } }])
        ),
        { healthCheckInterval: false }
      ),
      ComfyRouter.layerRoundRobin
    ])
  )
})

const bytesOf = (text: string) => new TextEncoder().encode(text)
const textNode = (text: string) => ({ class_type: "CLIPTextEncode", inputs: { text } })

// Makes four pictures of the text in node 1, numbered as ComfyUI does: from 1
// in each server's own output folder.
const Numbering = Layer.unwrap(
  Effect.map(Ref.make(0), (saved) =>
    FakeComfy.layerWith({
      onPrompt: ({ workflow }) =>
        Effect.map(
          Ref.getAndUpdate(saved, (count) => count + 4),
          (before) => {
            const text = Formatter.format(workflow["1"])
            const files = Array.makeBy(4, (n) => ({
              file: { filename: `render_0000${before + n + 1}_.png`, subfolder: "eval", type: "output" as const },
              bytes: bytesOf(`${n} of ${text}`)
            }))
            return FakeComfy.Outcome.cases.Succeed.make({
              outputs: { "2": { images: Array.map(files, ({ file }) => file) } },
              files
            })
          }
        )
    })
  )
)

describe("ComfyEval.render", () => {
  layer(Layer.mergeAll(Fake, KeyValueStore.layerMemory), { buildPerTest: true })((it) => {
    it.effect("renders a workflow once, and gives its pictures back with ComfyUI off", () =>
      Effect.gen(function* () {
        const first = yield* newRun(ComfyEval.render(Samples.txt2img))
        assert.deepStrictEqual(
          Record.map(first.nodes, (images) => Array.map(images, ({ mediaType, size }) => [mediaType, size])),
          { "9": [["image/png", FakeComfy.imageBytes.length]] }
        )
        const image = yield* ComfyEval.image(first)
        const both = Effect.all([ComfyEval.render(Samples.txt2img), Artifact.get(image)])
        const again = yield* withLayer(newRun(both), Off)
        assert.deepStrictEqual(again, [first, FakeComfy.imageBytes])
        assert.strictEqual(yield* rendersOf, 1)
      })
    )

    it.effect("renders again for another setting or revision, and not for another title or file name", () =>
      Effect.gen(function* () {
        yield* newRun(ComfyEval.render(Samples.upscale))
        yield* newRun(
          ComfyEval.render({
            ...Samples.upscale,
            "3": {
              class_type: "SaveImage",
              inputs: { images: ["2", 0], filename_prefix: "huge" },
              _meta: { title: "Huge" }
            }
          })
        )
        assert.strictEqual(yield* rendersOf, 1)
        yield* newRun(ComfyEval.render(photoEdit("cat.png", 3)))
        assert.strictEqual(yield* rendersOf, 2)
        const updated = Effect.provideService(ComfyEval.render(Samples.upscale), ComfyEval.Revision, "new nodes")
        yield* newRun(updated)
        yield* newRun(updated)
        assert.strictEqual(yield* rendersOf, 3)
      })
    )

    it.effect("notes ComfyUI's version with the pictures", () =>
      Effect.gen(function* () {
        const calls = yield* Ref.make<ReadonlyArray<StepCall>>([])
        yield* newRun(
          Effect.provideService(ComfyEval.render(Samples.txt2img), OnStepCall, (call) =>
            Ref.update(calls, (all) => Array.append(all, call))
          )
        )
        assert.deepStrictEqual(
          Array.map(yield* Ref.get(calls), ({ notes, step }) => [step, notes]),
          [["comfy-render", { comfyui: FakeComfy.systemStats.system.comfyui_version }]]
        )
      })
    )

    it.effect("fails when it is given another file than the workflow ComfyUI runs", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(newRun(ComfyEval.render(untyped(Samples.txt2imgEditor))))
        assert.instanceOf(error, ComfyError.PromptValidationError)
        assert.strictEqual(error.errorType, "invalid_workflow")
        assert.strictEqual(yield* rendersOf, 0)
      })
    )
  })
})

const edit = (photo: Artifact.Artifact, scale: number) =>
  ComfyEval.renderWith({ photo }, (names) => Effect.succeed(photoEdit(names.photo, scale)))

describe("ComfyEval.renderWith", () => {
  layer(Layer.mergeAll(Fake, KeyValueStore.layerMemory), { buildPerTest: true })((it) => {
    it.effect("sends the photo to render, again when ComfyUI lost it, and not for a kept picture", () =>
      Effect.gen(function* () {
        const fake = yield* FakeComfy.Fake
        const photo = yield* newRun(Artifact.put(FakeComfy.imageBytes, "image/png"))
        const names = Effect.map(fake.uploads, (stored) => Array.map(stored, ({ file }) => file.filename))

        const first = yield* newRun(edit(photo, 2))
        assert.deepStrictEqual(yield* names, [`${photo.hash}.png`])

        yield* fake.clearUploads
        assert.deepStrictEqual(yield* newRun(edit(photo, 2)), first)
        assert.deepStrictEqual(yield* names, [])

        // `ComfyUploads` still believes it is there: ComfyUI's refusal says it is not.
        yield* newRun(edit(photo, 3))
        assert.deepStrictEqual(yield* names, [`${photo.hash}.png`])
        assert.strictEqual(yield* rendersOf, 2)

        yield* withLayer(newRun(edit(photo, 3)), Off)
      })
    )

    it.effect("fails when a photo's media type is wrong, whose name it would then guess wrong", () =>
      Effect.gen(function* () {
        const photo = yield* newRun(Artifact.put(FakeComfy.imageBytes, "image/webp"))
        const error = yield* newRun(Effect.flip(edit(photo, 2)))
        assert.instanceOf(error, EvalError.StoreError)
        assert.include(error.message, "image/webp")
        assert.strictEqual(yield* rendersOf, 0)
      })
    )
  })
})

describe("ComfyEval on other servers", () => {
  layer(Layer.mergeAll(Platform, KeyValueStore.layerMemory), { buildPerTest: true })((it) => {
    it.effect("gives the one image, or the one of a node, and never picks between two", () =>
      Effect.gen(function* () {
        const rendered = yield* withLayer(newRun(ComfyEval.render(Samples.upscale)), TwoImages)
        const error = yield* Effect.flip(ComfyEval.image(rendered))
        assert.instanceOf(error, EvalError.NotOneImage)
        assert.strictEqual(error.message, "Expected one image from the render: node 3 gave 1, node 4 gave 1")
        assert.strictEqual((yield* ComfyEval.image(rendered, "4")).mediaType, "image/png")
        assert.include((yield* Effect.flip(ComfyEval.image(rendered, "5"))).message, "from node 5")
        assert.include((yield* Effect.flip(ComfyEval.image({ nodes: {} }))).message, "no node gave any")
      })
    )

    it.effect("tries again after a render that failed", () =>
      Effect.gen(function* () {
        const fails = yield* Ref.make(true)
        const Flaky = FakeComfy.layerClientWith({
          onPrompt: () =>
            Effect.map(Ref.getAndSet(fails, false), (failing) =>
              failing
                ? FakeComfy.Outcome.cases.Fail.make({ nodeId: "3", exceptionType: "OutOfMemory", message: "No memory" })
                : FakeComfy.Outcome.cases.Default.make({})
            )
        })
        const render = newRun(ComfyEval.render(Samples.txt2img))
        const twice = Effect.all([Effect.flip(render), render])
        const [error, rendered] = yield* withLayer(twice, Flaky)
        assert.instanceOf(error, ComfyError.RunFailed)
        yield* ComfyEval.image(rendered)
      })
    )

    it.effect("renders on a pool of two servers, which has no one version to note", () =>
      Effect.gen(function* () {
        const Pool = yield* poolOfTwo(FakeComfy.layer)
        const calls = yield* Ref.make<ReadonlyArray<StepCall>>([])
        const noted = Effect.provideService(ComfyEval.render(Samples.txt2img), OnStepCall, (call) =>
          Ref.update(calls, (all) => Array.append(all, call))
        )
        const rendered = yield* withLayer(newRun(noted), Pool)
        yield* ComfyEval.image(rendered)
        assert.deepStrictEqual(
          Array.map(yield* Ref.get(calls), ({ notes }) => notes),
          [{}]
        )
      })
    )

    it.effect("gives each case its own pictures when a pool's servers name theirs alike", () =>
      Effect.gen(function* () {
        const Pool = yield* poolOfTwo(Numbering)
        const cases = Array.makeBy(12, (n) => textNode(`case ${n}`))
        const got = yield* withLayer(
          newRun(
            Effect.forEach(
              cases,
              (node) =>
                Effect.flatMap(
                  ComfyEval.render({
                    "1": node,
                    "2": { class_type: "SaveImage", inputs: { images: ["1", 0], filename_prefix: "case" } }
                  }),
                  ({ nodes }) => Effect.forEach(nodes["2"] ?? [], (image) => Artifact.get(image))
                ),
              { concurrency: 4 }
            )
          ),
          Pool
        )
        assert.deepStrictEqual(
          got,
          Array.map(cases, (node) => Array.makeBy(4, (n) => bytesOf(`${n} of ${Formatter.format(node)}`)))
        )
      })
    )
  })
})
