import { WorkflowView } from "../../src/draw/index.ts"
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Schema } from "effect"
import { Samples } from "../../src/testing/index.ts"
import type { EditorWorkflow } from "../../src/workflow/index.ts"
import { nodeOf, open, specs, viewOf, written } from "./samples.ts"

// A loader and two prompts of one title in a group, the prompts in another
// inside that, and a sampler beside it.
const grouped = {
  nodes: [
    { id: 1, type: "CheckpointLoaderSimple", title: "Model", pos: [20, 80], size: [200, 100] },
    {
      id: 2,
      type: "CLIPTextEncode",
      title: "Prompt",
      pos: [320, 80],
      size: [200, 100],
      outputs: [{ name: "CONDITIONING", type: "CONDITIONING", links: [5] }]
    },
    { id: 3, type: "CLIPTextEncode", title: "Prompt", pos: [320, 280], size: [200, 100] },
    {
      id: 4,
      type: "KSampler",
      pos: [700, 80],
      size: [200, 262],
      inputs: [{ name: "positive", type: "CONDITIONING", link: 5 }]
    }
  ],
  links: [[5, 2, 0, 4, 0, "CONDITIONING"]],
  groups: [
    { title: "Inputs", bounding: [0, 0, 600, 500] },
    { title: "Prompts", bounding: [300, 20, 260, 400] }
  ]
}

const partOf = Effect.fnUntraced(function* (file: unknown, names: ReadonlyArray<string>) {
  return yield* WorkflowView.makePart(yield* open(file), yield* specs, names)
})

const inside = Effect.fnUntraced(function* (file: unknown, name: string) {
  return yield* WorkflowView.makeInside(yield* open(file), yield* specs, name)
})

const idsOf = ({ nodes }: { readonly nodes: ReadonlyArray<{ readonly id: string | number }> }) =>
  Array.map(nodes, ({ id }) => `${id}`)

const titlesOf = ({ groups }: WorkflowView.WorkflowView) => Array.map(groups, ({ title }) => title)

// The ids of the nodes and the titles of the groups that go by these names.
const part = (...names: ReadonlyArray<string>) =>
  Effect.map(partOf(grouped, names), (view) => [idsOf(view), titlesOf(view)])

// Whether a group of 400 by 100 holds a node.
const isHeld = (node: object) =>
  Effect.map(
    partOf(
      {
        nodes: [
          { id: 1, type: "Note", ...node },
          { id: 2, type: "Note", pos: [10, 40], size: [20, 20] }
        ],
        groups: [{ title: "Notes", bounding: [0, 0, 400, 100] }]
      },
      ["Notes"]
    ),
    (view) => Array.contains(idsOf(view), "1")
  )

describe("WorkflowView.makePart", () => {
  it.effect("takes a node by its id, and every node and group by its title, a group with what is in it", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* part("4"), [["4"], []])
      assert.deepStrictEqual(yield* part("prompt"), [["2", "3"], []])
      assert.deepStrictEqual(yield* part("Prompts"), [["2", "3"], ["Prompts"]])
      assert.deepStrictEqual(yield* part("inputs"), [
        ["1", "2", "3"],
        ["Inputs", "Prompts"]
      ])
      assert.deepStrictEqual(yield* part("4", " MODEL "), [["1", "4"], []])
    })
  )

  it.effect("takes the group that it names, also after one that cannot be read", () =>
    Effect.gen(function* () {
      const boxes = [
        { title: "Broken" },
        { title: "First", bounding: [0, 0, 100, 100] },
        { title: "Second", bounding: [500, 0, 100, 100] }
      ]
      const editor = yield* open({ ...Samples.txt2imgEditor, groups: boxes })
      const { groups, workflow } = yield* WorkflowView.makePart(editor, yield* specs, ["second"])
      assert.deepStrictEqual(
        Array.map(groups, ({ title }) => title),
        ["Second"]
      )
      assert.deepStrictEqual(workflow["groups"], [boxes[2]])
      const lit = yield* WorkflowView.withHighlight(yield* WorkflowView.make(editor, yield* specs), ["First"])
      assert.deepStrictEqual(
        Array.map(lit.groups, ({ faded, title }) => [title, faded]),
        [
          ["First", false],
          ["Second", true]
        ]
      )
    })
  )

  it.effect("tells one group from the nodes and the other groups of its title", () =>
    Effect.gen(function* () {
      const twice = {
        ...grouped,
        groups: [
          { title: "4", bounding: [300, 20, 260, 200] },
          { title: "4", bounding: [300, 220, 260, 200] }
        ]
      }
      const view = yield* viewOf(twice)
      assert.deepStrictEqual(
        Array.map(view.groups, (group) => WorkflowView.partInGroup(view, group)),
        [
          { nodes: ["2"], groups: [0] },
          { nodes: ["3"], groups: [1] }
        ]
      )
      assert.deepStrictEqual(idsOf(yield* partOf(twice, ["4"])), ["4"])
    })
  )

  it.effect("has only that part as its workflow", () =>
    Effect.gen(function* () {
      const { links, workflow } = yield* partOf(grouped, ["KSampler"])
      assert.deepStrictEqual(idsOf(workflow), ["4"])
      assert.deepStrictEqual([links, workflow.links, workflow["groups"]], [[], [], []])
      const both = yield* partOf(grouped, ["2", "4"])
      assert.deepStrictEqual(
        Array.map(both.links, ({ id }) => id),
        ["5"]
      )
    })
  )

  // A group in the editor holds the nodes whose middle is in it, title bar
  // included. It counts a collapsed one as 80 wide.
  it.effect("counts a node to a group by its middle", () =>
    Effect.gen(function* () {
      assert.isTrue(yield* isHeld({ pos: [10, 60], size: [100, 100] }))
      assert.isFalse(yield* isHeld({ pos: [10, 70], size: [100, 100] }))
      assert.isTrue(yield* isHeld({ pos: [340, 40], size: [100, 40] }))
      assert.isFalse(yield* isHeld({ pos: [360, 40], size: [100, 40] }))
      assert.isTrue(yield* isHeld({ pos: [350, 40], size: [400, 400], flags: { collapsed: true } }))
      assert.isFalse(yield* isHeld({ pos: [370, 40], size: [20, 40], flags: { collapsed: true } }))
      // It has no title bar.
      assert.isFalse(yield* isHeld({ type: "Reroute", pos: [10, 90], size: [75, 26] }))
    })
  )

  it.effect("counts a node and a nested group to a group whose saved size is below zero", () =>
    Effect.gen(function* () {
      const flipped = {
        ...grouped,
        groups: [
          { title: "Inputs", bounding: [600, 500, -600, -500] },
          { title: "Prompts", bounding: [560, 420, -260, -400] }
        ]
      }
      const picked = yield* partOf(flipped, ["Inputs"])
      assert.deepStrictEqual(
        [idsOf(picked), titlesOf(picked)],
        [
          ["1", "2", "3"],
          ["Inputs", "Prompts"]
        ]
      )
      const lit = yield* WorkflowView.withHighlight(yield* viewOf(flipped), ["Inputs"])
      assert.deepStrictEqual(idsOf({ nodes: strong(lit.nodes) }), ["1", "2", "3"])
      assert.deepStrictEqual(titlesOf({ ...lit, groups: strong(lit.groups) }), ["Inputs", "Prompts"])
    })
  )

  it.effect("tells of a name that nothing has, with those near to it", () =>
    Effect.gen(function* () {
      const near = yield* Effect.flip(partOf(grouped, ["4", "Promt"]))
      assert.deepStrictEqual([near.given, near.sort, near.closest], ["Promt", "node or group", ["Prompt"]])
      assert.strictEqual(near.message, '"Promt" names no node or group here. Did you mean "Prompt"?')
      const far = yield* Effect.flip(partOf(grouped, ["upscaler"]))
      assert.strictEqual(far.message, '"upscaler" names no node or group here. Use the id or the title of one.')
    })
  )
})

// A photo that a subgraph scales, with the panels the editor saved beside what
// is in the subgraph.
const scaled = {
  ...Samples.subgraphEditor,
  definitions: {
    subgraphs: [
      {
        id: "c0ffee00-0000-4000-8000-000000000001",
        name: "Scale",
        inputNode: { id: -10, bounding: [-200, 0, 120, 80] },
        outputNode: { id: -20, bounding: [400, 0, 120, 60] },
        inputs: [
          { name: "image", type: "IMAGE", label: "photo" },
          { name: "scale", type: "FLOAT" }
        ],
        outputs: [{ name: "IMAGE", type: "IMAGE" }],
        nodes: [
          {
            id: 4,
            type: "ImageScaleBy",
            inputs: [
              { name: "image", type: "IMAGE", link: 1 },
              { name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link: 2 }
            ],
            outputs: [{ name: "IMAGE", type: "IMAGE", links: [3] }],
            widgets_values: ["area", 2, false]
          }
        ],
        links: [
          { id: 1, origin_id: -10, origin_slot: 0, target_id: 4, target_slot: 0, type: "IMAGE" },
          { id: 2, origin_id: -10, origin_slot: 1, target_id: 4, target_slot: 1, type: "FLOAT" },
          { id: 3, origin_id: 4, origin_slot: 0, target_id: -20, target_slot: 0, type: "IMAGE" }
        ]
      }
    ]
  }
}

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// The nodes and the subgraphs of the workflow that goes in the file.
const keptBy = ({ workflow }: WorkflowView.WorkflowView) => [
  idsOf(workflow),
  Array.map(workflow.definitions?.subgraphs ?? [], ({ id, name }) => name ?? id)
]

describe("WorkflowView.makeInside", () => {
  it.effect("shows what is in a subgraph between the panels with its inputs and outputs", () =>
    Effect.gen(function* () {
      const view = yield* inside(scaled, "2")
      assert.deepStrictEqual(view.inside, Option.some({ id: "2", title: "Scale" }))
      assert.deepStrictEqual(
        Array.map(view.nodes, ({ id, kind }) => [id, kind]),
        [
          ["4", "Node"],
          ["-10", "Inputs"],
          ["-20", "Outputs"]
        ]
      )
      const [inputs, outputs] = [yield* nodeOf(view, "-10"), yield* nodeOf(view, "-20")]
      assert.deepStrictEqual([inputs.position, inputs.size], [{ x: -200, y: 0 }, Option.some({ x: 120, y: 80 })])
      assert.deepStrictEqual(
        Array.map([...inputs.outputs, ...outputs.inputs], ({ label, linked, widget }) => [label, linked, widget]),
        [
          ["photo", true, Option.none()],
          ["scale", true, Option.some("scale")],
          ["IMAGE", true, Option.none()]
        ]
      )
      // The panel shows the value that the node outside has.
      assert.deepStrictEqual(
        Array.map(inputs.widgets, ({ kind, label, linked }) => [
          label,
          linked,
          WorkflowView.WidgetKind.$is("Number")(kind) ? written(kind) : ""
        ]),
        [["scale", false, "3.00"]]
      )
      // The first input of the class with a widget is `upscale_method`.
      const slotOf = (name: string) =>
        Effect.map(nodeOf(view, "4"), (node) =>
          Option.getOrThrow(Array.findFirstIndex(node.inputs, (slot) => slot.name === name))
        )
      assert.deepStrictEqual(
        Array.map(view.links, ({ from, id, to }) => [id, from, to]),
        [
          ["1", { nodeId: "-10", slot: 0 }, { nodeId: "4", slot: yield* slotOf("image") }],
          ["2", { nodeId: "-10", slot: 1 }, { nodeId: "4", slot: yield* slotOf("scale_by") }],
          ["3", { nodeId: "4", slot: 0 }, { nodeId: "-20", slot: 0 }]
        ]
      )
    })
  )

  it.effect("has only that subgraph as its workflow, which opens as the same", () =>
    Effect.gen(function* () {
      const secret = { id: 90, type: "Note", title: "Mine", pos: [0, 0], size: [200, 100], widgets_values: ["SECRET"] }
      const withSecret = (file: EditorWorkflow.EditorWorkflow) => ({
        ...file,
        nodes: [...file.nodes, secret],
        groups: [{ title: "SECRET", bounding: [0, 0, 100, 100] }],
        extra: { prompt: "SECRET" }
      })
      const cases: ReadonlyArray<
        readonly [file: unknown, path: string, own: string, subgraphs: ReadonlyArray<string | undefined>]
      > = [
        [scaled, "2", "2", ["Scale"]],
        [Samples.nestedEditor, "5", "5", ["outer", "inner"]],
        // One in another, without that.
        [Samples.nestedEditor, "5:7", "7", ["inner"]]
      ]
      for (const [file, path, own, subgraphs] of cases) {
        const view = yield* inside(withSecret(yield* open(file)), path)
        assert.deepStrictEqual(keptBy(view), [[own], subgraphs])
        assert.notInclude(yield* encodeJson(view.workflow), "SECRET")
        const again = yield* inside(view.workflow, own)
        assert.deepStrictEqual(keptBy(again), keptBy(view))
        assert.deepStrictEqual([again.nodes, again.links], [view.nodes, view.links])
      }
    })
  )

  // The editor makes them inputs of the subgraph as it opens the file.
  it.effect("shows the widgets that an older editor listed on the subgraph's node on the panel too", () =>
    Effect.gen(function* () {
      const editor = yield* open(scaled)
      const view = yield* inside(
        {
          ...editor,
          nodes: Array.map(editor.nodes, (node) =>
            node.id === 2
              ? {
                  ...node,
                  properties: {
                    proxyWidgets: [
                      ["-1", "scale"],
                      ["4", "upscale_method"]
                    ]
                  },
                  widgets_values: [3, "bilinear"]
                }
              : node
          )
        },
        "2"
      )
      const { WidgetKind } = WorkflowView
      assert.deepStrictEqual(
        Array.map((yield* nodeOf(view, "-10")).widgets, ({ kind, label }) => [
          label,
          WidgetKind.$is("Number")(kind) ? written(kind) : WidgetKind.$is("Choice")(kind) ? kind.text : ""
        ]),
        [
          ["scale", "3.00"],
          ["upscale_method", "bilinear"]
        ]
      )
      assert.deepStrictEqual(
        Array.map(view.links, ({ from, to }) => `${from.nodeId}.${from.slot} > ${to.nodeId}`),
        ["-10.0 > 4", "-10.2 > 4", "-10.1 > 4", "4.0 > -20"]
      )
      // What an image of it opens as is the file as it was.
      assert.strictEqual(view.workflow.definitions?.subgraphs?.[0]?.inputs?.length, 2)
    })
  )

  it.effect("finds a subgraph by its title too, and one in another by the id ComfyUI has for it", () =>
    Effect.gen(function* () {
      const byTitle = yield* inside(scaled, "scale")
      assert.deepStrictEqual(byTitle, yield* inside(scaled, "2"))
      const nested = yield* inside(Samples.nestedEditor, "5:7")
      assert.deepStrictEqual(nested.inside, Option.some({ id: "5:7", title: "inner" }))
      assert.deepStrictEqual(idsOf(nested), ["2"])
      // The title is what the drawing of the subgraph outside says, for one without a name too.
      assert.deepStrictEqual((yield* inside(Samples.nestedEditor, "INNER")).inside, nested.inside)
      assert.strictEqual((yield* nodeOf(yield* inside(Samples.nestedEditor, "5"), "7")).title, "inner")
    })
  )

  it.effect("tells which subgraphs a title could mean, and of one that is not there", () =>
    Effect.gen(function* () {
      const editor = yield* open(scaled)
      const twice = { ...editor, nodes: Array.flatMap(editor.nodes, (node) => [node, { ...node, id: `${node.id}0` }]) }
      const both = yield* Effect.flip(inside(twice, "scale"))
      assert.strictEqual(both.message, '"scale" could mean 2 or 20. Use one of those ids instead.')
      const near = yield* Effect.flip(inside(scaled, "Scala"))
      assert.strictEqual(near.message, '"Scala" names no subgraph here. Did you mean "Scale"?')
      // One of the workflow's nodes, but no subgraph.
      const node = yield* Effect.flip(inside(scaled, "3"))
      assert.strictEqual(node.message, '"3" names no subgraph here. Use the id or the title of one.')
    })
  )
})

const failedIn = ({ nodes }: WorkflowView.WorkflowView) =>
  Array.getSomes(Array.map(nodes, ({ failed, id }) => (failed ? Option.some(id) : Option.none())))

const strong = <A extends { readonly faded: boolean }>(all: ReadonlyArray<A>) =>
  Array.filter(all, ({ faded }) => !faded)

// A picture that says which it is.
const picture = (data: string): WorkflowView.Picture => ({ mime: "image/png", data, width: 1, height: 1 })

const shownIn = (view: WorkflowView.WorkflowView, pictures: Readonly<Record<string, WorkflowView.Picture>>) =>
  Array.flatMap(WorkflowView.withPictures(view, pictures).nodes, ({ id, widgets }) =>
    Array.flatMap(widgets, ({ kind }) =>
      WorkflowView.WidgetKind.$is("Picture")(kind) ? [[id, kind.picture.data]] : []
    )
  )

describe("what a view shows of a node that ComfyUI names", () => {
  it.effect("is that node, or the outermost one of the view that it is in", () =>
    Effect.gen(function* () {
      const whole = yield* viewOf(Samples.nestedEditor)
      assert.deepStrictEqual(
        Array.map(["9", "5:7:2", "5", "7", "9:1"], (id) => WorkflowView.nodeFor(whole, id)),
        [Option.some("9"), Option.some("5"), Option.some("5"), Option.none(), Option.some("9")]
      )
      const within = yield* inside(Samples.nestedEditor, "5")
      assert.deepStrictEqual(
        Array.map(["5:7", "5:7:2", "7", "9", "7:2", "6:7"], (id) => WorkflowView.nodeFor(within, id)),
        [Option.some("7"), Option.some("7"), Option.some("7"), Option.none(), Option.none(), Option.none()]
      )
      // Subgraph panels are not workflow nodes.
      const scaledInside = yield* inside(scaled, "2")
      assert.deepStrictEqual(
        Array.map(["-10", "2:-10", "-20", "2:-20", "4", "2:4"], (id) => WorkflowView.nodeFor(scaledInside, id)),
        [Option.none(), Option.none(), Option.none(), Option.none(), Option.some("4"), Option.some("4")]
      )
    })
  )

  // `EditorWorkflow.fromApi` writes the `:` of such an id as a `_`.
  it.effect("is the node of a workflow that was in the API format, by the id it had there", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        nodes: [
          { id: "57_8", type: "KSampler" },
          { id: "save", type: "SaveImage" }
        ]
      })
      assert.deepStrictEqual(
        Array.map(["57:8", "57_8", "save", "57", "57:9"], (id) => WorkflowView.nodeFor(view, id)),
        [Option.some("57_8"), Option.some("57_8"), Option.some("save"), Option.none(), Option.none()]
      )
      const lit = yield* WorkflowView.withHighlight(view, ["57:8"])
      assert.deepStrictEqual(idsOf({ nodes: strong(lit.nodes) }), ["57_8"])
    })
  )

  it.effect("has the mark of a failure, and the picture that was made there", () =>
    Effect.gen(function* () {
      const whole = yield* viewOf(Samples.nestedEditor)
      assert.deepStrictEqual(failedIn(WorkflowView.withFailure(whole, "5:7:2")), ["5"])
      assert.deepStrictEqual(failedIn(WorkflowView.withFailure(whole, "77")), [])
      assert.deepStrictEqual(shownIn(whole, { "5:7:2": picture("inner") }), [["5", "inner"]])
      // One for the node itself goes first, whichever comes first.
      for (const pictures of [
        { "5": picture("own"), "5:7:2": picture("inner") },
        { "5:7:2": picture("inner"), "5": picture("own") }
      ]) {
        assert.deepStrictEqual(shownIn(whole, pictures), [["5", "own"]])
      }
      // The same inside a subgraph, and never onto panels or from another subgraph's id.
      const within = yield* inside(Samples.nestedEditor, "5")
      for (const pictures of [
        { "5:7": picture("own"), "5:7:2": picture("inner") },
        { "5:7:2": picture("inner"), "5:7": picture("own") }
      ]) {
        assert.deepStrictEqual(shownIn(within, pictures), [["7", "own"]])
      }
      assert.deepStrictEqual(shownIn(within, { "7:2": picture("other") }), [])
      const scaledInside = yield* inside(scaled, "2")
      assert.deepStrictEqual(failedIn(WorkflowView.withFailure(scaledInside, "-10")), [])
      assert.deepStrictEqual(shownIn(scaledInside, { "-10": picture("panel"), "2:-20": picture("out") }), [])
    })
  )
})

describe("WorkflowView.withHighlight", () => {
  it.effect("fades all but the nodes and groups it names, and the links between those", () =>
    Effect.gen(function* () {
      const view = yield* viewOf({
        ...grouped,
        links: [...grouped.links, [6, 1, 0, 4, 1, "MODEL"]],
        nodes: Array.map(grouped.nodes, (node) =>
          node.id === 4
            ? { ...node, inputs: [...(node.inputs ?? []), { name: "model", type: "MODEL", link: 6 }] }
            : node
        )
      })
      const lit = yield* WorkflowView.withHighlight(view, ["Prompts", "4"])
      assert.deepStrictEqual(idsOf({ nodes: strong(lit.nodes) }), ["2", "3", "4"])
      assert.deepStrictEqual(idsOf({ nodes: strong(lit.links) }), ["5"])
      assert.deepStrictEqual(titlesOf({ ...lit, groups: strong(lit.groups) }), ["Prompts"])
      // It shows all there is, and so does what an image of it opens as.
      assert.deepStrictEqual([idsOf(lit), lit.workflow], [idsOf(view), view.workflow])
      const unknown = yield* Effect.flip(WorkflowView.withHighlight(view, ["Prompts", "5"]))
      assert.strictEqual(unknown.given, "5")
    })
  )

  it.effect("finds a node that is in a subgraph by both of its ids, and no panel", () =>
    Effect.gen(function* () {
      const view = yield* inside(scaled, "2")
      for (const name of ["4", "2:4"]) {
        const { nodes } = yield* WorkflowView.withHighlight(view, [name])
        assert.deepStrictEqual(idsOf({ nodes: strong(nodes) }), ["4"])
      }
      for (const name of ["-10", "Inputs"]) {
        assert.strictEqual((yield* Effect.flip(WorkflowView.withHighlight(view, [name]))).given, name)
      }
    })
  )
})

describe("WorkflowView.withIds", () => {
  it.effect("puts its id on every node, but not on the panels of a subgraph", () =>
    Effect.gen(function* () {
      const { nodes } = WorkflowView.withIds(yield* inside(scaled, "2"))
      assert.deepStrictEqual(
        Array.map(nodes, ({ badge }) => badge),
        [Option.some("#4"), Option.none(), Option.none()]
      )
    })
  )
})
