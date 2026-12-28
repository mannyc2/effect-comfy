import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"

import { Output } from "../../src/program/Output.ts"
import { shownAt } from "../../src/program/turns.ts"
import { atWork, lanesOf } from "../../src/program/works.ts"

const { Cut, Ended, Joined, Stepped, Took, Worked } = Output.cases
const near = "127.0.0.1:8188"
const far = "127.0.0.1:8189"

const nodes = {
  "4": { id: "4", name: "CheckpointLoaderSimple", type: "MODEL" },
  "3": { id: "3", name: "KSampler", type: "LATENT" },
  "8": { id: "8", name: "VAEDecode", type: "IMAGE" }
}
const work = (at: number, node?: keyof typeof nodes, server = near, prompt = "one") =>
  Worked.make({ at, server, prompt, ...(node !== undefined && { node: nodes[node] }) })
const block = (from: number, to: number, id: keyof typeof nodes, prompt = "one") => ({ from, to, prompt, ...nodes[id] })

describe("lanesOf", () => {
  const run = [work(10, "4"), work(40, "3"), work(90, "8"), work(100), Ended.make({ at: 110 })]

  it("has each node at work until the next one is", () => {
    assert.deepStrictEqual(lanesOf(run, 500), [
      { server: near, outages: [], blocks: [block(10, 40, "4"), block(40, 90, "3"), block(90, 100, "8")] }
    ])
  })

  it("goes as far as the moment that is looked at", () => {
    assert.deepStrictEqual(lanesOf(run, 60)[0]?.blocks, [block(10, 40, "4"), block(40, 60, "3")])
    assert.deepStrictEqual(atWork(lanesOf(run, 60), 60), ["KSampler"])
    assert.deepStrictEqual(atWork(lanesOf(run, 105), 105), [])
  })

  it("has a lane for each server, and none runs into another's", () => {
    const both = [work(10, "4"), work(20, "4", far, "two"), work(30, "3"), work(50, "3", far, "two")]
    assert.deepStrictEqual(lanesOf(both, 70), [
      { server: near, outages: [], blocks: [block(10, 30, "4"), block(30, 70, "3")] },
      { server: far, outages: [], blocks: [block(20, 50, "4", "two"), block(50, 70, "3", "two")] }
    ])
  })

  it("says for how long a server couldn't be reached, whether or not it came back", () => {
    const cut = [work(10, "4"), Cut.make({ at: 20, server: near }), Joined.make({ at: 50, server: near })]
    assert.deepStrictEqual(lanesOf(cut, 100)[0]?.outages, [{ from: 20, to: 50 }])
    assert.deepStrictEqual(lanesOf(cut, 30)[0]?.outages, [{ from: 20, to: 30 }])
    const gone = [Cut.make({ at: 0, server: far }), Ended.make({ at: 80 })]
    assert.deepStrictEqual(lanesOf(gone, 100), [{ server: far, blocks: [], outages: [{ from: 0, to: 80 }] }])
  })

  it("ends what a server was at when it ends itself, and not when only the way to it is cut", () => {
    const cut = { at: 20, server: near }
    const back = [Joined.make({ at: 50, server: near }), work(60, "4", near, "two"), work(70, undefined, near, "two")]
    const [restarted] = lanesOf([work(10, "4"), Cut.make({ ...cut, restarts: true }), ...back], 100)
    assert.deepStrictEqual(restarted?.outages, [{ from: 20, to: 50, restarts: true }])
    assert.deepStrictEqual(restarted?.blocks, [block(10, 20, "4"), block(60, 70, "4", "two")])
    const [reached] = lanesOf([work(10, "4"), Cut.make(cut), ...back], 100)
    assert.deepStrictEqual(reached?.blocks, [block(10, 60, "4"), block(60, 70, "4", "two")])
  })
})

const take = (at: number, prompt: string, kept: ReadonlyArray<string> = []) =>
  Took.make({ at, server: near, prompt, picture: `/pictures/${prompt}.webp`, kept })
const step = (at: number, value: number) => Stepped.make({ at, prompt: "one", step: value, steps: 4 })

describe("shownAt", () => {
  const run = [take(5, "one", ["7"]), work(10, "4"), work(40, "3"), step(50, 1), step(60, 2), work(90, "8"), work(100)]

  it("is nothing before a ComfyUI has a prompt", () => {
    assert.isTrue(Option.isNone(shownAt(run, 4)))
  })

  it("says what is done, what runs, and how far that is", () => {
    const { picture, turn } = Option.getOrThrow(shownAt(run, 60))
    assert.strictEqual(picture, "/pictures/one.webp")
    assert.deepStrictEqual(turn?.done, ["7", "4"])
    assert.deepStrictEqual(turn?.now, { node: "3", step: 2, steps: 4, share: 0.5, lasts: 0 })
    assert.strictEqual(turn?.picture, 0.47)
  })

  it("keeps the picture as far as it came for the nodes after the sampler", () => {
    const { turn } = Option.getOrThrow(shownAt(run, 95))
    assert.deepStrictEqual(turn?.now, { node: "8", step: 0, steps: 0, share: 0, lasts: 0 })
    assert.strictEqual(turn?.picture, 0.47)
  })

  it("has no node at work after the end of a run that someone stopped", () => {
    const stopped = [...run.slice(0, 5), Ended.make({ at: 70 })]
    assert.isDefined(Option.getOrThrow(shownAt(stopped, 65)).turn)
    assert.isTrue(Option.isNone(shownAt(stopped, 80)))
  })

  it("has only the picture when the prompt is done, and goes on to the next", () => {
    assert.deepStrictEqual(Option.getOrThrow(shownAt(run, 100)), { turn: undefined, picture: "/pictures/one.webp" })
    const next = [...run, take(200, "two"), work(210, "4", near, "two")]
    assert.deepStrictEqual(Option.getOrThrow(shownAt(next, 220)).turn?.done, [])
    assert.strictEqual(Option.getOrThrow(shownAt(next, 220)).picture, "/pictures/two.webp")
  })
})
