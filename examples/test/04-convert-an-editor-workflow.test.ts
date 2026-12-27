import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { EditorWorkflow, WorkflowProblem } from "effect-comfy/workflow"
import { convertFile, toApiFormat } from "../src/04-convert-an-editor-workflow.ts"
import { FakeComfy, FakeComfyLive, Samples } from "./fake.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive), Layer.merge(NodeServices.layer))

const Json = Schema.fromJsonString(Schema.Unknown)

const { txt2imgEditor } = Samples

layer(Env, { buildPerTest: true })("04-convert-an-editor-workflow", (it) => {
  it.effect("converts the editor format to the API format, asking only for the classes it uses", () =>
    Effect.gen(function* () {
      const api = yield* toApiFormat(txt2imgEditor)
      assert.deepStrictEqual(api["3"]?.inputs["positive"], ["6", 0])
      assert.strictEqual(api["6"]?.inputs["text"], "a cat in a hat")
      const requested = yield* (yield* FakeComfy.Fake).classRequests
      assert.notInclude(requested, "LoadImage")
    })
  )

  it.effect("reads and writes files", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const dir = yield* fs.makeTempDirectoryScoped()
      const input = path.join(dir, "txt2img.json")
      const output = path.join(dir, "txt2img.api.json")
      yield* fs.writeFileString(input, yield* Schema.encodeEffect(Json)(txt2imgEditor))
      yield* convertFile(input, output)
      const written = yield* Schema.decodeEffect(Json)(yield* fs.readFileString(output))
      assert.deepStrictEqual(written, yield* toApiFormat(txt2imgEditor))
    }).pipe(Effect.scoped)
  )

  it.effect("lists every class the server lacks", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        toApiFormat({ version: 0.4, nodes: [{ id: 1, type: "MadeUp", mode: 0 }], links: [] })
      )
      assert.instanceOf(error, EditorWorkflow.ConversionFailed)
      assert.match(WorkflowProblem.describe(error.problems[0]), /MadeUp/)
    })
  )
})
