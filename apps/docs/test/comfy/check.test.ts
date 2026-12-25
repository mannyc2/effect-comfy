import { assert, layer } from "@effect/vitest"
import { Effect, Layer, Predicate } from "effect"
import { ComfyClient, ComfyError } from "effect-comfy"
import { FakeComfy } from "effect-comfy/testing"
import { check } from "../../src/comfy/check.ts"

const checkpoint = (file: string) => ({ class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: file } })
const unreachable = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

const Silent = ComfyClient.layerReplacing(() => ({ GetObjectInfo: () => Effect.fail(unreachable) })).pipe(
  Layer.provide(FakeComfy.layerClient)
)

layer(FakeComfy.layerClient)("check", (it) => {
  it.effect("tells files that are there from those that are missing, and from those that nobody looked for", () =>
    Effect.gen(function* () {
      const { classes, files, has } = yield* check({
        "1": checkpoint("sd_xl_base_1.0.safetensors"),
        "2": checkpoint("mine.safetensors"),
        "3": { class_type: "SomeonesLoader", inputs: { lora_name: "theirs.safetensors" } }
      })
      assert.deepStrictEqual(has, ["sd_xl_base_1.0.safetensors"])
      assert.deepStrictEqual(files, ["mine.safetensors"])
      assert.deepStrictEqual(classes, ["SomeonesLoader"])
    })
  )
})

layer(Silent)("check, with a ComfyUI that doesn't answer", (it) => {
  it.effect("says nothing of the files", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(check({ "1": checkpoint("mine.safetensors") }))
      assert.isTrue(Predicate.isTagged(error, "ComfyRequestError"))
    })
  )
})
