/** What a close look at a few steps says of one of them. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Schema, String } from "effect"
import { RunInside, RunProfile } from "../../src/records/index.ts"
import { looked, notes } from "./notes.ts"

describe("the kind of an operation", () => {
  // Names as PyTorch gave them for real models, on an RTX 4090.
  it.each<readonly [name: string, kind: RunProfile.Kind]>([
    ["aten::mm", "matrices"],
    ["aten::addmm", "matrices"],
    ["comfy_kitchen::int8_linear", "matrices"],
    ["sageattention_sm89::qk_int8_sv_f8_accum_f16_fuse_v_scale_attn_inst_buf", "attention"],
    ["aten::_scaled_dot_product_flash_attention", "attention"],
    ["aten::_convolution", "convolution"],
    ["aten::conv2d", "convolution"],
    ["aten::native_group_norm", "normalization"],
    ["comfy_kitchen::rms_adaln", "normalization"],
    ["aten::copy_", "rewriting"],
    ["aten::index_select", "rewriting"],
    ["aten::mul", "elements"],
    ["aten::upsample_bilinear2d", "elements"],
    ["aten::normal_", "elements"],
    ["aten::addcmul_", "elements"],
    ["copy to the GPU", "copies"],
    ["copy from the GPU", "copies"],
    ["compiled", "compiled"],
    ["other", "other"]
  ])("%s is %s", (name, kind) => {
    assert.strictEqual(RunProfile.kindOf(name), kind)
  })
})

describe("one step", () => {
  it("is the average of those that were looked at, the longest work first", () => {
    const { kinds, ...times } = RunProfile.step(looked)
    assert.deepStrictEqual(times, { ms: 400, computes: 340, moves: 40, waits: 20, arrives: 150, stalls: 40 })
    assert.deepStrictEqual(kinds, [
      {
        kind: "matrices",
        ms: 260,
        operations: [
          { name: "aten::mm", count: 210, ms: 250 },
          { name: "aten::addmm", count: 4, ms: 10 }
        ]
      },
      { kind: "elements", ms: 80, operations: [{ name: "aten::mul", count: 400, ms: 80 }] }
    ])
  })

  const limit = "it is what limits a step"
  const fits = "not all of the model fits"
  const copied = "while data was copied from it"
  const waited = "it waited for the rest of the computer"
  it.each<
    readonly [
      name: string,
      times: Partial<Pick<RunProfile.Step, "arrives" | "moves" | "stalls" | "waits">>,
      said: ReadonlyArray<string>
    ]
  >([
    ["the GPU was the limit", { waits: 10 }, [limit]],
    // Too little to gain anything from.
    ["copies held it up for a moment", { arrives: 39, moves: 19, stalls: 19 }, [limit]],
    ["the model came in anew", { arrives: 180, moves: 28, stalls: 28 }, [fits]],
    // They went on while it computed, and a step takes longer all the same.
    ["copies never held it up", { arrives: 180 }, [fits]],
    ["it came in while nothing else went on", { arrives: 30, moves: 30, stalls: 30 }, [fits]],
    ["pictures were copied from it", { arrives: 10, moves: 40, stalls: 10 }, [copied]],
    ["the rest of the computer held it up", { waits: 60 }, [waited]],
    ["both did", { arrives: 180, moves: 40, stalls: 40, waits: 60 }, [fits, waited]]
  ])("says what to do when %s", (_, times, said) => {
    const step = { ms: 400, computes: 340, arrives: 0, moves: 0, stalls: 0, waits: 0, kinds: [], ...times }
    const means = RunProfile.means(step)
    assert.deepStrictEqual(
      Array.filter([limit, fits, copied, waited], (part) => String.includes(means, part)),
      said
    )
  })
})

describe("what the add-on answers", () => {
  const read = Schema.decodeUnknownEffect(RunProfile.Profile)

  it.effect("is a look, or why there is none", () =>
    Effect.gen(function* () {
      assert.isTrue(RunProfile.isLooked(yield* read(looked)))
      const missing = yield* read({ missing: "gpu" })
      assert.isFalse(RunProfile.isLooked(missing))
      assert.deepStrictEqual(missing, { missing: "gpu" })
    })
  )

  it.effect("can have a reason that this library does not know yet", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* read({ missing: "the moon" }), { missing: "failed" })
    })
  )

  it.effect("costs a run none of its other notes when it makes no sense", () =>
    Effect.gen(function* () {
      const inside = yield* Schema.decodeEffect(RunInside.Inside)(notes({ ms: 900, profile: { ...looked, steps: 0 } }))
      assert.deepStrictEqual(inside, notes({ ms: 900, profile: { missing: "failed" } }))
    })
  )

  it.effect("is not there for a run that did not ask, however its notes were kept", () =>
    Effect.gen(function* () {
      const json = Schema.toCodecJson(RunInside.Inside)
      const kept = yield* Schema.encodeEffect(json)(notes({ ms: 900, profile: undefined }))
      assert.isUndefined((yield* Schema.decodeEffect(json)(kept)).profile)
    })
  )
})
