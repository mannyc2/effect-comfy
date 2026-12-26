/** The nodes inside a subgraph, which run in the place of the node that stands for it. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record } from "effect"
import { classOf } from "../../classes.ts"
import { type From, type Node, outside, samples, sent, socket, subgraph, widget, workflowOf } from "./graphs.ts"

const load: Node = { type: "LoadImage", outputs: ["IMAGE"], values: ["cat.png", "image"] }
const save = (from: From, prefix: string): Node => ({
  type: "SaveImage",
  inputs: { images: socket("IMAGE", from) },
  values: [prefix]
})
const scale = (from: From, by: number): Node => ({
  type: "ImageScaleBy",
  inputs: { image: socket("IMAGE", from) },
  outputs: ["IMAGE"],
  values: ["area", by, false]
})
// A node of the subgraph `type`, which takes an image and gives one.
const instance = (type: string, from: From): Node => ({
  type,
  inputs: { image: socket("IMAGE", from) },
  outputs: ["IMAGE"]
})

const loaded = { image: "cat.png" }
const scaled = (image: string, by: number) => ({
  image: [image, 0],
  upscale_method: "area",
  scale_by: by,
  sharpen: false
})
const savedAs = (image: string, prefix: string) => ({ images: [image, 0], filename_prefix: prefix })

describe("An input of a subgraph", () => {
  // The editor leaves a widget that is no socket out of the instance's inputs:
  // by their places, `scale` would read the image's link.
  it.effect("is matched by its name to those that the instance lists", () =>
    Effect.gen(function* () {
      const scaling = subgraph(
        "scale",
        { scale: "FLOAT", image: "IMAGE" },
        { IMAGE: ["IMAGE", [4, 0]] },
        {
          4: {
            ...scale([outside, 1], 2),
            inputs: { image: socket("IMAGE", [outside, 1]), scale_by: widget("FLOAT", [outside, 0]) }
          }
        }
      )
      const api = yield* sent(
        workflowOf({ 1: load, 2: { ...instance("scale", [1, 0]), values: [3] }, 3: save([2, 0], "big") }, [scaling])
      )
      assert.deepStrictEqual(api, { "1": loaded, "2:4": scaled("1", 3), "3": savedAs("2:4", "big") })
    })
  )

  // `width` feeds a widget, which the instance shows, and a socket. `text` feeds a prompt.
  const size = subgraph(
    "size",
    { width: "INT", text: "STRING" },
    {},
    {
      2: { type: "EmptyLatentImage", inputs: { width: widget("INT", [outside, 0]) }, values: [640, 480, 1] },
      3: { type: "Any", inputs: { source: socket("*", [outside, 0]) } },
      4: { type: "CLIPTextEncode", inputs: { text: widget("STRING", [outside, 1]) }, values: ["a {cat|dog}"] }
    }
  )
  const outer = subgraph(
    "outer",
    { width: "INT" },
    {},
    {
      5: {
        type: "size",
        inputs: { width: widget("INT", [outside, 0]), text: widget("STRING") },
        values: [800, "a {big|small} dog"]
      }
    }
  )

  // The editor sends the value without the rewrites it makes to a widget's own,
  // such as picking one of {cat|dog}.
  it.effect.each<readonly [value: string, node: Node, inside: string, width: number, text: string]>([
    [
      "the value saved on the instance",
      { type: "size", values: [1024, "a {red|blue} hat"] },
      "1",
      1024,
      "a {red|blue} hat"
    ],
    ["the inner widget's when it saved none", { type: "size", values: [] }, "1", 640, "a {cat|dog}"],
    ["that of the instance inside it", { type: "outer", values: [] }, "1:5", 800, "a {big|small} dog"]
  ])("sends all it feeds, as it is, %s", ([, node, inside, width, text]) =>
    Effect.gen(function* () {
      const specs = { ...(yield* samples), Any: yield* classOf("Any", { source: ["*"] }) }
      assert.deepStrictEqual(yield* sent(workflowOf({ 1: node }, [size, outer]), specs), {
        [`${inside}:2`]: { width, height: 480, batch_size: 1 },
        [`${inside}:3`]: { source: width },
        [`${inside}:4`]: { text }
      })
    })
  )
})

// A subgraph that passes on what its node `last` makes of the image.
const passing = (last: number, inner: ReadonlyArray<readonly [id: number, node: Node]>) =>
  subgraph("a", { image: "IMAGE" }, { IMAGE: ["IMAGE", [last, 0]] }, inner)

// As the editor does when it opens a file. Templates in ComfyUI's gallery have such ids.
describe("An id that is taken", () => {
  it.effect("inside a subgraph gives way to one after last_node_id", () =>
    Effect.gen(function* () {
      // "a" has the id of the root's node 2, and "b" the one that "a" keeps.
      const workflow = workflowOf(
        { 1: load, 2: instance("a", [1, 0]), 3: instance("b", [2, 0]), 9: save([3, 0], "out") },
        [
          subgraph(
            "a",
            { image: "IMAGE" },
            { IMAGE: ["IMAGE", [2, 0]] },
            { 7: scale([outside, 0], 2), 2: scale([7, 0], 3) }
          ),
          subgraph("b", { image: "IMAGE" }, { IMAGE: ["IMAGE", [7, 0]] }, { 7: scale([outside, 0], 4) })
        ]
      )
      assert.deepStrictEqual(yield* sent({ ...workflow, version: 0.4, last_node_id: 9 }), {
        "1": loaded,
        "2:7": scaled("1", 2),
        "2:10": scaled("2:7", 3),
        "3:11": scaled("2:10", 4),
        "9": savedAs("3:11", "out")
      })
    })
  )

  it.effect("is the first's of two nodes or two definitions, and a version 1 file counts from state.lastNodeId", () =>
    Effect.gen(function* () {
      const workflow = workflowOf({ 1: load, 2: instance("a", [1, 0]), 9: save([2, 0], "out") }, [
        passing(2, [
          [2, scale([outside, 0], 3)],
          [2, scale([outside, 0], 5)]
        ]),
        passing(8, [[8, scale([outside, 0], 6)]])
      ])
      assert.deepStrictEqual(yield* sent({ ...workflow, version: 1, state: { lastNodeId: 20 } }), {
        "1": loaded,
        "2:21": scaled("1", 3),
        "9": savedAs("2:21", "out")
      })
    })
  )

  it.effect("in the root graph gives way to the first that is free, and links go with the node", () =>
    Effect.gen(function* () {
      const workflow = workflowOf([
        [1, load],
        [3, save([1, 0], "first")],
        [3, { type: "SaveImage", inputs: { images: socket("IMAGE") }, values: ["again"] }],
        [4, scale([1, 0], 3)],
        [9, save([4, 0], "end")]
      ])
      assert.deepStrictEqual(yield* sent({ ...workflow, version: 0.4, last_node_id: 2 }), {
        "1": loaded,
        "3": savedAs("1", "first"),
        // The second node 3 takes 4, so node 4 becomes 5.
        "4": { filename_prefix: "again" },
        "5": scaled("1", 3),
        "9": savedAs("5", "end")
      })
    })
  )

  it.effect("in the root graph gives way to one that no subgraph has, after the last that the file counts", () =>
    Effect.gen(function* () {
      const workflow = workflowOf(
        [
          [1, load],
          [6, save([1, 0], "first")],
          [6, save([1, 0], "again")],
          [9, instance("a", [1, 0])]
        ],
        [subgraph("a", { image: "IMAGE" }, { IMAGE: ["IMAGE", [7, 0]] }, { 7: scale([outside, 0], 3) })]
      )
      const api = yield* sent({ ...workflow, version: 0.4, last_node_id: 2 })
      assert.deepStrictEqual(Record.keys(api), ["1", "6", "8", "9:7"])
    })
  )

  it.effect("of a link is the first's, and an input that names it for another is not linked", () =>
    Effect.gen(function* () {
      const workflow = workflowOf({ 1: load, 2: load, 8: save([2, 0], "other"), 9: save([1, 0], "out") })
      const api = yield* sent({
        ...workflow,
        nodes: Array.map(workflow.nodes, (node) => ({
          ...node,
          inputs: Array.map(node.inputs, (input) => ({ ...input, link: 1 }))
        })),
        links: [
          [1, 1, 0, 9, 0, "IMAGE"],
          [1, 2, 0, 8, 0, "IMAGE"]
        ]
      })
      assert.deepStrictEqual([api["8"], api["9"]], [{ filename_prefix: "other" }, savedAs("1", "out")])
    })
  )
})
