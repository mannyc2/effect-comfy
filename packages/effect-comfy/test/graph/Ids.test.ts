/**
 * The ids of a workflow's nodes: numbers, their titles or their content, and
 * how code reads one to find a node's results.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Equal, Record, Result } from "effect"
import { Graph } from "../../src/graph/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { inputsOf, saved } from "./workflows.ts"

// A photo scaled three times alike, two of them under one title with a dot in it.
const scaled = (graph: Graph.Builder) => {
  const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
  graph.scope("pass", (scoped) => scoped.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 }))
  graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 }, { title: "Upscale.Image By" })
  graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 }, { title: "Upscale.Image By" })
}

const idsOf = (define: (graph: Graph.Builder) => void, options: Graph.BuildOptions) =>
  Record.keys(Graph.build(define, options))

const lastContentId = (define: (graph: Graph.Builder) => void) => Array.last(idsOf(define, { ids: "content" }))

// The ids of a workflow with four nodes of one class.
const idsOfFour = (options: Graph.BuildOptions) =>
  idsOf((graph) => void Array.makeBy(4, () => graph.node("LoadImage", { image: "b.png" })), options)

describe("The ids of a workflow", () => {
  it("can be titles with the scopes they are in, repeats numbered, and without the dots of an input's name", () => {
    const workflow = Graph.build((graph) => scaled(graph), { ids: "semantic" })
    assert.deepStrictEqual(Record.keys(workflow), [
      "Load Image",
      "pass/Upscale Image By",
      "Upscale_Image By",
      "Upscale_Image By_2"
    ])
    assert.deepStrictEqual(
      Array.map(Array.drop(inputsOf(workflow), 1), ({ image }) => image),
      [
        ["Load Image", 0],
        ["Load Image", 0],
        ["Load Image", 0]
      ]
    )
  })

  it("can be the nodes' content, so that one keeps its id whatever is added beside it", () => {
    const alone = Graph.build((graph) => scaled(graph), { ids: "content" })
    const beside = Graph.build(
      (graph) => {
        graph.add(Nodes.LoadImage, { image: "dog.png" })
        scaled(graph)
      },
      { ids: "content" }
    )
    assert.deepStrictEqual(
      Record.filter(beside, (_, id) => Record.has(alone, id)),
      alone
    )
    assert.strictEqual(Record.size(beside), Record.size(alone) + 1)
    const [photo = "", , titled = "", repeated] = Record.keys(alone)
    assert.match(photo, /^[0-9a-f]{8}$/)
    assert.strictEqual(repeated, `${titled}_2`)
    assert.deepStrictEqual(alone[titled]?.inputs["image"], [photo, 0])
  })

  it.each<
    readonly [what: string, one: (graph: Graph.Builder) => void, other: (graph: Graph.Builder) => void, same: boolean]
  >([
    [
      "stay the same in another order of its inputs",
      (graph) => void graph.node("Note", { a: 1, b: 2 }),
      (graph) => void graph.node("Note", { b: 2, a: 1 }),
      true
    ],
    [
      "change with an input",
      (graph) => void graph.node("Note", { a: 1 }),
      (graph) => void graph.node("Note", { a: 2 }),
      false
    ],
    [
      "change with a node it reads",
      (graph) => void graph.node("Note", { a: graph.node("Text", { text: "cat" }).output(0) }),
      (graph) => void graph.node("Note", { a: graph.node("Text", { text: "dog" }).output(0) }),
      false
    ]
  ])("that are a node's content %s", (_what, one, other, same) => {
    assert.strictEqual(Equal.equals(lastContentId(one), lastContentId(other)), same)
  })

  it("are each workflow's own, though a called node is in several", () => {
    const output = Nodes.SaveImage({ images: Nodes.LoadImage({ image: "cat.png" }).IMAGE })
    const alone = Graph.compile({ output })
    const after = Graph.compile({ first: Nodes.EmptyLatentImage(), output })
    assert.deepStrictEqual([alone.ids.output, after.ids.output], ["2", "3"])
    assert.deepStrictEqual(after.workflow["3"]?.inputs["images"], ["2", 0])
    assert.deepStrictEqual(Graph.compile({ output }, { ids: "semantic" }).ids, { output: "Save Image" })
    const [here, there] = Array.map(
      [{ output }, { first: Nodes.EmptyLatentImage(), output }],
      (nodes) => Graph.compile(nodes, { ids: "content" }).ids.output
    )
    assert.strictEqual(here, there)
  })

  it("are none that the workflow built onto has", () => {
    // The saved one has 3 to 9.
    assert.deepStrictEqual(
      Array.filter(idsOfFour({ onto: saved }), (id) => !Record.has(saved, id)),
      ["1", "2", "10", "11"]
    )
    const photo = Graph.build((graph) => graph.node("LoadImage", { image: "a.png" }), { ids: "semantic" })
    assert.deepStrictEqual(idsOfFour({ ids: "semantic", onto: photo }), [
      "LoadImage",
      "LoadImage_2",
      "LoadImage_3",
      "LoadImage_4",
      "LoadImage_5"
    ])
  })
})

describe("Graph.nodeId", () => {
  it("reads the id of a node, whether it has outputs or not, and of each of its outputs", () => {
    const { result } = Graph.buildWith((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const untyped = graph.node("ImageInvert", { image: photo.IMAGE })
      const output = graph.add(Nodes.SaveImage, { images: untyped.output(0) })
      return Array.map([photo, photo.MASK, untyped, untyped.output(0), output], (node) => Graph.nodeId(node))
    })
    assert.deepStrictEqual(result, ["1", "1", "2", "2", "3"])
  })

  it("fails for an output of a called node, which is in no one workflow", () => {
    const photo = Nodes.LoadImage({ image: "cat.png" })
    assert.deepStrictEqual(
      Result.flip(Result.try(() => Graph.nodeId(photo.IMAGE))),
      Result.succeed(new Graph.NoNodeId({ classType: "LoadImage" }))
    )
  })
})

// Never run: each line is checked by the compiler.
export const calledNodes = () => [
  // @ts-expect-error a called node has no id of its own
  Graph.nodeId(Nodes.LoadImage({ image: "cat.png" })),
  // @ts-expect-error one with an output does not either
  Graph.nodeId(Nodes.EmptyLatentImage())
]
