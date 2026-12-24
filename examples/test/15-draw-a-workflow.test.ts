import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Layer, Option, Path, Record, Ref, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { PngMetadata } from "effect-comfy/workflow"
import { drawFile, imagesOf, viewOf } from "../src/15-draw-a-workflow.ts"
import { FakeComfy, FakeComfyLive, Samples } from "./fake.ts"
import { lastQueuedInputs } from "./queued.ts"

const Env = Layer.mergeAll(
  ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive)),
  WorkflowImage.layer.pipe(Layer.provideMerge(NodeServices.layer))
)

const Json = Schema.fromJsonString(Schema.Unknown)

layer(Env, { buildPerTest: true })("15-draw-a-workflow", (it) => {
  it.effect("reads what the workflow's nodes show, asking only for the classes it uses", () =>
    Effect.gen(function* () {
      const view = yield* viewOf(Samples.txt2imgEditor)
      const loader = Array.findFirst(view.nodes, ({ id }) => id === "4")
      assert.deepStrictEqual(
        Option.map(loader, ({ widgets }) => Array.map(widgets, ({ label }) => label)),
        Option.some(["ckpt_name"])
      )
      assert.deepStrictEqual(view.guessed, [])
      assert.notInclude(yield* Ref.get((yield* FakeComfy.Fake).classRequests), "LoadImage")
    })
  )

  it.effect("draws a file, as a picture that holds its workflow", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const folder = yield* fs.makeTempDirectoryScoped()
      const [input, output] = [path.join(folder, "txt2img.json"), path.join(folder, "txt2img.png")]
      yield* fs.writeFileString(input, yield* Schema.encodeEffect(Json)(Samples.txt2imgEditor))
      yield* drawFile(input, output, Option.none())
      const png = yield* fs.readFile(output)
      const { height, width } = Option.getOrThrow(WorkflowView.picture(png))
      // Two pixels for each of the size asked for, so that it is sharp on any screen.
      assert.deepStrictEqual([width, height], [2400, 1260])
      const held = Option.getOrThrow(yield* PngMetadata.text(png, "workflow"))
      assert.deepStrictEqual(yield* Schema.decodeEffect(Json)(held), Samples.txt2imgEditor)
    }).pipe(Effect.scoped)
  )

  it.effect("runs it with a prompt, and finds the image each node saved", () =>
    Effect.gen(function* () {
      const images = yield* imagesOf(Samples.txt2imgEditor, "a fox in the snow")
      assert.deepStrictEqual(Record.keys(images), ["9"])
      assert.strictEqual((yield* lastQueuedInputs("6"))["text"], "a fox in the snow")
    })
  )
})
