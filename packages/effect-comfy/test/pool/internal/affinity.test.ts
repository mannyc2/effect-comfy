import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import { PoolAffinity } from "../../../src/pool/index.ts"
import { extractTemplateAffinity, extractWorkflowAffinity } from "../../../src/pool/internal/affinity.ts"
import { objectInfo, txt2img, upscale } from "../../../src/testing/Samples.ts"
import { NodeSpec, Template } from "../../../src/workflow/index.ts"

// The fixture is known to decode; a failure there is a broken test, not a result.
const specs = Schema.decodeUnknownEffect(Schema.Record(Schema.String, NodeSpec.NodeDefinition))(objectInfo).pipe(
  Effect.map((definitions) => NodeSpec.fromObjectInfo(definitions)),
  Effect.orDie
)

const sdxl = "sd_xl_base_1.0.safetensors"

const everyTier = PoolAffinity.make({ tiers: ["model", "encoder", "vae", "processor", "adapter"] })

describe("extractTemplateAffinity", () => {
  it.effect("gives the key of the workflow the template runs with the same params", () =>
    Effect.gen(function* () {
      const settings: Template.Settings = { params: { model: { input: "4.ckpt_name" } } }
      const template = yield* Template.make(txt2img, yield* specs, settings)
      const description = Template.describe(template)
      for (const config of [PoolAffinity.defaults, everyTier, PoolAffinity.make({ tiers: [] })]) {
        for (const params of [
          {},
          { "4.ckpt_name": sdxl },
          { "Load Checkpoint.ckpt_name": sdxl },
          { model: sdxl },
          { "Positive.text": "a dog" }
        ]) {
          const applied = yield* Template.apply(template, params)
          assert.deepStrictEqual(
            extractTemplateAffinity(config, description, params),
            extractWorkflowAffinity(config, applied)
          )
        }
      }
      assert.deepStrictEqual(
        extractTemplateAffinity(PoolAffinity.defaults, description, { model: sdxl }),
        Option.some(`model:${sdxl}`)
      )
    })
  )

  it.effect("uses a settings default when params leave the input out", () =>
    Effect.gen(function* () {
      const settings: Template.Settings = { params: { model: { input: "4.ckpt_name", default: sdxl } } }
      const description = Template.describe(yield* Template.make(txt2img, yield* specs, settings))
      assert.deepStrictEqual(
        extractTemplateAffinity(PoolAffinity.defaults, description, {}),
        Option.some(`model:${sdxl}`)
      )
    })
  )

  it.effect("gives none for a template without a model loader", () =>
    Effect.gen(function* () {
      const description = Template.describe(yield* Template.make(upscale, yield* specs))
      assert.isTrue(Option.isNone(extractTemplateAffinity(everyTier, description, {})))
    })
  )
})
