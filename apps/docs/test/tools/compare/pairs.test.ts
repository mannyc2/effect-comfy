import { Array, Option } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { asked, namesIn, pairsOf, renamed, telling } from "../../../src/tools/compare/pairs.ts"
import { settled } from "../../../src/tools/compare/settled.ts"
import { quick, slow } from "./workflows.ts"

const [a, b] = [settled(slow).workflow, quick]
const pairs = pairsOf(a, b, {})
const pairOf = (classType: string) =>
  Option.getOrThrow(Array.findFirst(pairs, (pair) => pair.classType === classType && pair.whose === "both"))
const only = (whose: "a" | "b") =>
  Array.map(
    Array.filter(pairs, (pair) => pair.whose === whose),
    ({ classType }) => classType
  )

describe("pairsOf", () => {
  it("finds what only one of the two has", () => {
    expect(only("a")).toEqual(["CLIPTextEncode"])
    expect(only("b")).toEqual(["ConditioningZeroOut", "LoraLoaderModelOnly"])
  })

  it("says how a node is set otherwise, and not that its wires come from what the other lacks", () => {
    expect(telling(pairOf("KSampler"))).toEqual([{ key: "steps", a: 50, b: 2, about: "set" }])
    expect(asked(pairOf("KSampler"))).toEqual([{ key: "seed", a: 1, b: 2, about: "asked" }])
  })

  it("pairs a positive prompt with the prompt that is there in the other", () => {
    expect(pairOf("CLIPTextEncode")).toMatchObject({ a: "3", b: "22", unlike: [] })
  })

  it("knows what is there in place of what", () => {
    const negative = Array.findFirst(pairs, ({ a: id }) => id === "4")
    const zero = Array.findFirst(pairs, ({ b: id }) => id === "23")
    expect(Option.map(negative, ({ instead }) => instead)).toEqual(Option.map(zero, ({ id }) => id))
    expect(Option.map(zero, ({ instead }) => instead)).toEqual(Option.map(negative, ({ id }) => id))
  })

  it("tells of a wire that comes from another node that both have", () => {
    const [encode, sampler] = [b["22"], b["26"]]
    expect(encode !== undefined && sampler !== undefined).toBe(true)
    const rewired = { ...b, "26": { class_type: "KSampler", inputs: { ...sampler?.inputs, negative: ["22", 0] } } }
    const one = pairsOf(b, rewired, {})
    // What the first had in between leads nowhere now, and the sampler reads the prompt itself.
    const changed = Array.filter(one, ({ unlike }) => unlike.length > 0)
    expect(Array.map(changed, ({ unlike }) => unlike)).toEqual([
      [{ key: "negative", a: ["23", 0], b: ["22", 0], about: "wired" }]
    ])
  })

  it("tells of a value that a wire takes the place of", () => {
    const wired = {
      ...b,
      "24": { class_type: "EmptyLatentImage", inputs: { width: ["30", 0], height: 1024 } },
      "30": { class_type: "GetImageSize", inputs: {} }
    }
    const latent = Array.findFirst(pairsOf(b, wired, {}), ({ classType }) => classType === "EmptyLatentImage")
    expect(Option.map(latent, ({ unlike }) => unlike)).toEqual(
      Option.some([{ key: "width", a: 1024, b: ["30", 0], about: "wired" }])
    )
  })
})

describe("renamed", () => {
  it("gives both workflows the same names for the same nodes", () => {
    const [one, other] = [renamed(a, namesIn(pairs, "a")), renamed(b, namesIn(pairs, "b"))]
    const { id } = pairOf("VAEDecode")
    expect(one[id]).toEqual(other[id])
  })
})
