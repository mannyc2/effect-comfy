/**
 * Nodes made by class name alone, called (`Graph.unchecked`) or added
 * (`graph.node`), for a class without generated types.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Record } from "effect"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { titleOf } from "./canonical.ts"

const sentTo = (classType: string, workflow: ReturnType<typeof Graph.build>) =>
  Array.map(
    Array.filter(Record.values(workflow), ({ class_type }) => class_type === classType),
    ({ inputs }) => inputs
  )

describe("A node made by class name alone", () => {
  it("is sent what it is given: values, outputs, and a node of one output for that output", () => {
    const given = { strength: 0.5, note: undefined, tags: ["a", "b"] }
    const sent = [{ image: ["1", 0], latent: ["2", 0], strength: 0.5, tags: { __value__: ["a", "b"] } }]

    const added = Graph.build((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const latent = graph.add(Nodes.EmptyLatentImage, {})
      graph.node("MadeUp", { image: photo.IMAGE, latent, ...given })
    })
    assert.deepStrictEqual(sentTo("MadeUp", added), sent)

    const { IMAGE: image } = Nodes.LoadImage({ image: "cat.png" })
    const latent = Nodes.EmptyLatentImage()
    const { workflow } = Graph.compile({ made: Graph.unchecked("MadeUp", { image, latent, ...given }) })
    assert.deepStrictEqual(sentTo("MadeUp", workflow), sent)
  })

  it("needs no inputs, and gives its outputs by slot", () => {
    const { workflow } = Graph.compile({
      decoded: Nodes.VAEDecode({
        samples: Graph.unchecked("MadeUp").output(1),
        vae: Graph.unchecked("MadeUp").output(0)
      })
    })
    assert.deepStrictEqual(sentTo("MadeUp", workflow), [{}, {}])
    assert.deepStrictEqual(sentTo("VAEDecode", workflow), [{ samples: ["1", 1], vae: ["2", 0] }])
  })

  it("has its class for a title until it is given one", () => {
    const added = Graph.build((graph) => {
      graph.node("MadeUp", {})
      graph.node("MadeUp", {}, { title: "Mine" })
    })
    assert.deepStrictEqual(
      Array.map(Record.values(added), (node) => titleOf(node)),
      ["MadeUp", "Mine"]
    )

    const { workflow } = Graph.compile({
      plain: Graph.unchecked("MadeUp"),
      named: Graph.unchecked("MadeUp", {}, "Mine")
    })
    assert.deepStrictEqual(
      Array.map(Record.values(workflow), (node) => titleOf(node)),
      ["MadeUp", "Mine"]
    )
  })
})

// Never run: each line is checked by the compiler. A node of several outputs
// given whole would be sent as an object, and the node itself left out.
export const typed = (parsed: unknown, settings: Readonly<Record<string, unknown>>) => {
  const photo = Nodes.LoadImage({ image: "cat.png" })
  const made = Graph.unchecked("MadeUp", { parsed })
  // @ts-expect-error LoadImage gives a picture and a mask, so say which
  Graph.unchecked("MadeUp", { image: photo })
  // @ts-expect-error a node without types may have several outputs too
  Graph.unchecked("MadeUp", { image: made })
  // @ts-expect-error a node without an output gives nothing
  Graph.unchecked("MadeUp", { image: Nodes.SaveImage({ images: photo.IMAGE }) })
  return Graph.build((graph) => {
    const added = graph.add(Nodes.LoadImage, { image: "cat.png" })
    const untyped = graph.node("MadeUp", settings)
    graph.node("MadeUp", { parsed, image: photo.IMAGE, mask: added.MASK, other: untyped.output(0) })
    // @ts-expect-error LoadImage gives a picture and a mask, so say which
    graph.node("MadeUp", { image: added })
    // @ts-expect-error called or added
    graph.node("MadeUp", { image: photo })
    // @ts-expect-error a node without types may have several outputs too
    graph.node("MadeUp", { image: untyped })
  })
}
