import { assert, describe, it } from "@effect/vitest"
import { Array, Option } from "effect"
import { heardOf, until } from "../../src/home/heard.ts"
import { Output } from "../../src/program/Output.ts"

const { Queued, Saved, Stepped, Took, Worked } = Output.cases
const run = { server: "here", prompt: "one" }
const node = (name: string) => ({ id: name, name, type: "IMAGE" })

const outputs: ReadonlyArray<Output> = [
  Queued.make({ ...run, at: 100, picture: "/boat.webp" }),
  Took.make({ ...run, at: 120, picture: "/boat.webp", kept: [] }),
  Worked.make({ ...run, at: 200, node: node("KSampler") }),
  Stepped.make({ at: 300, prompt: "one", step: 1, steps: 2 }),
  Stepped.make({ at: 500, prompt: "one", step: 2, steps: 2 }),
  Worked.make({ ...run, at: 600, node: node("SaveImage") }),
  Worked.make({ ...run, at: 700 }),
  Saved.make({ at: 800, path: "boat.png", href: "/boat.webp" })
]

describe("what a program hears of a run", () => {
  it("has each node from its start to that of the next", () => {
    const { file, lasts, nodes, queued } = heardOf(outputs)
    assert.deepStrictEqual(
      Array.map(nodes, ({ from, name, to }) => [name, from, to]),
      [
        ["KSampler", 200, 600],
        ["SaveImage", 600, 700]
      ]
    )
    assert.deepStrictEqual(queued, Option.some(100))
    assert.deepStrictEqual(file, Option.some({ at: 800, path: "boat.png", href: "/boat.webp" }))
    assert.strictEqual(lasts, 800)
  })

  it("is only what there was by a moment, with the node still at work", () => {
    const { file, lasts, nodes, steps } = until(heardOf(outputs), 400)
    assert.deepStrictEqual(
      Array.map(nodes, ({ from, name, to }) => [name, from, to]),
      [["KSampler", 200, 400]]
    )
    assert.deepStrictEqual(steps, [{ at: 300, step: 1, of: 2 }])
    assert.isTrue(Option.isNone(file))
    assert.strictEqual(lasts, 800)
  })

  it("is nothing for a program that ran nothing", () => {
    assert.deepStrictEqual(heardOf([]), {
      queued: Option.none(),
      nodes: [],
      steps: [],
      file: Option.none(),
      lasts: 0
    })
  })
})
