/** What `RunHistory` makes of runs that were asked for only some of the outputs of their workflow. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record } from "effect"
import { RunHistory } from "../../src/records/index.ts"
import { changed, type More, node, plainWith, run, sampled, timed, type Workflow } from "./pictures.ts"
import { fixTold, troubleOf, whyTold } from "./telling.ts"
import { lacking } from "./tries.ts"

/** Two pictures, each with a sampler of its own: that of "9" goes by the guidance `one`, and that of "29" by `two`. */
const twoWith = (one: number, two: number, seed = 2): Workflow => {
  const first = changed("3", { seed, cfg: one })
  return plainWith({
    ...first,
    "23": node("KSampler", { ...first["3"]?.inputs, seed: seed + 100, cfg: two }),
    "28": node("VAEDecode", { samples: ["23", 0], vae: ["4", 2] }),
    "29": node("SaveImage", { images: ["28", 0] })
  })
}

const parts = {
  "9": { "3": sampled(28, 200), "8": 300, "9": 100 },
  "29": { "23": sampled(28, 200), "28": 300, "29": 100 }
}

/** It was asked for one of the two pictures, and nothing of the other ran. */
const only = (output: "9" | "29"): More => ({
  ...timed(parts[output]),
  outputs: [output],
  cached: ["4", "5", "6", "7"]
})
const both: More = timed({ ...parts["9"], ...parts["29"] })

/** Why a run came out black when another one didn't, and what would help. */
const black = (own: Workflow, more: More, other: Workflow, otherMore: More) => {
  const { fixes, why } = troubleOf(run(20, own, more), [run(10, other, otherMore)], true)
  return [...whyTold(why), ...Array.map(fixes, (each) => fixTold(each))]
}

/** Three runs that show what is usual. */
const usual = (more: More) => Array.map([10, 11, 12], (second) => run(second, twoWith(6, 6, second), more))

/** Each node took four times as long. */
const slowly = (more: More): More => ({
  ...more,
  ...timed(Record.map(more.nodes ?? {}, (each) => ({ ...each, ms: each.ms * 4 })))
})

/** Whether a run took long, next to three others. */
const isSlow = (more: More, others: More) =>
  Option.isSome(RunHistory.slow(RunHistory.make([...usual(others), run(20, twoWith(6, 6), more)]), run(20, {}).id))

layer(Layer.empty)("a run that was asked for only some of its outputs", (it) => {
  it.effect("came out black for what it made, going by runs that made the same", () =>
    Effect.sync(() => {
      const strong = twoWith(6, 12)
      assert.deepStrictEqual(
        [
          // What it wasn't asked for differs too, but it didn't run.
          black(strong, only("9"), twoWith(6, 6), only("9")),
          black(twoWith(12, 12), only("9"), twoWith(6, 6), only("9")),
          // The other one never made this picture, also when the settings are the same.
          black(strong, only("29"), twoWith(6, 6), only("9")),
          black(strong, only("29"), strong, only("9")),
          black(strong, both, twoWith(6, 6), only("9")),
          // It made both.
          black(strong, only("29"), twoWith(6, 6), both),
          black(strong, both, twoWith(6, 6), both)
        ],
        [
          ["NotSettings", "again"],
          ["Setting", "3 cfg 12 to 6", "3 cfg 12 to 6"],
          ["Unknown"],
          ["Unknown"],
          ["Unknown"],
          ["Setting", "23 cfg 12 to 6", "23 cfg 12 to 6"],
          ["Setting", "23 cfg 12 to 6", "23 cfg 12 to 6"]
        ]
      )
    })
  )

  it.effect("came out black for a picture from the cache as well, and other runs only count when they made that", () =>
    Effect.sync(() => {
      const [strong, usually] = [twoWith(12, 6), twoWith(6, 6)]
      const shared = ["4", "5", "6", "7"]
      const hadFirst: More = { ...timed(parts["29"]), cached: [...shared, "3", "8", "9"] }
      const enlarged = {
        ...usually,
        "11": node("ImageUpscaleWithModel", { image: ["8", 0] }),
        "9": node("SaveImage", { images: ["11", 0] })
      }
      assert.deepStrictEqual(
        [
          black(strong, hadFirst, usually, both),
          // ComfyUI had it from an earlier run, and nobody asked for it.
          black(strong, both, usually, { ...hadFirst, outputs: ["29"] }),
          black(enlarged, both, usually, only("29")),
          // ComfyUI left it out.
          black(strong, both, usually, { ...timed(parts["29"]), cached: shared, ...lacking("3", "KSampler", "cfg") })
        ],
        [["Setting", "3 cfg 12 to 6", "3 cfg 12 to 6"], ["Unknown"], ["Unknown"], ["Unknown"]]
      )
    })
  )

  it.effect("is only slow next to runs that were asked for the same", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          isSlow(both, only("9")),
          isSlow(slowly(only("9")), only("29")),
          isSlow(slowly(only("9")), only("9")),
          isSlow(slowly(both), both)
        ],
        [false, false, true, true]
      )
    })
  )
})
