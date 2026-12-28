/** What `RunHistory` makes of the rows of a LoRA list, and of a loader in which `None` is chosen. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option } from "effect"
import { RunHistory, type RunRecord } from "../../src/records/index.ts"
import {
  changed,
  id,
  type Inputs,
  type More,
  node,
  outOfMemory,
  plainWith,
  run,
  sampled,
  timed,
  type Workflow
} from "./pictures.ts"
import { troubleOf, whyTold } from "./telling.ts"
import { begun, notLetIn, offersOf } from "./tries.ts"

const row = (lora: string, strength = 1, on = true) => ({ on, lora: `${lora}.safetensors`, strength })
/** It only changes how the text is read. */
const inText = { ...row("glow", 0), strengthTwo: 0.5 }
const [ink, glow, glowOff, mistOff] = [row("ink", 0.8), row("glow"), row("glow", 1, false), row("mist", 1, false)]

/** The picture with the LoRAs that a node adds to its model. */
const with30 = (classType: string, inputs: Inputs, seed: number): Workflow =>
  plainWith({
    "30": node(classType, { ...inputs, model: ["4", 0], clip: ["4", 1] }),
    ...changed("3", { seed, model: ["30", 0] })
  })

/** With the list that rgthree's node is. */
const listed = (rows: Inputs, seed = 2) => with30("Power Lora Loader (rgthree)", rows, seed)

/** With ComfyUI's own loader. A record hides `None`, since it is no file. */
const loaded = (file: string, seed = 2) => with30("LoraLoader", { lora_name: file, strength_model: 1 }, seed)
const none = "~aaaaaaaaaaaa"

/** Why a run came out black, or was out of memory, when two others worked, and what would help. */
const told = (own: Workflow, other: (seed: number) => Workflow, more?: More) => {
  const others = [run(10, other(1)), run(11, other(2))]
  const trouble = troubleOf(run(20, own, more), others, more === undefined)
  return [whyTold(trouble.why)[0], ...Array.flatMap(trouble.fixes, ({ done, patch }) => [patch, done])]
}

const patched = (inputs: Inputs) => ({ "30": { inputs } })

layer(Layer.empty)("a row of a LoRA list", (it) => {
  const both = listed({ lora_1: ink, lora_2: glow })

  it.effect("is switched off when it worked without that", () =>
    Effect.sync(() => {
      const without = [
        (seed: number) => listed({ lora_1: ink, lora_2: glowOff }, seed),
        (seed: number) => listed({ lora_1: ink }, seed)
      ]
      for (const other of without) {
        const [black, large] = [told(both, (seed) => other(seed)), told(both, (seed) => other(seed), outOfMemory("3"))]
        assert.deepStrictEqual(black, ["Setting", patched({ lora_2: glowOff }), id(11)])
        assert.deepStrictEqual(large, ["Unclear", patched({ lora_2: glowOff }), id(11)])
      }
    })
  )

  it.effect("is switched on when it worked with that, but its lack takes no memory", () =>
    Effect.sync(() => {
      const less = listed({ lora_1: ink, lora_2: glowOff })
      const other = (seed: number) => listed({ lora_1: ink, lora_2: glow }, seed)
      assert.deepStrictEqual(
        told(less, (seed) => other(seed)),
        ["Setting", patched({ lora_2: glow }), id(11)]
      )
      assert.deepStrictEqual(
        told(less, (seed) => other(seed), outOfMemory("3")),
        ["NotSettings", {}, undefined]
      )
    })
  )

  it.effect("does something with either of its strengths", () =>
    Effect.sync(() => {
      const own = listed({ lora_1: ink, lora_2: inText })
      assert.deepStrictEqual(
        told(own, (seed) => listed({ lora_1: ink }, seed)),
        ["Setting", patched({ lora_2: { ...inText, on: false } }), id(11)]
      )
      const { why } = troubleOf(
        run(20, listed({ lora_1: ink, lora_2: { ...inText, strengthTwo: 0 } })),
        [run(10, listed({ lora_1: ink }))],
        true
      )
      assert.deepStrictEqual(whyTold(why), ["NotSettings"])
    })
  )

  it.effect("counts as absent when it is off", () =>
    Effect.sync(() => {
      const own = listed({ lora_1: ink, lora_2: glowOff })
      const alike = [listed({ lora_1: ink, lora_2: mistOff }), listed({ lora_1: ink })]
      for (const other of alike) {
        const { fixes, why } = troubleOf(run(20, own), [run(10, other)], true)
        assert.deepStrictEqual(why, { _tag: "NotSettings", like: id(10), isSameSeed: true, differences: [] })
        assert.deepStrictEqual(fixes, [{ _tag: "Again", patch: {}, done: id(10) }])
        // It is the same picture, so it isn't made again while another run makes it.
        assert.deepStrictEqual(offersOf(troubleOf(notLetIn(own), [run(30, other, begun)])), [])
      }
    })
  )
})

/** Where the time of a run went whose sampler took longer than usual. */
const slowness = (own: Workflow, other: (seed: number) => Workflow) => {
  const usual: ReadonlyArray<RunRecord.RunRecord> = Array.map([10, 11, 12], (second) =>
    run(second, other(second), timed({ "3": sampled(20, 120), "8": 300 }))
  )
  const slow = run(20, own, timed({ "3": sampled(20, 300), "8": 300 }))
  return Array.map(
    Option.getOrThrow(RunHistory.slow(RunHistory.make([...usual, slow]), slow.id)).reasons,
    ({ _tag: tag }) => tag
  )
}

layer(Layer.empty)("a LoRA that only one run had", (it) => {
  it.effect("is known by the file, where the other had none chosen", () =>
    Effect.sync(() => {
      const [with_, without] = [
        (seed: number) => loaded("glow.safetensors", seed),
        (seed: number) => loaded(none, seed)
      ]
      // What a record hides, no patch can choose.
      assert.deepStrictEqual(told(with_(2), without), ["Setting"])
      assert.deepStrictEqual(told(without(2), with_), ["Setting", patched({ lora_name: "glow.safetensors" }), id(11)])
      assert.deepStrictEqual(told(without(2), with_, outOfMemory("3")), ["NotSettings", {}, undefined])
    })
  )

  it.effect("may be why each step took longer, but not when the slow run did without it", () =>
    Effect.sync(() => {
      const pairs = [
        [(seed: number) => loaded("glow.safetensors", seed), (seed: number) => loaded(none, seed)],
        [
          (seed: number) => listed({ lora_1: ink, lora_2: glow }, seed),
          (seed: number) => listed({ lora_1: ink, lora_2: glowOff }, seed)
        ]
      ] as const
      assert.deepStrictEqual(
        Array.map(pairs, ([one, two]) => [slowness(one(2), two), slowness(two(2), one)]),
        Array.replicate([["Longer"], ["Busy"]], 2)
      )
    })
  )
})
