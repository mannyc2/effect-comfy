import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, MutableRef, Schema } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import * as Files from "../../src/internal/files.ts"
import * as ComfyHttp from "../../src/internal/http.ts"
import { FakeComfy } from "../../src/testing/index.ts"

const path = ComfySchema.WorkflowPath.make("old.json")

describe("Files.deleteWorkflow", () => {
  it.effect("reads the body of the answer, and tells a missing workflow apart", () =>
    Effect.gen(function* () {
      // ComfyUI answers 204, but a proxy in front of it may send a body, which
      // would hold the connection until it is read.
      const answers = MutableRef.make<ReadonlyArray<Response>>([])
      const found = MutableRef.make(true)
      const server = HttpClient.make((request) => {
        const answer = MutableRef.get(found) ? new Response("deleted") : new Response("missing", { status: 404 })
        MutableRef.update(answers, (earlier) => [...earlier, answer])
        return Effect.succeed(HttpClientResponse.fromWeb(request, answer))
      })
      const context = yield* Layer.build(
        Files.layer.pipe(
          Layer.provide(ComfyHttp.layer),
          Layer.provide(ComfyConnection.layer({ baseUrl: new URL("http://comfy.test") })),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, server)),
          Layer.provide(Socket.layerWebSocketConstructorGlobal)
        )
      )
      const { deleteWorkflow } = Context.get(context, Files.Files)
      yield* deleteWorkflow(path)
      MutableRef.set(found, false)
      assert.deepStrictEqual(yield* Effect.flip(deleteWorkflow(path)), new ComfyError.WorkflowNotFound({ path }))
      assert.deepStrictEqual(
        Array.map(MutableRef.get(answers), (answer) => answer.bodyUsed),
        [true, true]
      )
    }).pipe(Effect.scoped)
  )
})

// A ComfyUI whose loras hold a file with metadata, one without, one that is
// not `.safetensors`, and one a Windows ComfyUI lists with a backslash; and
// whose diffusion models are found under their old folder name too.
const ModelServer = FakeComfy.layerClientWith({
  models: {
    loras: ["ink & wash.safetensors", "plain.safetensors", "old.ckpt", "styles\\ink.safetensors"],
    diffusion_models: ["flux1-dev.safetensors"]
  },
  modelMetadata: {
    loras: { "ink & wash.safetensors": { ss_base_model_version: "sdxl_base_v1-0", ss_tag_frequency: '{"ink":3}' } },
    diffusion_models: { "flux1-dev.safetensors": { "modelspec.architecture": "flux-1-dev" } }
  }
})

const isNotFound = Schema.is(ComfyError.ModelMetadataNotFound)

const notFound = (folder: string, filename: string) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    Effect.flip(comfy("GetModelMetadata", { folder, filename })).pipe(
      Effect.map((error) => (isNotFound(error) ? error : undefined))
    )
  )

layer(ModelServer, { buildPerTest: true })("GetModelMetadata", (test) => {
  test.effect("reads a file's metadata, also from a folder's old name", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(
        yield* comfy("GetModelMetadata", { folder: "loras", filename: "ink & wash.safetensors" }),
        {
          ss_base_model_version: "sdxl_base_v1-0",
          ss_tag_frequency: '{"ink":3}'
        }
      )
      // ComfyUI's `map_legacy` finds `unet` files among the diffusion models.
      assert.deepStrictEqual(yield* comfy("GetModelMetadata", { folder: "unet", filename: "flux1-dev.safetensors" }), {
        "modelspec.architecture": "flux-1-dev"
      })
    })
  )

  test.effect("says what is missing when ComfyUI has no metadata", () =>
    Effect.gen(function* () {
      const plain = yield* notFound("loras", "plain.safetensors")
      assert.strictEqual(plain?.missing, "metadata")
      assert.strictEqual(
        plain?.message,
        `"plain.safetensors" in ComfyUI's model folder "loras" has no metadata ComfyUI reads: its header holds no __metadata__, or is over 1 MiB`
      )
      const ckpt = yield* notFound("loras", "old.ckpt")
      assert.strictEqual(ckpt?.missing, "metadata")
      assert.strictEqual(
        ckpt?.message,
        `"old.ckpt" in ComfyUI's model folder "loras" is not a .safetensors file, the only kind ComfyUI reads metadata from`
      )
      // A Windows ComfyUI lists the file with a backslash.
      assert.strictEqual((yield* notFound("loras", "styles/ink.safetensors"))?.missing, "metadata")
      const file = yield* notFound("loras", "gone.safetensors")
      assert.deepStrictEqual(
        file,
        new ComfyError.ModelMetadataNotFound({ folder: "loras", filename: "gone.safetensors", missing: "file" })
      )
      assert.strictEqual(file?.message, `ComfyUI's model folder "loras" has no file named "gone.safetensors"`)
      // `/models/unet` is not a folder, yet ComfyUI looks there for metadata.
      assert.strictEqual((yield* notFound("unet", "gone.safetensors"))?.missing, "file")
      const folder = yield* notFound("nope", "x.safetensors")
      assert.strictEqual(folder?.missing, "folder")
      assert.strictEqual(folder?.message, `ComfyUI has no model folder named "nope"`)
    })
  )
})

layer(FakeComfy.layerClient)("GetModelMetadata of the fake's own models", (test) => {
  test.effect("serves the sample metadata of one checkpoint and none of the other", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const sdxl = yield* comfy("GetModelMetadata", { folder: "checkpoints", filename: "sd_xl_base_1.0.safetensors" })
      assert.deepStrictEqual(sdxl, FakeComfy.modelMetadata["checkpoints"]?.["sd_xl_base_1.0.safetensors"])
      const sd15 = yield* notFound("checkpoints", "v1-5-pruned-emaonly.safetensors")
      assert.strictEqual(sd15?.missing, "metadata")
    })
  )
})
