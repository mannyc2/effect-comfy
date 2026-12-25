import { assert, describe, it } from "@effect/vitest"
import { Array, Option, Schema, String } from "effect"
import { EditorWorkflow } from "../../packages/effect-comfy/src/workflow/index.ts"
import { linked, type Linked, tableOf } from "./Count.ts"

const decode = Schema.decodeUnknownOption(EditorWorkflow.EditorWorkflow)

// A node with these inputs and outputs, all of any type.
const node = (
  id: number,
  type: string,
  takes: ReadonlyArray<string> = [],
  gives: ReadonlyArray<string> = [],
  more: { readonly widgets_values?: ReadonlyArray<string>; readonly mode?: number } = {}
) => ({
  id,
  type,
  inputs: Array.map(takes, (name) => ({ name, type: "*" })),
  outputs: Array.map(gives, (name) => ({ name, type: "*" })),
  ...more
})

// A link from an output to an input, each a node and a slot.
type Line = `${number}:${number} -> ${number}:${number}`

const endsOf = (line: Line): ReadonlyArray<number> =>
  Array.map(String.split(line, /:| -> /), (part) => Number.parseInt(part, 10))

// The nodes and links of a graph. An input names the link that ends at it, as
// the editor saves it, and the links are numbered from 1.
const nodesOf = (nodes: ReadonlyArray<ReturnType<typeof node>>, lines: ReadonlyArray<Line>) =>
  Array.map(nodes, (each) => ({
    ...each,
    inputs: Array.map(each.inputs, (input, slot) => ({
      ...input,
      link: Option.getOrNull(
        Option.map(
          Array.findFirstIndex(lines, (line) => String.endsWith(line, ` ${each.id}:${slot}`)),
          (index) => index + 1
        )
      )
    }))
  }))

const graph = (
  nodes: ReadonlyArray<ReturnType<typeof node>>,
  lines: ReadonlyArray<Line>,
  subgraphs: ReadonlyArray<object> = []
) => ({
  nodes: nodesOf(nodes, lines),
  links: Array.map(lines, (line, index) => [index + 1, ...endsOf(line), "*"]),
  definitions: { subgraphs }
})

const found = (workflow: object) =>
  Option.match(decode(workflow), { onNone: () => assert.fail("not a workflow"), onSome: (read) => linked(read) })

const linkedIn = (workflow: object) => [
  ...Option.getOrElse(found(workflow), () => assert.fail("could not be converted"))
]

const decodes: Linked = ["KSampler", 0, "VAEDecode", "samples"]

// A subgraph with one input and one output, each at the second place of two.
const part = (id: string, nodes: ReadonlyArray<ReturnType<typeof node>>, lines: ReadonlyArray<Line>) => ({
  id,
  name: id,
  inputs: [
    { name: "seed", type: "*" },
    { name: "it", type: "*" }
  ],
  outputs: [
    { name: "extra", type: "*" },
    { name: "made", type: "*" }
  ],
  nodes: nodesOf(nodes, lines),
  links: Array.map(lines, (line, index) => {
    const [origin_id, origin_slot, target_id, target_slot] = endsOf(line)
    return { id: index + 1, origin_id, origin_slot, target_id, target_slot, type: "*" }
  })
})

describe("linked", () => {
  it("names the output and the input of each link, also of nodes that are switched off", () => {
    const nodes = [
      node(1, "CheckpointLoaderSimple", [], ["MODEL", "CLIP"]),
      node(2, "KSampler", ["model", "positive"], [], { mode: 2 }),
      node(3, "CLIPTextEncode", ["clip"], ["CONDITIONING"], { mode: 4 })
    ]
    const lines: ReadonlyArray<Line> = ["1:0 -> 2:0", "1:1 -> 3:0", "3:0 -> 2:1"]
    assert.sameDeepMembers(linkedIn(graph(nodes, lines)), [
      ["CheckpointLoaderSimple", 0, "KSampler", "model"],
      ["CheckpointLoaderSimple", 1, "CLIPTextEncode", "clip"],
      ["CLIPTextEncode", 0, "KSampler", "positive"]
    ])
  })

  it("takes the copies of an input that grows for one, and no link that its input no longer names", () => {
    const nodes = [node(1, "LoadImage"), node(2, "Batch", ["images.image0", "images.image1"]), node(3, "Gone")]
    const { links, ...rest } = graph(nodes, ["1:0 -> 2:0", "1:0 -> 2:1"])
    const joins: Linked = ["LoadImage", 0, "Batch", "images.image0"]
    assert.deepStrictEqual(linkedIn({ ...rest, links: [...links, [9, 3, 0, 2, 0, "*"]] }), [joins, joins])
  })

  it("follows a link through the nodes that only pass it on", () => {
    const ends = [node(1, "KSampler"), node(9, "VAEDecode", ["samples"])]
    const reroutes = [node(2, "Reroute", [""]), node(3, "Reroute (rgthree)", [""])]
    const chain: ReadonlyArray<Line> = ["1:0 -> 2:0", "2:0 -> 3:0", "3:0 -> 9:0"]
    assert.deepStrictEqual(linkedIn(graph([...ends, ...reroutes], chain)), [decodes])
    const named = (name: string) =>
      graph(
        [
          ...ends,
          node(4, "SetNode", ["LATENT"], [], { widgets_values: ["latent"] }),
          node(5, "GetNode", [], [], { widgets_values: [name] }),
          node(6, "SaveLatent", ["samples"])
        ],
        ["1:0 -> 4:0", "5:0 -> 9:0", "1:0 -> 6:0"]
      )
    const saves: Linked = ["KSampler", 0, "SaveLatent", "samples"]
    assert.sameDeepMembers(linkedIn(named("latent")), [decodes, saves])
    // One that leads nowhere costs its own link alone.
    assert.deepStrictEqual(linkedIn(named("other")), [saves])
  })

  it("follows a link into and out of a subgraph, by the names of its inputs and outputs", () => {
    const decoding = part(
      "decoding",
      [node(1, "VAEDecode", ["samples"], ["IMAGE"]), node(2, "ImageScale", ["image"], ["IMAGE"])],
      ["-10:1 -> 1:0", "1:0 -> 2:0", "2:0 -> -20:1"]
    )
    // The node lacks the subgraph's first input, and its only link is not that one's.
    const nodes = [
      node(1, "KSampler"),
      node(2, decoding.id, ["it"], ["extra", "made"]),
      node(3, "SaveImage", ["images"])
    ]
    const lines: ReadonlyArray<Line> = ["1:0 -> 2:0", "2:1 -> 3:0"]
    assert.sameDeepMembers(linkedIn(graph(nodes, lines, [decoding])), [
      decodes,
      ["VAEDecode", 0, "ImageScale", "image"],
      ["ImageScale", 0, "SaveImage", "images"]
    ])
  })

  it("keeps the places of a subgraph apart that only passes a link on", () => {
    const passing = part("passing", [], ["-10:1 -> -20:1"])
    const nodes = [
      node(1, "KSampler"),
      node(2, "LoadImage"),
      node(3, passing.id, ["seed", "it"], ["extra", "made"]),
      node(4, passing.id, ["seed", "it"], ["extra", "made"]),
      node(5, "VAEDecode", ["samples"]),
      node(6, "SaveImage", ["images"])
    ]
    const lines: ReadonlyArray<Line> = ["1:0 -> 3:1", "2:0 -> 4:1", "3:1 -> 5:0", "4:1 -> 6:0"]
    assert.sameDeepMembers(linkedIn(graph(nodes, lines, [passing])), [decodes, ["LoadImage", 0, "SaveImage", "images"]])
  })

  it("leaves out links from what only the editor has", () => {
    const nodes = [
      node(1, "PrimitiveNode", [], ["INT"], { widgets_values: ["7"] }),
      node(2, "easy getNode", [], ["*"]),
      node(3, "KSampler", ["seed", "model"])
    ]
    const lines: ReadonlyArray<Line> = ["1:0 -> 3:0", "2:0 -> 3:1"]
    assert.deepStrictEqual(linkedIn(graph(nodes, lines)), [])
  })

  it("gives nothing for a workflow that can't be converted", () => {
    assert.isTrue(Option.isNone(found(graph([node(1, "workflow>mine")], []))))
  })

  it("reads classes that the converter works out values for, as Load3D's picture", () => {
    const nodes = [node(1, "Load3D", ["image"], ["IMAGE"]), node(2, "SaveImage", ["images"])]
    const lines: ReadonlyArray<Line> = ["1:0 -> 2:0"]
    assert.deepStrictEqual(linkedIn(graph(nodes, lines)), [["Load3D", 0, "SaveImage", "images"]])
  })
})

describe("tableOf", () => {
  it("counts the sources that link an output to an input, and leaves out what only one does", () => {
    const upscales: Linked = ["KSampler", 0, "LatentUpscale", "samples"]
    const saves: Linked = ["VAEDecode", 0, "SaveImage", "images"]
    const habit: Linked = ["VAEDecode", 0, "MyNode", "images"]
    const [positive, negative]: ReadonlyArray<Linked> = [
      ["CLIPTextEncode", 0, "KSampler", "positive"],
      ["CLIPTextEncode", 0, "KSampler", "negative"]
    ]
    assert.isDefined(positive)
    assert.isDefined(negative)
    const table = tableOf([
      [upscales, decodes, decodes, positive, negative],
      [decodes, saves, habit, habit, positive],
      [saves, decodes, upscales, positive, negative],
      []
    ])
    assert.deepStrictEqual(table, {
      CLIPTextEncode: { 0: { KSampler: { negative: 2, positive: 3 } } },
      KSampler: { 0: { LatentUpscale: { samples: 2 }, VAEDecode: { samples: 3 } } },
      VAEDecode: { 0: { SaveImage: { images: 2 } } }
    })
    assert.deepStrictEqual(tableOf([[habit]]), {})
  })
})
