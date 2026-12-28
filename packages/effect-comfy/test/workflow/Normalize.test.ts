/**
 * What the editor makes of a file as it opens it. The files here are small ones
 * like those that ComfyUI 0.48's editor (ComfyUI_frontend 1.61.13) opened, and
 * what each should give is what it made of them.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, pipe, Record, Schema, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"

const specsOf = (info: unknown) =>
  Effect.orDie(
    Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(info), (decoded) => NodeSpec.fromObjectInfo(decoded))
  )

const specs = specsOf({
  ...Samples.objectInfo,
  // Its scale is an ImageScaleBy's, but for the step.
  ScaleRoughly: {
    name: "ScaleRoughly",
    input: { required: { image: ["IMAGE"], scale_by: ["FLOAT", { min: 0.01, max: 8, step: 0.5 }] } },
    output: ["IMAGE"]
  }
})

/** The workflow in this file, normalized with these classes. To do so again must change nothing. */
const open = Effect.fnUntraced(function* (file: unknown, classes: typeof specs = specs) {
  const known = yield* classes
  const opened = yield* EditorWorkflow.normalize(yield* EditorWorkflow.decode(file), known)
  assert.deepStrictEqual(yield* EditorWorkflow.normalize(opened, known), opened)
  return opened
})

/** What each node of a subgraph shows, and what each ImageScaleBy multiplies by in the prompt. */
const values = Effect.fnUntraced(function* (file: unknown) {
  const editor = yield* EditorWorkflow.decode(file)
  const classes = yield* specs
  const widgets = pipe(yield* EditorWorkflow.widgets(editor, classes), Record.remove("1"), Record.remove("9"))
  const prompt = yield* EditorWorkflow.toApi(editor, classes)
  return {
    shown: Record.map(widgets, (each) => Array.map(each, ({ name, value }) => [name, Option.getOrNull(value)])),
    sent: Record.map(
      Record.filter(prompt, ({ class_type }) => class_type === "ImageScaleBy"),
      ({ inputs }) => inputs["scale_by"]
    )
  }
})

type Graph = Pick<EditorWorkflow.EditorWorkflow, "nodes" | "links">

/** The links in a graph's list, by id. */
const listed = ({ links = [] }: Pick<Graph, "links">) =>
  Record.fromEntries(
    Array.map(links, (each) =>
      "origin_id" in each
        ? [`${each.id}`, `${each.origin_id}.${each.origin_slot} > ${each.target_id}.${each.target_slot}`]
        : [`${each[0]}`, `${each[1]}.${each[2]} > ${each[3]}.${each[4]}`]
    )
  )

/** The inputs of each node, with the link that each names. */
const named = ({ nodes }: Pick<Graph, "nodes">) =>
  Record.fromEntries(
    Array.map(nodes, ({ id, inputs = [] }) => [`${id}`, Array.map(inputs, ({ link: from, name }) => [name, from])])
  )

const idsIn = ({ nodes }: Pick<Graph, "nodes">) => Array.map(nodes, ({ id }) => id)

/** The subgraph of this id. */
const definition = ({ definitions }: EditorWorkflow.EditorWorkflow, id: string) =>
  Effect.orDie(Effect.fromOption(Array.findFirst(definitions?.subgraphs ?? [], (each) => each.id === id)))

/** An output or an input of a node: the node's id and the number of the slot. */
type End = readonly [node: number, slot: number]

const link = (id: number, [origin_id, origin_slot]: End, [target_id, target_slot]: End) => ({
  id,
  type: "*",
  origin_id,
  origin_slot,
  target_id,
  target_slot
})

const socket = (name: string, from: number | null = null) => ({ name, type: "IMAGE", link: from })
const field = (name: string, from: number | null = null) => ({ name, type: "FLOAT", widget: { name }, link: from })
const image = { name: "IMAGE", type: "IMAGE" }

/** A node that scales a picture `by`, whose inputs name these links. */
const scale = (id: number, by: number, from: number, byFrom: number | null = null) => ({
  id,
  type: "ImageScaleBy",
  inputs: [socket("image", from), field("scale_by", byFrom)],
  outputs: [image],
  widgets_values: ["area", by, false]
})

/** A subgraph, "twice", that scales a picture by 7 (node 41) and then by 8 (node 42). */
const twice = {
  id: "twice",
  inputs: [socket("image")],
  outputs: [image],
  nodes: [scale(41, 7, 1), scale(42, 8, 2)],
  links: [link(1, [-10, 0], [41, 0]), link(2, [41, 0], [42, 0]), link(3, [42, 0], [-20, 0])]
}

/** The same with an input, "amount", for what the first of them scales by. */
const byAmount = {
  ...twice,
  inputs: [socket("image"), { name: "amount", type: "FLOAT" }],
  nodes: [scale(41, 7, 1, 4), scale(42, 8, 2)],
  links: [...twice.links, link(4, [-10, 1], [41, 1])]
}

/** The same with a PrimitiveNode (51), which has 5 for both of them. */
const byPrimitive = (primitive: object = { title: "How much" }) => ({
  ...twice,
  nodes: [
    scale(41, 7, 1, 4),
    scale(42, 8, 2, 5),
    {
      id: 51,
      type: "PrimitiveNode",
      outputs: [{ name: "FLOAT", type: "FLOAT" }],
      widgets_values: [5, "fixed"],
      ...primitive
    }
  ],
  links: [...twice.links, link(4, [51, 0], [41, 1]), link(5, [51, 0], [42, 1])]
})

/** A picture that goes through nodes of "twice", or of other subgraphs, one after the other. */
const through = (
  nodes: ReadonlyArray<{ readonly id: number } & Readonly<Record<string, unknown>>>,
  ...subgraphs: ReadonlyArray<object>
) => {
  const ids = Array.map(nodes, ({ id }) => id)
  return {
    last_node_id: 60,
    nodes: [
      { id: 1, type: "LoadImage", outputs: [image], widgets_values: ["cat.png", "image"] },
      ...Array.map(nodes, (node, index) => ({
        type: "twice",
        inputs: [socket("image", index + 1)],
        outputs: [image],
        ...node
      })),
      { id: 9, type: "SaveImage", inputs: [socket("images", nodes.length + 1)], widgets_values: ["out"] }
    ],
    links: Array.map(Array.zip([1, ...ids], [...ids, 9]), ([from, to], index) => link(index + 1, [from, 0], [to, 0])),
    definitions: { subgraphs }
  }
}

/** A node with the list of widgets that an older editor kept on it, and their values. */
const listing = (id: number, entries: unknown, widgets_values?: ReadonlyArray<unknown>) => ({
  id,
  properties: { proxyWidgets: entries },
  ...(widgets_values === undefined ? {} : { widgets_values })
})

/** The pictures of a node in it that a subgraph's node shows. */
const pictures = (id: string) => [{ name: "picture", sourceNodeId: id, sourcePreviewName: "picture" }]

/**
 * The inputs of a node of a subgraph that another link ends at too, at the input
 * of this number, and where that link ends once it is open.
 */
const fedAt = Effect.fnUntraced(function* (node: object, subgraph: object, slot: number) {
  const file = through([{ id: 2, ...node }], subgraph)
  const opened = yield* open({
    ...file,
    nodes: [...file.nodes, { id: 6, type: "Amount", outputs: [{ name: "FLOAT", type: "FLOAT" }] }],
    links: [...file.links, link(7, [6, 0], [2, slot])]
  })
  return { inputs: named(opened)["2"], link: listed(opened)["7"] }
})

/** What both nodes scale by when one input, with these `linkIds`, feeds them. */
const inOrderOf = (linkIds: unknown) =>
  values(
    through([{ id: 2 }], {
      ...byAmount,
      inputs: [socket("image"), { name: "amount", type: "FLOAT", linkIds }],
      nodes: [scale(41, 7, 1, 4), scale(42, 8, 2, 5)],
      links: [...byAmount.links, link(5, [-10, 1], [42, 1])]
    })
  )

/**
 * The names of those of these inputs that a node keeps, which must be the same
 * whether links feed them or not. Of the links, those into the inputs it keeps
 * must be left, each at the slot where its input now is.
 */
const keptOf = Effect.fnUntraced(function* (
  node: Readonly<Record<string, unknown>>,
  inputs: ReadonlyArray<object>,
  classes: typeof specs = specs
) {
  const inputsOf = Effect.fnUntraced(function* (linked: boolean) {
    const opened = yield* open(
      {
        nodes: [
          { id: 1, type: "LoadImage", outputs: [image], widgets_values: ["cat.png", "image"] },
          {
            id: 3,
            ...node,
            inputs: Array.map(inputs, (input, index) => ({ ...input, link: linked ? index + 1 : null }))
          }
        ],
        links: linked ? Array.map(inputs, (_, index) => link(index + 1, [1, 0], [3, index])) : []
      },
      classes
    )
    const kept = named(opened)["3"] ?? []
    const links = linked ? Array.map(kept, ([, from], slot) => [`${from}`, `1.0 > 3.${slot}`] as const) : []
    assert.deepStrictEqual(listed(opened), Record.fromEntries(links))
    return Array.map(kept, ([name]) => name)
  })
  const names = yield* inputsOf(true)
  assert.deepStrictEqual(yield* inputsOf(false), names)
  return names
})

/** The properties of a node with values that the editor once had no place for. */
const setAside = (...entries: ReadonlyArray<readonly [node: string, hostValue?: unknown]>) => ({
  properties: {
    proxyWidgetErrorQuarantine: Array.map(entries, ([node, ...value]) => ({
      originalEntry: [node, "amount"],
      reason: "missingSubgraphInput",
      ...(value.length === 0 ? {} : { hostValue: value[0] })
    }))
  }
})

/** The amount that this node of a subgraph shows, which is what is sent. */
const amountOf = (node: object) =>
  Effect.map(values(through([{ id: 2, ...node }], byAmount)), ({ sent, shown }) => {
    assert.deepStrictEqual(shown, { 2: [["amount", sent["2:41"]]] })
    return sent["2:41"]
  })

describe("EditorWorkflow.normalize", () => {
  it.effect("changes nothing about a workflow that leaves nothing open", () =>
    Effect.gen(function* () {
      const saved = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
      assert.deepStrictEqual(yield* open(saved), { ...saved, definitions: { subgraphs: [] } })
    })
  )

  it.effect("gives every node an id of its own, which its links follow", () =>
    Effect.gen(function* () {
      const opened = yield* open({
        last_node_id: 9,
        nodes: [
          { id: 2, type: "a" },
          { id: 3, type: "b" },
          { id: 3, type: "SaveImage" }
        ],
        definitions: {
          subgraphs: [
            {
              id: "a",
              nodes: [
                { id: 7, type: "LoadImage" },
                { id: 2, type: "SaveImage" }
              ],
              links: [link(1, [7, 0], [2, 0]), link(2, [7, 0], [-20, 0])]
            },
            {
              id: "b",
              nodes: [
                { id: 7, type: "LoadImage" },
                { id: "x", type: "SaveImage" }
              ],
              links: [[1, 7, 0, "x", 0, "IMAGE", 5]]
            }
          ]
        }
      })
      const [a, b] = [yield* definition(opened, "a"), yield* definition(opened, "b")]
      assert.deepStrictEqual(
        [idsIn(opened), idsIn(a), idsIn(b)],
        [
          [2, 3, 12],
          [7, 10],
          [11, "x"]
        ]
      )
      assert.deepStrictEqual(listed(a), { 1: "7.0 > 10.0", 2: "7.0 > -20.0" })
      assert.deepStrictEqual(b.links, [[1, 11, 0, "x", 0, "IMAGE", 5]])
    })
  )

  it.effect("puts the subgraphs that others hold in one list, the first of each id", () =>
    Effect.gen(function* () {
      const inner = { id: "inner", nodes: [] }
      const { definitions } = yield* open({
        nodes: [],
        definitions: {
          subgraphs: [
            { id: "outer", nodes: [{ id: 1, type: "inner" }], definitions: { subgraphs: [{ ...inner, name: "one" }] } },
            { ...inner, name: "another" }
          ]
        }
      })
      assert.deepStrictEqual(
        Array.map(definitions?.subgraphs ?? [], ({ id, name }) => [id, name]),
        [
          ["outer", undefined],
          ["inner", "one"]
        ]
      )
    })
  )

  it.effect("names the nodes that a subgraph's node shows something of by their new ids", () =>
    Effect.gen(function* () {
      const node = {
        ...listing(31, [["2", "scale_by"]], [4]),
        properties: { proxyWidgets: [["2", "scale_by"]], previewExposures: pictures("2") }
      }
      const opened = yield* open(
        through(
          [
            { ...node, id: 2 },
            { id: 5, type: "outer" }
          ],
          {
            id: "twice",
            inputs: [socket("image")],
            outputs: [image],
            nodes: [scale(2, 7, 1)],
            links: [link(1, [-10, 0], [2, 0]), link(2, [2, 0], [-20, 0])]
          },
          {
            id: "outer",
            inputs: [socket("image")],
            outputs: [image],
            nodes: [{ type: "twice", inputs: [socket("image", 1)], outputs: [image], ...node }],
            links: [link(1, [-10, 0], [31, 0]), link(2, [31, 0], [-20, 0])]
          }
        )
      )
      const { nodes } = yield* definition(opened, "outer")
      for (const each of [opened.nodes[1], nodes[0]]) {
        assert.deepStrictEqual(
          [each?.["properties"], each?.widgets_values_named],
          [{ previewExposures: pictures("61") }, { scale_by: 4 }]
        )
      }
    })
  )

  it.effect("goes by the list of links, whatever the inputs say", () =>
    Effect.gen(function* () {
      // The links that both inputs of node 3 and then both of node 4 name, in the
      // file and once it is open, and the lists of links.
      const cases = {
        "an input names a link that ends at another node": {
          named: [5, null, null, null],
          links: [link(5, [1, 0], [4, 0])],
          opened: [null, null, null, null],
          left: { 5: "1.0 > 4.0" }
        },
        "an input names a link that is not there": {
          named: [5, null, null, null],
          links: [],
          opened: [null, null, null, null],
          left: {}
        },
        "inputs of two nodes name one link": {
          named: [5, null, 5, null],
          links: [link(5, [1, 0], [3, 0])],
          opened: [5, null, null, null],
          left: { 5: "1.0 > 3.0" }
        },
        "both inputs of a node name one link": {
          named: [5, 5, 6, 6],
          links: [link(5, [1, 0], [3, 1]), link(6, [1, 0], [4, 7])],
          opened: [null, 5, 6, null],
          left: { 5: "1.0 > 3.1", 6: "1.0 > 4.0" }
        },
        "two links end at one input, which names the second": {
          named: [6, null, null, null],
          links: [link(5, [1, 0], [3, 0]), link(6, [2, 0], [3, 0])],
          opened: [6, null, null, null],
          left: { 6: "2.0 > 3.0" }
        },
        "two links end at one input, which names neither": {
          named: [null, null, null, null],
          links: [link(5, [1, 0], [3, 0]), link(6, [2, 0], [3, 0])],
          opened: [null, null, null, null],
          left: { 5: "1.0 > 3.0" }
        },
        "two links have one id": {
          named: [5, null, 5, null],
          links: [link(5, [1, 0], [3, 0]), link(5, [2, 0], [4, 0])],
          opened: [5, null, null, null],
          left: { 5: "1.0 > 3.0" }
        },
        "the links have each other's slot": {
          named: [5, 6, null, null],
          links: [link(5, [1, 0], [3, 1]), link(6, [2, 0], [3, 0])],
          opened: [5, 6, null, null],
          left: { 5: "1.0 > 3.0", 6: "2.0 > 3.1" }
        },
        "a link ends past the inputs": {
          named: [null, 5, null, null],
          links: [link(5, [1, 0], [3, 4]), link(6, [2, 0], [4, 4])],
          opened: [null, 5, null, null],
          left: { 5: "1.0 > 3.1", 6: "2.0 > 4.4" }
        }
      }
      for (const [name, { left, links, named: ids, opened }] of Record.toEntries(cases)) {
        const [a, b, c, d] = ids
        const mix = (id: number, first: number | null | undefined, second: number | null | undefined) => ({
          id,
          type: "Mix",
          inputs: [socket("first", first), socket("second", second)]
        })
        const load = (id: number, from: ReadonlyArray<number> | null) => ({
          id,
          type: "LoadImage",
          outputs: [{ ...image, links: from }]
        })
        const graph = yield* open({ nodes: [load(1, [77]), load(2, null), mix(3, a, b), mix(4, c, d)], links })
        const [one, two, ...others] = graph.nodes
        assert.deepStrictEqual(
          Array.flatMap(others, ({ inputs = [] }) => Array.map(inputs, (input) => input.link)),
          opened,
          name
        )
        assert.deepStrictEqual(listed(graph), left, name)
        // An output names the links that start there.
        const from = (id: string) =>
          Array.map(Record.keys(Record.filter(left, (each) => String.startsWith(each, `${id}.`))), (each) =>
            Number(each)
          )
        assert.deepStrictEqual([one?.outputs?.[0]?.links, two?.outputs?.[0]?.links], [from("1"), from("2")], name)
      }
    })
  )

  it.effect("takes an input for a widget that one of ComfyUI's classes does not have off its nodes", () =>
    Effect.gen(function* () {
      const sampler = { type: "KSampler", widgets_values: [1, "fixed", 20, 8, "euler", "normal", 1] }
      const inputs = [field("tonemap"), field("tonemap_by"), socket("model"), field("rescale"), field("cfg")]
      assert.deepStrictEqual(yield* keptOf(sampler, inputs), ["model", "cfg"])
      // One for a widget that the node has, one that the class has, and one that is for no widget.
      const others = [
        { ...field("my_steps"), widget: { name: "steps" } },
        { ...field("cfg"), widget: { name: "rescale" } },
        socket("tonemap")
      ]
      assert.deepStrictEqual(yield* keptOf(sampler, others), ["my_steps", "cfg", "tonemap"])
    })
  )

  it.effect(
    "leaves such an input to a custom node, whose script can make the widget, and to one of no known class",
    () =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* keptOf({ type: "ExampleDynamic" }, [field("strength")]), ["strength"])
        assert.deepStrictEqual(yield* keptOf({ type: "NotInstalled" }, [field("strength")]), ["strength"])
      })
  )

  it.effect(
    "takes the inputs of an option that a node does not hold off it, and those for widgets of a row it lacks",
    () =>
      Effect.gen(function* () {
        const film = {
          quality: ["FLOAT", {}],
          sound: ["AUDIO", {}],
          frames: ["COMFY_AUTOGROW_V3", { template: { input: { required: { frame: ["IMAGE", {}] } } } }]
        }
        const options = [
          { key: "still", inputs: { required: {} } },
          { key: "film", inputs: { required: film } }
        ]
        const template = { required: { strength: ["FLOAT", {}] } }
        const required = {
          kind: ["COMFY_DYNAMICCOMBO_V3", { options }],
          loras: ["COMFY_DYNAMICGROUP_V3", { template, min: 1, max: 3 }]
        }
        const inputs = [
          field("kind.quality"),
          socket("kind.sound"),
          socket("kind.frames.frame0"),
          field("loras.0.strength"),
          field("loras.1.strength"),
          // The editor takes off what is beside a widget, and this says it is not.
          socket("loras.2.strength")
        ]
        for (const python_module of ["comfy_extras.nodes_example", "custom_nodes.example"]) {
          const classes = specsOf({ Step: { name: "Step", python_module, input: { required }, output: [] } })
          const still = { type: "Step", widgets_values: ["still", 1, 0.5] }
          assert.deepStrictEqual(yield* keptOf(still, inputs, classes), ["loras.0.strength", "loras.2.strength"])
          const all = { type: "Step", widgets_values: ["film", 0.9, 3, 0.5, 0.6, 0.7] }
          assert.deepStrictEqual(
            yield* keptOf(all, inputs, classes),
            Array.map(inputs, ({ name }) => name)
          )
        }
      })
  )

  it.effect("does so in a subgraph too, whose input then shows the next that it feeds", () =>
    Effect.gen(function* () {
      const first = { ...scale(41, 7, 1), inputs: [socket("image", 1), field("scale_by"), field("rescale", 4)] }
      const file = through([{ id: 2, widgets_values: [3] }], {
        ...byAmount,
        nodes: [first, scale(42, 8, 2, 5)],
        links: [...twice.links, link(4, [-10, 1], [41, 2]), link(5, [-10, 1], [42, 1])]
      })
      const inside = yield* definition(yield* open(file), "twice")
      assert.deepStrictEqual(named(inside), {
        41: [
          ["image", 1],
          ["scale_by", null]
        ],
        42: [
          ["image", 2],
          ["scale_by", 5]
        ]
      })
      assert.deepStrictEqual(Record.keys(listed(inside)), ["1", "2", "3", "5"])
      assert.deepStrictEqual(yield* values(file), { shown: { 2: [["amount", 3]] }, sent: { "2:41": 7, "2:42": 3 } })
    })
  )

  it.effect("leaves one link at each output of a subgraph, the first", () =>
    Effect.gen(function* () {
      const opened = yield* open(
        through([{ id: 2 }], { ...twice, links: [...twice.links, link(4, [41, 0], [-20, 0])] })
      )
      const { links, outputs } = yield* definition(opened, "twice")
      assert.deepStrictEqual(Record.keys(listed({ links })), ["1", "2", "3"])
      assert.deepStrictEqual(
        Array.map(outputs ?? [], ({ linkIds }) => linkIds),
        [[3]]
      )
    })
  )

  it.effect("gives a subgraph's node the inputs of the subgraph, linked where the links say", () =>
    Effect.gen(function* () {
      const linked = {
        inputs: [
          ["image", 1],
          ["amount", 7]
        ],
        link: "6.0 > 2.1"
      }
      // By the input that names it, or else by its slot.
      const [picture, amount] = [socket("image", 1), field("amount", 7)]
      assert.deepStrictEqual(yield* fedAt({ inputs: [picture, amount] }, byAmount, 1), linked)
      assert.deepStrictEqual(yield* fedAt({ inputs: [amount, picture] }, byAmount, 0), linked)
      assert.deepStrictEqual(yield* fedAt({ inputs: [picture] }, byAmount, 1), linked)
      assert.deepStrictEqual(yield* fedAt({ inputs: [] }, byAmount, 1), linked)
      assert.deepStrictEqual(yield* fedAt({ inputs: undefined }, byAmount, 1), linked)
      // One that the subgraph does not have is none of the node's.
      assert.deepStrictEqual(yield* fedAt({ inputs: [picture, field("gone", 7)] }, byAmount, 1), linked)
      assert.deepStrictEqual(yield* fedAt({ inputs: [picture] }, byAmount, 5), {
        inputs: [
          ["image", 1],
          ["amount", null]
        ],
        link: "6.0 > 2.5"
      })
    })
  )

  it.effect("puts the inputs of a subgraph that show a widget after the others", () =>
    Effect.gen(function* () {
      const node = { id: 2, inputs: [field("amount"), socket("image", 1)], widgets_values: [3] }
      const file = through([node], {
        ...byAmount,
        inputs: Array.reverse(byAmount.inputs),
        links: [...Array.drop(twice.links, 1), link(4, [-10, 0], [41, 1]), link(1, [-10, 1], [41, 0])]
      })
      const opened = yield* open({ ...file, links: [link(1, [1, 0], [2, 1]), link(2, [2, 0], [9, 0])] })
      const { inputs, links } = yield* definition(opened, "twice")
      assert.deepStrictEqual(
        Array.map(inputs ?? [], (input) => [input.name, input["linkIds"]]),
        [
          ["image", [1]],
          ["amount", [4]]
        ]
      )
      assert.deepStrictEqual(listed({ links }), {
        1: "-10.0 > 41.0",
        2: "41.0 > 42.0",
        3: "42.0 > -20.0",
        4: "-10.1 > 41.1"
      })
      assert.deepStrictEqual(named(opened)["2"], [
        ["image", 1],
        ["amount", null]
      ])
      assert.deepStrictEqual(listed(opened), { 1: "1.0 > 2.0", 2: "2.0 > 9.0" })
      assert.deepStrictEqual(yield* values(file), { shown: { 2: [["amount", 3]] }, sent: { "2:41": 3, "2:42": 8 } })
    })
  )

  it.effect("shows the widget of the node that a subgraph's input names first, and sends its value to all", () =>
    Effect.gen(function* () {
      const first = { shown: { 2: [["amount", 7]] }, sent: { "2:41": 7, "2:42": 7 } }
      const second = { shown: { 2: [["amount", 8]] }, sent: { "2:41": 8, "2:42": 8 } }
      assert.deepStrictEqual(yield* inOrderOf([4, 5]), first)
      assert.deepStrictEqual(yield* inOrderOf([5, 4]), second)
      assert.deepStrictEqual(yield* inOrderOf([5]), second)
      assert.deepStrictEqual(yield* inOrderOf([99, 4, 5]), first)
      // The editor writes them always. Without them it is the first in the list.
      assert.deepStrictEqual(yield* inOrderOf(undefined), first)
    })
  )

  it.effect("has the values of a subgraph's node by the names of its inputs", () =>
    Effect.gen(function* () {
      assert.strictEqual(yield* amountOf({}), 7)
      assert.strictEqual(yield* amountOf({ widgets_values: [3] }), 3)
      assert.strictEqual(yield* amountOf({ widgets_values: [3], widgets_values_named: { amount: 4 } }), 4)
      assert.strictEqual(yield* amountOf({ widgets_values: [3], widgets_values_named: {} }), 7)
      assert.strictEqual(yield* amountOf({ widgets_values: [3], widgets_values_named: { amount: null } }), null)
      // A value that the editor once had no place for, and set aside.
      assert.strictEqual(yield* amountOf({ widgets_values: [3], ...setAside(["-1", 5], ["-1", 6]) }), 5)
      assert.strictEqual(yield* amountOf({ widgets_values: [3], ...setAside(["41", 5], ["-1"]) }), 3)
      assert.strictEqual(yield* amountOf({ widgets_values_named: {}, ...setAside(["-1", 5]) }), 7)
    })
  )
})

const both = [
  ["41", "scale_by"],
  ["42", "scale_by"]
]

/** The values of a node that lists the widget of one further in, through node 31. */
const nested = (entry: ReadonlyArray<string>) =>
  values(
    through([{ ...listing(2, [entry], [3]), type: "outer" }], twice, {
      ...twice,
      id: "outer",
      nodes: [
        { ...listing(31, [["41", "scale_by"]], [4]), type: "twice", inputs: [socket("image", 1)], outputs: [image] }
      ],
      links: [link(1, [-10, 0], [31, 0]), link(2, [31, 0], [-20, 0])]
    })
  )

/** The values of a node with this list, and of what is in it. */
const listingOf = (subgraph: object, entries: unknown, given: ReadonlyArray<unknown> = []) =>
  values(through([listing(2, entries, given)], subgraph))

// Older editors kept the widgets that a subgraph's node shows in a list on it.
describe("EditorWorkflow.normalize, of a list of widgets on a subgraph's node", () => {
  it.effect("feeds each by an input that all nodes of the subgraph have", () =>
    Effect.gen(function* () {
      const file = through([listing(2, both, [3, 4]), { id: 5 }], twice)
      assert.deepStrictEqual(yield* values(file), {
        shown: {
          2: [
            ["scale_by", 3],
            ["scale_by_1", 4]
          ],
          5: [
            ["scale_by", 7],
            ["scale_by_1", 8]
          ]
        },
        sent: { "2:41": 3, "2:42": 4, "5:41": 7, "5:42": 8 }
      })
      const opened = yield* open(file)
      const { inputs, links, nodes } = yield* definition(opened, "twice")
      assert.deepStrictEqual(
        Array.map(inputs ?? [], (input) => [input.name, input.type, input["linkIds"]]),
        [
          ["image", "IMAGE", [1]],
          ["scale_by", "FLOAT", [4]],
          ["scale_by_1", "FLOAT", [5]]
        ]
      )
      assert.deepStrictEqual(listed({ links }), {
        1: "-10.0 > 41.0",
        2: "41.0 > 42.0",
        3: "42.0 > -20.0",
        4: "-10.1 > 41.1",
        5: "-10.2 > 42.1"
      })
      assert.deepStrictEqual(named({ nodes }), {
        41: [
          ["image", 1],
          ["scale_by", 4]
        ],
        42: [
          ["image", 2],
          ["scale_by", 5]
        ]
      })
      assert.deepStrictEqual(
        Array.map(Array.take(Array.drop(opened.nodes, 1), 2), (node) => [
          node["properties"],
          node.widgets_values,
          node.widgets_values_named
        ]),
        [
          [{}, undefined, { scale_by: 3, scale_by_1: 4 }],
          [undefined, undefined, {}]
        ]
      )
    })
  )

  it.effect("links the inputs it adds by the slot they get, whatever the name that the node saved", () =>
    Effect.gen(function* () {
      const node = listing(2, both, [3, 4])
      const first = [
        ["image", 1],
        ["scale_by", 7],
        ["scale_by_1", null]
      ]
      const second = [
        ["image", 1],
        ["scale_by", null],
        ["scale_by_1", 7]
      ]
      const picture = socket("image", 1)
      assert.deepStrictEqual((yield* fedAt(node, twice, 1)).inputs, first)
      assert.deepStrictEqual((yield* fedAt(node, twice, 2)).inputs, second)
      const [one, two] = [field("scale_by", 7), field("scale_by_1", 7)]
      assert.deepStrictEqual((yield* fedAt({ ...node, inputs: [picture, two] }, twice, 1)).inputs, first)
      assert.deepStrictEqual((yield* fedAt({ ...node, inputs: [picture, one] }, twice, 2)).inputs, second)
    })
  )

  it.effect("gives an input its value when one shows the widget already", () =>
    Effect.gen(function* () {
      const amount = { shown: { 2: [["amount", 3]] }, sent: { "2:41": 3, "2:42": 8 } }
      assert.deepStrictEqual(yield* listingOf(byAmount, [["41", "scale_by"]], [3]), amount)
      assert.deepStrictEqual(yield* listingOf(byAmount, [["-1", "amount"]], [3]), amount)
      assert.deepStrictEqual(
        yield* listingOf(
          byAmount,
          [
            ["42", "scale_by"],
            ["-1", "gone"],
            ["-1", "amount"]
          ],
          [4, 5, 3]
        ),
        {
          shown: {
            2: [
              ["amount", 3],
              ["scale_by", 4]
            ]
          },
          sent: { "2:41": 3, "2:42": 4 }
        }
      )
    })
  )

  it.effect("finds the widget of a node in a subgraph further in, in each form that editors wrote", () =>
    Effect.gen(function* () {
      const found = { shown: { 2: [["scale_by", 3]] }, sent: { "2:31:41": 3, "2:31:42": 8 } }
      for (const entry of [
        ["31", "scale_by", "41"],
        ["31", "41: scale_by"],
        ["31", "scale_by"],
        // The node it names is not there, but an input has the name.
        ["31", "scale_by", "99"]
      ]) {
        assert.deepStrictEqual(yield* nested(entry), found, Array.join(entry, "/"))
      }
      // Which of two that the node in between shows, when both have the name.
      const two = through(
        [listing(2, [["31", "scale_by", "42"]], [3])],
        {
          ...twice,
          id: "outer",
          nodes: [{ id: 31, type: "twice", inputs: [socket("image", 1)], outputs: [image] }],
          links: [link(1, [-10, 0], [31, 0]), link(2, [31, 0], [-20, 0])]
        },
        {
          ...byAmount,
          inputs: [...byAmount.inputs, { name: "other", type: "FLOAT" }],
          nodes: [scale(41, 7, 1, 4), scale(42, 8, 2, 5)],
          links: [...byAmount.links, link(5, [-10, 2], [42, 1])]
        }
      )
      const nodes = Array.map(two.nodes, (node) => (node.id === 2 ? { ...node, type: "outer" } : node))
      assert.deepStrictEqual((yield* values({ ...two, nodes })).sent, { "2:31:41": 7, "2:31:42": 3 })
      // The node in between shows no such widget.
      assert.deepStrictEqual(yield* nested(["31", "sharpen", "41"]), {
        shown: { 2: [] },
        sent: { "2:31:41": 4, "2:31:42": 8 }
      })
    })
  )

  it.effect("puts one input in the place of a PrimitiveNode, for all that it feeds", () =>
    Effect.gen(function* () {
      const file = through([listing(2, [["51", "value"]], [3]), listing(5, [["51", "value"]], [4])], byPrimitive())
      assert.deepStrictEqual(yield* values(file), {
        shown: { 2: [["How much", 3]], 5: [["How much", 4]] },
        sent: { "2:41": 3, "2:42": 3, "5:41": 4, "5:42": 4 }
      })
      const { links } = yield* definition(yield* open(file), "twice")
      assert.deepStrictEqual(listed({ links }), {
        1: "-10.0 > 41.0",
        2: "41.0 > 42.0",
        3: "42.0 > -20.0",
        6: "-10.1 > 41.1",
        7: "-10.1 > 42.1"
      })
      // It comes after the others, and feeds only what none of them does.
      const entries = [
        ["51", "value"],
        ["42", "scale_by"]
      ]
      assert.deepStrictEqual(yield* values(through([listing(2, entries, [3, 4])], byPrimitive())), {
        shown: {
          2: [
            ["scale_by", 4],
            ["How much", 3]
          ]
        },
        sent: { "2:41": 3, "2:42": 4 }
      })
    })
  )

  it.effect("calls the input of a PrimitiveNode by its title", () =>
    Effect.gen(function* () {
      const list = [["51", "value"]]
      const nameFor = (primitive: object) =>
        Effect.map(listingOf(byPrimitive(primitive), list), ({ shown }) => shown["2"])
      assert.deepStrictEqual(yield* nameFor({ title: "image" }), [["image_1", 7]])
      assert.deepStrictEqual(yield* nameFor({}), [["Primitive", 7]])
      assert.deepStrictEqual(yield* nameFor({ title: "" }), [["Primitive", 7]])
      // What the class was called before it had a title of its own.
      assert.deepStrictEqual(yield* nameFor({ title: "PrimitiveNode" }), [["value", 7]])
    })
  )

  it.effect("leaves out what it cannot find or feed", () =>
    Effect.gen(function* () {
      const given = [1, 2, 3, 4]
      assert.deepStrictEqual(
        yield* listingOf(
          twice,
          [
            ["99", "scale_by"],
            ["41", "gone"],
            ["41", "$$canvas-image-preview"],
            ["42", "scale_by"]
          ],
          given
        ),
        { shown: { 2: [["scale_by", 4]] }, sent: { "2:41": 7, "2:42": 4 } }
      )
      const none = { shown: { 2: [] }, sent: { "2:41": 7, "2:42": 8 } }
      // One entry that is none makes the whole list none.
      assert.deepStrictEqual(
        yield* listingOf(
          twice,
          [
            ["41", "scale_by"],
            [42, "scale_by"]
          ],
          given
        ),
        none
      )
      assert.deepStrictEqual(yield* listingOf(twice, "none", given), none)
      assert.deepStrictEqual(yield* listingOf(twice, '[["41", "scale_by"]]', given), {
        shown: { 2: [["scale_by", 1]] },
        sent: { "2:41": 1, "2:42": 8 }
      })
      // A PrimitiveNode with its control beside it, and one that feeds an output too.
      const primitive = { shown: { 2: [] }, sent: { "2:41": 5, "2:42": 5 } }
      const control = [
        ["51", "value"],
        ["51", "control_after_generate"]
      ]
      assert.deepStrictEqual(yield* listingOf(byPrimitive(), control, given), primitive)
      const { links, outputs, ...rest } = byPrimitive()
      const feeding = {
        ...rest,
        outputs: [...outputs, { name: "amount", type: "FLOAT" }],
        links: [...links, link(6, [51, 0], [-20, 1])]
      }
      assert.deepStrictEqual(yield* listingOf(feeding, [["51", "value"]], given), primitive)
      // One that feeds inputs of different types, which no one input can.
      const { nodes, ...mixed } = byPrimitive()
      const [first, second, own] = nodes
      const whole = { ...second, inputs: [socket("image", 2), { ...field("scale_by", 5), type: "INT" }] }
      assert.deepStrictEqual(
        yield* listingOf({ ...mixed, nodes: [first, whole, own] }, [["51", "value"]], given),
        primitive
      )
      // Nor can one for widgets with other limits.
      const rough = { ...second, type: "ScaleRoughly", widgets_values: [8] }
      assert.deepStrictEqual(yield* listingOf({ ...mixed, nodes: [first, rough, own] }, [["51", "value"]], given), {
        shown: { 2: [] },
        sent: { "2:41": 5 }
      })
    })
  )

  it.effect("puts an input in the place of what fed the widget, one listed before it too", () =>
    Effect.gen(function* () {
      const again = [
        ["41", "scale_by"],
        ["41", "scale_by"]
      ]
      assert.deepStrictEqual(yield* values(through([listing(2, again, [3, 4])], twice)), {
        shown: { 2: [["scale_by_1", 4]] },
        sent: { "2:41": 4, "2:42": 8 }
      })
    })
  )

  it.effect("goes by the inputs that a node saved when its class is not known, and else by the class", () =>
    Effect.gen(function* () {
      const [first, second] = twice.nodes
      const strengthOf = Effect.fnUntraced(function* (node: object, name: string) {
        const opened = yield* open(
          through([listing(2, [["41", name]], [0.5])], { ...twice, nodes: [{ ...first, ...node }, second] })
        )
        const { inputs } = yield* definition(opened, "twice")
        return Array.map(Array.drop(inputs ?? [], 1), ({ label, name: called, type }) => [called, type, label])
      })
      const custom = {
        type: "NotInstalled",
        inputs: [socket("image", 1), { ...field("strength"), label: "How strong" }]
      }
      assert.deepStrictEqual(yield* strengthOf(custom, "strength"), [["strength", "FLOAT", "How strong"]])
      assert.deepStrictEqual(yield* strengthOf(custom, "scale_by"), [])
      assert.deepStrictEqual(yield* strengthOf({ inputs: [socket("image", 1)] }, "scale_by"), [
        ["scale_by", "FLOAT", undefined]
      ])
      assert.deepStrictEqual(yield* strengthOf({ inputs: [socket("image", 1), field("gone")] }, "gone"), [])
    })
  )
})
