import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, FileSystem, Layer, Path, Ref, Schema } from "effect"
import { ComfyClient } from "effect-comfy"
import { EditorWorkflow } from "effect-comfy/workflow"
import { convertFile, toApiFormat } from "../src/04-convert-an-editor-workflow.ts"
import { FakeComfy, FakeComfyLive } from "./fake.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyLive), Layer.merge(NodeServices.layer))

const Json = Schema.fromJsonString(Schema.Unknown)

// `txt2img.json` is saved in the editor format.
const editorWorkflow = FakeComfy.savedWorkflows["txt2img.json"]

layer(Env, { buildPerTest: true })("04-convert-an-editor-workflow", (it) => {
  it.effect("converts the editor format to the API format, asking only for the classes it uses", () =>
    Effect.gen(function* () {
      const api = yield* toApiFormat(editorWorkflow)
      assert.deepStrictEqual(api["3"]?.inputs["positive"], ["6", 0])
      assert.strictEqual(api["6"]?.inputs["text"], "a cat in a hat")
      const requested = yield* Ref.get((yield* FakeComfy.Fake).classRequests)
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
      yield* fs.writeFileString(input, yield* Schema.encodeEffect(Json)(editorWorkflow))
      yield* convertFile(input, output)
      const written = yield* Schema.decodeEffect(Json)(yield* fs.readFileString(output))
      assert.deepStrictEqual(written, yield* toApiFormat(editorWorkflow))
    }).pipe(Effect.scoped)
  )

  it.effect("lists every class the server lacks", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(
        toApiFormat({ version: 0.4, nodes: [{ id: 1, type: "MadeUp", mode: 0 }], links: [] })
      )
      assert.instanceOf(error, EditorWorkflow.ConversionFailed)
      assert.match(EditorWorkflow.describeProblem(error.problems[0]), /MadeUp/)
    })
  )
})
