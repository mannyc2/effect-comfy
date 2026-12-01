import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Effect, Option, Predicate } from "effect"
import { ComfySchema } from "effect-comfy"
import { readTemplate } from "../src/internal/workflows.ts"

const read = (reference: string) => readTemplate(reference, Option.none())

// The template source as plain fields, to compare with what a test expects.
const fields = (source: ComfySchema.TemplateSource): Readonly<Record<string, unknown>> =>
  ComfySchema.TemplateSource.match(source, {
    Saved: ({ path }) => ({ saved: path }),
    Gallery: ({ module, name }) => ({ gallery: name, module }),
    Inline: () => ({ inline: true })
  })

layer(NodeServices.layer)("workflow references", (it) => {
  it.effect("reads saved: as a saved workflow's path", () =>
    Effect.gen(function* () {
      const saved = yield* read("saved:portraits/fox.json")
      assert.strictEqual(saved.name, "fox")
      assert.deepStrictEqual(fields(saved.source), { saved: "portraits/fox.json" })
    })
  )

  it.effect("reads gallery: with or without a custom node, split at the first /", () =>
    Effect.gen(function* () {
      const core = yield* read("gallery:basic")
      assert.deepStrictEqual(fields(core.source), { gallery: "basic", module: undefined })
      const custom = yield* read("gallery:comfyui-scaler/scale-photo")
      assert.strictEqual(custom.name, "scale-photo")
      assert.deepStrictEqual(fields(custom.source), { gallery: "scale-photo", module: "comfyui-scaler" })
      const nested = yield* read("gallery:sd/x/basic")
      assert.deepStrictEqual(fields(nested.source), { gallery: "x/basic", module: "sd" })
    })
  )

  it.effect("reports a bad name with the name's own check, not as a missing file", () =>
    Effect.gen(function* () {
      const saved = yield* Effect.flip(read("saved:../fox.json"))
      assert.isTrue(Predicate.isTagged(saved, "SchemaError"))
      const gallery = yield* Effect.flip(read("gallery:/basic"))
      assert.isTrue(Predicate.isTagged(gallery, "SchemaError"))
      const emptyPath = yield* Effect.flip(read("saved:"))
      assert.isTrue(Predicate.isTagged(emptyPath, "SchemaError"))
      const emptyName = yield* Effect.flip(read("gallery:basic/"))
      assert.isTrue(Predicate.isTagged(emptyName, "SchemaError"))
    })
  )

  it.effect("reads anything else as a file", () =>
    Effect.gen(function* () {
      const missing = yield* Effect.flip(read("saved-fox.json"))
      assert.isTrue(Predicate.isTagged(missing, "PlatformError"))
    })
  )
})
