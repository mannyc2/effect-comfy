import { assert, describe, it } from "@effect/vitest"
import { Effect, Option, Schema } from "effect"
import { Samples } from "effect-comfy/testing"
import { ApiWorkflow } from "effect-comfy/workflow"
import { gpuOf, usual } from "../../src/data/Gpus.ts"
import { Changes } from "../../src/engine/changes.ts"
import { planOf } from "../../src/recipe/plan.ts"

const paints = Effect.fnUntraced(function* (options: { readonly changes: unknown; readonly picture: string }) {
  const workflow = yield* Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(Samples.txt2img)
  const cost = { load: 1, once: 1, step: 1, steps: 4, memory: 1 }
  const { paint } = planOf({
    page: { recipe: { task: "image" } },
    setup: { workflow, settings: {}, cost, takes: [] },
    changes: yield* Schema.decodeUnknownEffect(Changes)(options.changes),
    recording: { spans: [], seconds: 0, kept: [] },
    from: { over: 0, step: 0 },
    gpu: gpuOf(usual),
    at: null,
    result: Option.some({ node: "9", href: options.picture })
  })
  return paint !== null
})

describe("what the page paints", () => {
  it.effect("is nothing while no value is changed: the recipe has its picture", () =>
    Effect.gen(function* () {
      // Values that come back from an address or a kept Model are another object each time.
      assert.isFalse(yield* paints({ changes: {}, picture: "/collection/one.webp" }))
      assert.isTrue(yield* paints({ changes: { "3": { steps: 8 } }, picture: "/collection/one.webp" }))
    })
  )

  it.effect("is a picture for a workflow that comes without one", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* paints({ changes: {}, picture: "" }))
    })
  )
})
