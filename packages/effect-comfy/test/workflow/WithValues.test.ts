/**
 * A workflow in the editor's format that takes the values it ran with. Each case
 * checks what changed in the file; that the file then sends those values is
 * checked by `withValues` itself, and here once more.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Predicate, Record, Schema, String } from "effect"
import { Samples } from "../../src/testing/index.ts"
import { type ApiWorkflow, EditorWorkflow, NodeSpec } from "../../src/workflow/index.ts"

const specs = Effect.orDie(
  Effect.map(
    Schema.decodeEffect(NodeSpec.ObjectInfo)({
      ...Samples.objectInfo,
      Dreamer: {
        name: "Dreamer",
        input: { required: { prompt: ["STRING", { dynamicPrompts: true }], tags: ["COMBO", { multiselect: true }] } },
        output: ["IMAGE"]
      }
    }),
    (info) => NodeSpec.fromObjectInfo(info)
  )
)

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

type Values = Readonly<Record<string, Readonly<Record<string, unknown>>>>

// The workflow in this file with other values for some of its inputs, by the
// ids of the API format, and what it is without them.
const changed = Effect.fnUntraced(function* (file: unknown, values: Values) {
  const classes = yield* specs
  const editor = yield* EditorWorkflow.decode(file)
  const api = yield* EditorWorkflow.toApi(editor, classes)
  const ran = Record.map(api, (node, id) => ({ ...node, inputs: { ...node.inputs, ...values[id] } }))
  const after = yield* EditorWorkflow.withValues(editor, ran, classes)
  assert.deepStrictEqual(yield* EditorWorkflow.toApi(after, classes), ran)
  return { editor, after, api }
})

// What the nodes of a graph hold, by id.
const valuesIn = ({ nodes }: Pick<EditorWorkflow.EditorWorkflow, "nodes">) =>
  Record.fromEntries(Array.map(nodes, ({ id, widgets_values }) => [`${id}`, widgets_values]))

const withoutValues = (editor: EditorWorkflow.EditorWorkflow) => ({
  ...editor,
  nodes: Array.map(editor.nodes, ({ widgets_values: _, ...node }) => node)
})

const insideOf = ({ definitions }: EditorWorkflow.EditorWorkflow) =>
  valuesIn({ nodes: Array.flatMap(definitions?.subgraphs ?? [], ({ nodes }) => nodes) })

const scaler = (id: number, link: number) => ({
  id,
  type: "ImageScaleBy",
  inputs: [{ name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link }],
  widgets_values: ["area", 2, false]
})

// A subgraph whose first input feeds each of these inner nodes, and the root's
// nodes, which are of it.
const withSubgraph = (inner: ReadonlyArray<number>, nodes: ReadonlyArray<Readonly<Record<string, unknown>>>) => ({
  last_node_id: 20,
  nodes: Array.map(nodes, (node) => ({ type: "scale", ...node })),
  definitions: {
    subgraphs: [
      {
        id: "scale",
        name: "Scale",
        inputs: [{ name: "scale", type: "FLOAT" }],
        nodes: Array.map(inner, (id) => scaler(id, id)),
        links: Array.map(inner, (id) => ({
          id,
          origin_id: -10,
          origin_slot: 0,
          target_id: id,
          target_slot: 0,
          type: "FLOAT"
        }))
      }
    ]
  }
})

// What a node that saved its size like this holds with another height.
const sized = (saved: Readonly<Record<string, unknown>>) =>
  Effect.map(
    changed({ nodes: [{ id: 5, type: "EmptyLatentImage", ...saved }] }, { 5: { height: 768 } }),
    ({ after: { nodes } }) => Array.map(nodes, ({ id: _, type: __, ...node }) => node)[0]
  )

// Why this workflow cannot hold these values, with the inputs they are for.
const refusal = (file: unknown, values: Values) =>
  Effect.map(Effect.flip(changed(file, values)), ({ message }) => String.split(message, "\n"))

type Nodes = Readonly<Record<string, ApiWorkflow.ApiNode>>

const noNode = (node: string) => `Node ${node}'s class_type: the saved workflow has another node there, or none.`

const noWidget = (input: string) =>
  `${input}: the saved workflow has no widget that holds the value of this input alone.`

describe("withValues", () => {
  it.effect("writes a value into the node's own widget, and leaves all else as it was", () =>
    Effect.gen(function* () {
      const { after, editor } = yield* changed(Samples.txt2imgEditor, {
        3: { seed: 7, cfg: 4.5 },
        6: { text: "a fox" }
      })
      const [before, now] = [valuesIn(editor), valuesIn(after)]
      const { 3: sampler, 6: positive, ...others } = now
      assert.deepStrictEqual(positive, ["a fox"])
      // The seed's "control after generate" stays between the seed and the steps.
      const was = before["3"]
      assert.isTrue(Array.isArray(was) && Array.isArray(sampler) && was.length === sampler.length)
      assert.deepStrictEqual(
        sampler,
        Array.map(Array.isArray(was) ? was : [], (value, at) => ({ 0: 7, 3: 4.5 })[at] ?? value)
      )
      assert.deepStrictEqual(others, Record.remove(Record.remove(before, "3"), "6"))
      assert.deepStrictEqual(withoutValues(after), withoutValues(editor))
    })
  )

  it.effect("gives back the workflow itself when nothing changed", () =>
    Effect.gen(function* () {
      const { after, editor } = yield* changed(Samples.subgraphEditor, {})
      assert.strictEqual(after, editor)
    })
  )

  it.effect("writes a value in every way that the node saved it", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* sized({ widgets_values: [512, 512, 1] }), { widgets_values: [512, 768, 1] })
      assert.deepStrictEqual(
        yield* sized({ widgets_values: { width: 512, height: 512, batch_size: 1, preview: "x" } }),
        {
          widgets_values: { width: 512, height: 768, batch_size: 1, preview: "x" }
        }
      )
      assert.deepStrictEqual(
        yield* sized({
          widgets_values: [512, "own", 512, 1],
          // The script of a custom node added the second.
          widgets_values_named: { width: 512, added: "own", height: 512, batch_size: 1 }
        }),
        {
          widgets_values: [512, "own", 768, 1],
          widgets_values_named: { width: 512, added: "own", height: 768, batch_size: 1 }
        }
      )
      // A save with fewer values than the class has by now starts the others at their defaults.
      assert.deepStrictEqual(yield* sized({}), { widgets_values: [512, 768] })
    })
  )

  it.effect("writes a value where the editor reads it when the class gained a widget since the save", () =>
    Effect.gen(function* () {
      // Saved before the class had `height`, whose place in the list `batch_size` has.
      const node = { id: 5, type: "EmptyLatentImage" }
      const file = {
        nodes: [{ ...node, widgets_values: [768, 2], widgets_values_named: { width: 768, batch_size: 2 } }]
      }
      const saved = (values: Readonly<Record<string, unknown>>) =>
        Effect.map(changed(file, { 5: values }), ({ after }) =>
          Array.map(after.nodes, ({ widgets_values, widgets_values_named }) => [widgets_values, widgets_values_named])
        )
      assert.deepStrictEqual(yield* saved({ batch_size: 4 }), [[[768, 4], { width: 768, batch_size: 4 }]])
      assert.deepStrictEqual(yield* saved({ height: 640 }), [[[768, 2], { width: 768, batch_size: 2, height: 640 }]])
      // An older editor reads the list, and takes its second value for the height.
      const byPlace = yield* Effect.provideService(saved({ batch_size: 4 }), EditorWorkflow.NamedValuesRestore, false)
      assert.deepStrictEqual(byPlace, [[[768, 2, 4], { width: 768, batch_size: 4 }]])
    })
  )

  it.effect("writes the text that the editor sends as the prompt has it, and a list as it holds it", () =>
    Effect.gen(function* () {
      const file = { nodes: [{ id: 1, type: "Dreamer", widgets_values: ["a cat", []] }] }
      const { after } = yield* changed(file, { 1: { prompt: "a {fox|owl}", tags: { __value__: ["a", "b"] } } })
      assert.deepStrictEqual(valuesIn(after), { 1: ["a \\{fox\\|owl\\}", ["a", "b"]] })
    })
  )

  it.effect("writes into the PrimitiveNode that feeds a widget, and the widget", () =>
    Effect.gen(function* () {
      const file = {
        nodes: [
          { id: 1, type: "PrimitiveNode", widgets_values: [768, "fixed"] },
          {
            id: 5,
            type: "EmptyLatentImage",
            inputs: [{ name: "width", type: "INT", widget: { name: "width" }, link: 1 }],
            widgets_values: [768, 512, 1]
          }
        ],
        links: [[1, 1, 0, 5, 0, "INT"]]
      }
      const { after } = yield* changed(file, { 5: { width: 1024 } })
      assert.deepStrictEqual(valuesIn(after), { 1: [1024, "fixed"], 5: [1024, 512, 1] })
    })
  )

  it.effect("writes into the subgraph's node when its value counts, by place or by name", () =>
    Effect.gen(function* () {
      const { after } = yield* changed(Samples.subgraphEditor, { "2:4": { scale_by: 1.5, upscale_method: "bicubic" } })
      assert.deepStrictEqual([valuesIn(after)["2"], insideOf(after)], [[1.5], { 4: ["bicubic", 2, false] }])

      const named = withSubgraph([4], [{ id: 1, widgets_values: [3], widgets_values_named: { scale: 3 } }])
      const [node] = (yield* changed(named, { "1:4": { scale_by: 1.5 } })).after.nodes
      assert.deepStrictEqual([node?.widgets_values, node?.widgets_values_named], [[1.5], { scale: 1.5 }])
    })
  )

  it.effect("writes into the node inside when the subgraph's node has no value of its own", () =>
    Effect.gen(function* () {
      const { after } = yield* changed(withSubgraph([4], [{ id: 1 }]), { "1:4": { scale_by: 1.5 } })
      assert.isFalse(Predicate.hasProperty(after.nodes[0], "widgets_values"))
      assert.deepStrictEqual(insideOf(after), { 4: ["area", 1.5, false] })
    })
  )

  it.effect("writes into the list of a subgraph's node that an older editor saved", () =>
    Effect.gen(function* () {
      const editor = withSubgraph(
        [4],
        [
          {
            id: 1,
            properties: {
              proxyWidgets: [
                ["4", "upscale_method"],
                ["4", "scale_by"]
              ]
            },
            widgets_values: ["area", 3]
          }
        ]
      )
      const { after } = yield* changed(editor, { "1:4": { scale_by: 1.5, upscale_method: "bicubic" } })
      assert.deepStrictEqual(valuesIn(after), { 1: ["bicubic", 1.5] })
    })
  )

  it.effect("writes a subgraph's text as it is, since the editor sends it so", () =>
    Effect.gen(function* () {
      const inner = {
        id: 4,
        type: "Dreamer",
        inputs: [{ name: "prompt", type: "STRING", widget: { name: "prompt" }, link: 4 }]
      }
      const file = withSubgraph([4], [{ id: 1 }])
      const texts = { ...file, definitions: { subgraphs: Array.map(file.definitions.subgraphs, (each) => ({ ...each, nodes: [{ ...inner, widgets_values: ["a cat", []] }] })) } } // prettier-ignore
      const { after } = yield* changed(texts, { "1:4": { prompt: "a {fox|owl}" } })
      assert.deepStrictEqual(insideOf(after), { 4: ["a {fox|owl}", []] })
    })
  )

  it.effect("writes into the value that the editor set aside for an input, which counts first", () =>
    Effect.gen(function* () {
      const aside = [
        { originalEntry: ["-1", "scale"], hostValue: 3, reason: "missingSourceNode" },
        { originalEntry: ["9", "gone"], reason: "missingSourceNode" }
      ]
      const after = [{ ...aside[0], hostValue: 1.5 }, aside[1]]
      for (const { saved, now, list, listNow } of [
        { saved: aside, now: after, list: [3], listNow: [1.5] },
        { saved: yield* encodeJson(aside), now: yield* encodeJson(after), list: [3], listNow: [1.5] },
        // A list with no place for the value stays as it was.
        { saved: aside, now: after, list: [], listNow: [] }
      ]) {
        const properties = { proxyWidgetErrorQuarantine: saved }
        const file = withSubgraph([4], [{ id: 1, properties, widgets_values: list }])
        const [node] = (yield* changed(file, { "1:4": { scale_by: 1.5 } })).after.nodes
        assert.deepStrictEqual(node?.["properties"], { proxyWidgetErrorQuarantine: now })
        assert.deepStrictEqual(node?.widgets_values, listNow)
      }
    })
  )

  it.effect("leaves the inputs of a subgraph's node alone that it has no value for", () =>
    Effect.gen(function* () {
      const inputs = [
        { name: "method", type: "COMBO" },
        { name: "scale", type: "FLOAT" }
      ]
      const inner = {
        ...scaler(4, 2),
        inputs: [
          { name: "upscale_method", type: "COMBO", widget: { name: "upscale_method" }, link: 1 },
          { name: "scale_by", type: "FLOAT", widget: { name: "scale_by" }, link: 2 }
        ]
      }
      const links = Array.map(inputs, ({ type }, slot) => ({
        id: slot + 1,
        origin_id: -10,
        origin_slot: slot,
        target_id: 4,
        target_slot: slot,
        type
      }))
      const proxyWidgetErrorQuarantine = [{ originalEntry: ["-1", "scale"], hostValue: 3, reason: "missingSourceNode" }]
      const file = {
        nodes: [{ id: 1, type: "scale", properties: { proxyWidgetErrorQuarantine } }],
        definitions: { subgraphs: [{ id: "scale", name: "Scale", inputs, nodes: [inner], links }] }
      }
      const { after } = yield* changed(file, { "1:4": { scale_by: 4 } })
      const [node] = after.nodes
      assert.isFalse(Predicate.hasProperty(node, "widgets_values"))
      assert.deepStrictEqual(node?.["properties"], {
        proxyWidgetErrorQuarantine: [{ ...proxyWidgetErrorQuarantine[0], hostValue: 4 }]
      })
      assert.deepStrictEqual(insideOf(after), { 4: ["area", 2, false] })
    })
  )

  it.effect("writes by position for an editor that reads so, whatever the input was called", () =>
    Effect.gen(function* () {
      const node = { id: 1, widgets_values: [3], widgets_values_named: { factor: 3 } }
      const { after } = yield* Effect.provideService(
        changed(withSubgraph([4], [node]), { "1:4": { scale_by: 1.5 } }),
        EditorWorkflow.NamedValuesRestore,
        false
      )
      assert.deepStrictEqual(valuesIn(after), { 1: [1.5] })
    })
  )

  it.effect("keeps two nodes of one subgraph apart", () =>
    Effect.gen(function* () {
      const file = withSubgraph(
        [4],
        [
          { id: 1, widgets_values: [3] },
          { id: 2, widgets_values: [3] }
        ]
      )
      const { after } = yield* changed(file, { "2:4": { scale_by: 1.5 } })
      assert.deepStrictEqual(valuesIn(after), { 1: [3], 2: [1.5] })
    })
  )

  it.effect("has the ids that the editor gives when nodes share one", () =>
    Effect.gen(function* () {
      const file = {
        last_node_id: 7,
        nodes: [
          { id: 5, type: "EmptyLatentImage", widgets_values: [512, 512, 1] },
          { id: 5, type: "EmptyLatentImage", widgets_values: [512, 512, 1] }
        ]
      }
      const { after } = yield* changed(file, { 8: { width: 1024 } })
      assert.deepStrictEqual(valuesIn(after), { 5: [512, 512, 1], 8: [1024, 512, 1] })
    })
  )

  it.effect("refuses values that the workflow cannot hold, with every input they are for", () =>
    Effect.gen(function* () {
      // One widget for two inputs, of which one has another value.
      const shared = withSubgraph([4, 5], [{ id: 1, widgets_values: [3] }])
      const { after } = yield* changed(shared, { "1:4": { scale_by: 1.5 }, "1:5": { scale_by: 1.5 } })
      assert.deepStrictEqual(valuesIn(after), { 1: [1.5] })
      assert.deepStrictEqual(yield* refusal(shared, { "1:4": { scale_by: 1.5 } }), [
        noWidget("Node 1:5 (ImageScaleBy)'s scale_by")
      ])
      // An input that is linked, and one that the class does not have.
      assert.deepStrictEqual(yield* refusal(Samples.txt2imgEditor, { 3: { model: ["9", 0], nope: 1 } }), [
        noWidget("Node 3 (KSampler)'s model"),
        noWidget("Node 3 (KSampler)'s nope")
      ])
      // Another class, a node more and a node less.
      const other = Effect.fnUntraced(function* (change: (api: Nodes) => Nodes) {
        const classes = yield* specs
        const editor = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
        const api = yield* EditorWorkflow.toApi(editor, classes)
        const error = yield* Effect.flip(EditorWorkflow.withValues(editor, change(api), classes))
        return error.message
      })
      const extra = { class_type: "Extra", inputs: {} }
      assert.strictEqual(yield* other((api) => ({ ...api, 9: extra })), noNode("9 (Extra)"))
      assert.strictEqual(yield* other((api) => ({ ...api, 99: extra })), noNode("99 (Extra)"))
      assert.strictEqual(yield* other((api) => Record.remove(api, "9")), noNode("9 (SaveImage)"))
      // A text that the editor cannot send.
      const dreamer = { nodes: [{ id: 1, type: "Dreamer", widgets_values: ["a cat", []] }] }
      const [reason] = yield* refusal(dreamer, { 1: { prompt: "ends in \\" } })
      assert.match(reason ?? "", /^Node 1 \(Dreamer\)'s prompt/)
      assert.notStrictEqual(reason, noWidget("Node 1 (Dreamer)'s prompt"))
    })
  )
})
