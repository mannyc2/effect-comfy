/**
 * An input of a subgraph for a choice whose options add inputs, or for a list
 * that grows. What each test expects is what ComfyUI 0.48's editor
 * (ComfyUI_frontend 1.61.13) made of the file and sent for it, but where the
 * editor loses something that the file has: the test says so then.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, String } from "effect"
import { EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"
import * as Unfolding from "./unfolding.ts"

const classes = Effect.map(Schema.decodeEffect(NodeSpec.ObjectInfo)(Unfolding.definitions), (info) =>
  NodeSpec.fromObjectInfo(info)
)

/** The names of a node's inputs, each that is linked with the node at the other end. */
const inputsOf = ({ links = [] }: Pick<EditorWorkflow.Subgraph, "links">, { inputs = [] }: EditorWorkflow.Node) => {
  const origins = Record.fromEntries(
    Array.map(links, (each) =>
      "origin_id" in each ? [`${each.id}`, `${each.origin_id}`] : [`${each[0]}`, `${each[1]}`]
    )
  )
  return Array.map(inputs, ({ link, name }) =>
    Option.match(Record.get(origins, `${link}`), { onNone: () => name, onSome: (origin) => `${name} < ${origin}` })
  )
}

/** The inputs of the subgraph's node (5) and of each node inside, the widgets of the former and what the latter send. */
const made = Effect.fnUntraced(function* (file: unknown) {
  const known = yield* classes
  const editor = yield* EditorWorkflow.decode(file)
  const opened = yield* EditorWorkflow.normalize(editor, known)
  // There is nothing left to do then.
  assert.deepStrictEqual(yield* EditorWorkflow.normalize(opened, known), opened)
  const host = yield* Effect.fromOption(Array.findFirst(opened.nodes, ({ id }) => id === 5))
  const widgets = yield* Effect.fromOption(Record.get(yield* EditorWorkflow.widgets(editor, known), "5"))
  const prompt = yield* EditorWorkflow.toApi(editor, known)
  return {
    host: inputsOf(opened, host),
    inside: Array.flatMap(opened.definitions?.subgraphs ?? [], (graph) =>
      Array.map(graph.nodes, (node) => inputsOf(graph, node))
    ),
    widgets: Array.map(widgets, ({ name, value }) => [name, Option.getOrNull(value)]),
    sent: Record.map(
      Record.filter(prompt, (_, id) => String.includes(id, ":")),
      ({ inputs }) => inputs
    )
  }
})

const linkedModel = ["prompt", "model < -10"]

const ofOption = (engine: string) => [
  engine,
  `${engine}.size`,
  `${engine}.images`,
  `${engine}.images.image_1 < 1`,
  `${engine}.images.image_2`,
  `${engine}.seed`,
  `${engine}.color`,
  `${engine}.watermark`
]

const sentByOption = {
  prompt: "a fox",
  model: "5.0 pro",
  "model.size": "4K",
  "model.images.image_1": ["1", 0],
  "model.seed": 77,
  "model.color": "#336699",
  "model.watermark": true
}

describe("An input of a subgraph that adds others", () => {
  it.effect("adds those of the option that the subgraph's node holds there, and none on the node inside", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* made(Unfolding.chosen), {
        host: ofOption("engine"),
        inside: [linkedModel],
        // Three options were there, one after the other: the class's first, the one inside and its own.
        widgets: [
          ["engine", "5.0 pro"],
          ["engine.size", "4K"],
          ["engine.seed", 77],
          ["engine.color", "#336699"],
          ["engine.watermark", true],
          ["control_after_generate", "fixed"],
          ["control_after_generate", "increment"],
          ["control_after_generate", "decrement"]
        ],
        sent: { "5:21": sentByOption }
      })
      const several = yield* made(Unfolding.several)
      assert.deepStrictEqual(several.inside, [linkedModel, linkedModel])
      assert.deepStrictEqual(several.sent, { "5:21": sentByOption, "5:22": sentByOption })
    })
  )

  it.effect("starts with the option of the node inside, and its values as long as it holds no other", () =>
    Effect.gen(function* () {
      const inside = { prompt: "a fox", model: "5.5", "model.seed": 7 }
      const untold = yield* made(Unfolding.untold)
      assert.deepStrictEqual(untold.host, ["engine", "engine.seed"])
      assert.deepStrictEqual(untold.sent, { "5:21": inside })
      assert.deepStrictEqual((yield* made(Unfolding.agreeing)).sent, { "5:21": inside })
      const other = yield* made(Unfolding.positioned)
      assert.deepStrictEqual(other.host, [
        "engine",
        "engine.size",
        "engine.images",
        "engine.images.image_1",
        "engine.seed",
        "engine.color",
        "engine.watermark"
      ])
      assert.deepStrictEqual(other.sent["5:21"], {
        prompt: "a fox",
        model: "5.0 pro",
        "model.size": "2K",
        "model.seed": 42,
        "model.color": "#ffffff",
        "model.watermark": false
      })
    })
  )

  it.effect("takes those of another option off the subgraph's node, with their links", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* made(Unfolding.emptied), {
        host: ["engine"],
        inside: [linkedModel],
        widgets: [
          ["engine", "4.5"],
          ["control_after_generate", "randomize"],
          ["control_after_generate", "randomize"]
        ],
        sent: { "5:21": { prompt: "a fox", model: "4.5" } }
      })
    })
  )

  it.effect("finds what is linked to them wherever the file lists them", () =>
    Effect.gen(function* () {
      const scattered = yield* made(Unfolding.scattered)
      assert.deepStrictEqual(
        scattered.host,
        Array.map(ofOption("engine"), (name) => (name === "engine.seed" ? "engine.seed < 2" : name))
      )
      assert.deepStrictEqual(scattered.sent["5:21"]?.["model.images.image_1"], ["1", 0])
      assert.deepStrictEqual(scattered.sent["5:21"]?.["model.seed"], ["2", 0])
    })
  )

  it.effect("adds an item to a list that grows for each that is linked, and an empty one", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* made(Unfolding.listed), {
        host: ["pictures", "pictures.image0 < 1", "pictures.image1 < 2", "pictures.image2"],
        inside: [["images < -10"]],
        widgets: [],
        sent: { "5:41": { "images.image0": ["1", 0], "images.image1": ["2", 0] } }
      })
      // The editor saves both of an option's, but links only the first again when it opens the file.
      const crowded = yield* made(Unfolding.crowded)
      assert.deepStrictEqual(
        Array.filter(crowded.host, (name) => String.startsWith(name, "engine.images")),
        ["engine.images", "engine.images.image_1 < 1", "engine.images.image_2 < 2", "engine.images.image_3"]
      )
      assert.deepStrictEqual(crowded.sent["5:21"]?.["model.images.image_2"], ["2", 0])
    })
  )

  it.effect("hands them on to a node in a subgraph in the subgraph", () =>
    Effect.gen(function* () {
      const nested = yield* made(Unfolding.nested)
      assert.deepStrictEqual(nested.host, ofOption("how"))
      assert.deepStrictEqual(nested.inside, [["engine < -10"], linkedModel])
      // The editor shows them all, and then sends the choice alone.
      assert.deepStrictEqual(nested.sent, { "5:31:21": sentByOption })
    })
  )

  it.effect("leaves them on the node inside while something in there is linked to one of them", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* made(Unfolding.kept), {
        host: ["picture < 1", "engine"],
        inside: [
          [
            "prompt",
            "model < -10",
            "model.size",
            "model.images",
            "model.images.image_1 < -10",
            "model.images.image_2",
            "model.seed",
            "model.color",
            "model.watermark"
          ]
        ],
        widgets: [["engine", "5.0 pro"]],
        sent: {
          "5:21": {
            prompt: "a fox",
            model: "5.0 pro",
            "model.size": "1K",
            "model.images.image_1": ["1", 0],
            "model.seed": 7,
            "model.color": "#ffffff",
            "model.watermark": false
          }
        }
      })
    })
  )

  it.effect("reads the list of an older file, which has a value for each input of the subgraph alone", () =>
    Effect.gen(function* () {
      const older = yield* made(Unfolding.older)
      // The editor gives the second value to the first input of the option, and none to `words`.
      assert.deepStrictEqual(older.sent["5:21"], {
        prompt: "a cat",
        model: "5.0 pro",
        "model.size": "2K",
        "model.seed": 42,
        "model.color": "#ffffff",
        "model.watermark": false
      })
    })
  )

  it.effect("goes by the names of the values, even when the editor is told to go by their places", () =>
    Effect.gen(function* () {
      const values = ["5.0 pro", "4K", 77, "#336699", true]
      const placed = {
        ...Unfolding.chosen,
        nodes: Array.map(Unfolding.chosen.nodes, (node) => (node.id === 5 ? { ...node, widgets_values: values } : node))
      }
      const byPlace = yield* Effect.provideService(made(placed), EditorWorkflow.NamedValuesRestore, false)
      assert.deepStrictEqual(byPlace, yield* made(Unfolding.chosen))
    })
  )

  it.effect("keeps them on the subgraph's node where only that node is taken from the workflow", () =>
    Effect.gen(function* () {
      const whole = yield* made(Unfolding.chosen)
      const editor = yield* EditorWorkflow.decode(Unfolding.chosen)
      const part = yield* made(EditorWorkflow.pick(editor, { nodes: ["5"], groups: [] }))
      assert.deepStrictEqual(part.widgets, whole.widgets)
      // Only the picture's link is cut.
      assert.deepStrictEqual(
        part.host,
        Array.map(whole.host, (name) => String.replace(name, " < 1", ""))
      )
    })
  )
})
