/**
 * Changing a workflow that someone saved: finding its nodes, adding others onto
 * it, and putting one between an output and what reads it. And what `graph` does
 * with the nodes it has: `memo` and `scope`.
 */
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Record, Result } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
import * as Nodes from "../fixtures/nodes.ts"
import { titleOf } from "./canonical.ts"
import { LoraLoader, saved, type Workflow } from "./workflows.ts"

const loader = Result.getOrThrow(Graph.findSingle(saved, Nodes.CheckpointLoaderSimple))

describe("Graph.findSingle", () => {
  it.each<readonly [what: string, found: Result.Result<Graph.Added, ApiWorkflow.SingleNodeNotFound>, id: string]>([
    ["the one of a class", Graph.findSingle(saved, Nodes.CheckpointLoaderSimple), "4"],
    ["the one with a title", Graph.findSingle(saved, Nodes.CLIPTextEncode, { title: "Negative" }), "7"],
    ["the one a filter takes", Graph.findSingle(saved, Nodes.CLIPTextEncode, (_, id) => id === "6"), "6"]
  ])("finds %s", (_what, found, id) => {
    assert.deepStrictEqual(
      Result.map(found, (node) => Graph.nodeId(node)),
      Result.succeed(id)
    )
  })

  it.each<
    readonly [
      what: string,
      found: Result.Result<Graph.Added, ApiWorkflow.SingleNodeNotFound>,
      ids: ReadonlyArray<string>
    ]
  >([
    ["there is none", Graph.findSingle(saved, LoraLoader), []],
    ["there are several", Graph.findSingle(saved, Nodes.CLIPTextEncode), ["6", "7"]],
    ["the one with the title is of another class", Graph.findSingle(saved, Nodes.VAEDecode, { title: "KSampler" }), []]
  ])("fails with the ids it found when %s", (_what, found, ids) => {
    assert.deepStrictEqual(
      Result.mapError(
        Result.map(found, () => []),
        (error) => error.ids
      ),
      Result.fail(ids)
    )
  })
})

// What each node of a class reads its model from, by the node's id.
const models = (workflow: Workflow) =>
  Record.map(
    Record.filter(workflow, ({ inputs }) => Record.has(inputs, "model")),
    ({ inputs }) => inputs["model"]
  )

// Builds onto the saved workflow, and what that changed in it.
const changing = (define: (graph: Graph.Builder) => void) => {
  const before = structuredClone(saved)
  const workflow = Graph.build(define, { onto: saved })
  assert.deepStrictEqual(saved, before)
  const { added, changed, removed } = ApiWorkflow.diff(saved, workflow)
  assert.deepStrictEqual(removed, [])
  return { workflow, added, changed: Array.map(changed, ({ before: id, inputs }) => ({ id, inputs })) }
}

describe("Graph.build onto a workflow", () => {
  it("adds nodes that read the workflow's, and changes neither those nor the workflow it was given", () => {
    const { added, changed, workflow } = changing((graph) => {
      graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })
    })
    assert.deepStrictEqual({ added, changed }, { added: ["1"], changed: [] })
    assert.deepStrictEqual(models(workflow)["1"], ["4", 0])
  })

  it("adds called nodes too, whose ids compile gives", () => {
    const image = Result.getOrThrow(Graph.findSingle(saved, Nodes.VAEDecode))
    const { ids, workflow } = Graph.compile(
      { larger: Nodes.SaveImage({ images: Nodes.ImageScaleBy({ image, scale_by: 2 }) }) },
      { onto: saved }
    )
    assert.deepStrictEqual(ids, { larger: "2" })
    assert.deepStrictEqual(workflow["1"]?.inputs["image"], ["8", 0])
    const { added, changed, removed } = ApiWorkflow.diff(saved, workflow)
    assert.deepStrictEqual({ added, changed, removed }, { added: ["1", "2"], changed: [], removed: [] })
  })
})

describe("graph.replaceUses", () => {
  it.each<readonly [how: string, lora: (graph: Graph.Builder) => Graph.Output<"MODEL">]>([
    ["added", (graph) => graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })],
    ["called", () => LoraLoader({ model: loader.MODEL, lora_name: "a.safetensors" })]
  ])("puts a node that is %s between an output and what reads it, and changes nothing else", (_how, lora) => {
    const { added, changed, workflow } = changing((graph) => graph.replaceUses(loader.MODEL, lora(graph)))
    assert.deepStrictEqual(models(workflow), { "1": ["4", 0], "3": ["1", 0] })
    assert.deepStrictEqual(
      { added, changed },
      { added: ["1"], changed: [{ id: "3", inputs: [{ input: "model", before: ["4", 0], after: ["1", 0] }] }] }
    )
  })

  it("replaces one output of a node, not its others", () => {
    const { changed } = changing((graph) => {
      const other = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "other.safetensors" })
      graph.replaceUses(loader.CLIP, other.CLIP)
    })
    assert.deepStrictEqual(
      changed,
      Array.map(["6", "7"], (id) => ({ id, inputs: [{ input: "clip", before: ["4", 1], after: ["1", 1] }] }))
    )
  })

  it("makes no loop of the nodes the new output comes from, and leaves one added afterwards as it was given", () => {
    const { workflow } = changing((graph) => {
      const first = graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })
      const second = graph.add(LoraLoader, { model: first, lora_name: "b.safetensors" })
      graph.replaceUses(loader.MODEL, second)
      graph.add(LoraLoader, { model: loader.MODEL, lora_name: "c.safetensors" })
    })
    assert.deepStrictEqual(models(workflow), { "1": ["4", 0], "2": ["1", 0], "3": ["2", 0], "10": ["4", 0] })

    // Again, with a node that the workflow has by now.
    const second = Graph.findSingle(workflow, LoraLoader, ({ inputs }) => inputs["lora_name"] === "b.safetensors")
    const again = Graph.build((graph) => graph.replaceUses(loader.MODEL, Result.getOrThrow(second)), { onto: workflow })
    assert.deepStrictEqual(models(again), { "1": ["4", 0], "2": ["1", 0], "3": ["2", 0], "10": ["2", 0] })
  })
})

const base = { ckpt_name: "base.safetensors" }

describe("graph.memo", () => {
  it("gives the node that has the same class and inputs, whatever its title or how it was added", () => {
    const { result } = Graph.buildWith((graph) => {
      const added = graph.add(Nodes.CheckpointLoaderSimple, base)
      const again = graph.memo(Nodes.CheckpointLoaderSimple, base, { title: "Other" })
      const other = graph.memo(Nodes.CheckpointLoaderSimple, { ckpt_name: "other.safetensors" })
      // The same text, of the one loader and the other.
      const prompts = Array.map([added, again, other], ({ CLIP: clip }) =>
        graph.memo(Nodes.CLIPTextEncode, { text: "a cat", clip })
      )
      return Array.map([added, again, other, ...prompts], (node) => Graph.nodeId(node))
    })
    assert.deepStrictEqual(result, ["1", "1", "2", "3", "3", "4"])
  })

  it("titles a node it adds, and gives the first of two that are alike", () => {
    const { result, workflow } = Graph.buildWith((graph) => {
      graph.scope("load", (scoped) => scoped.memo(Nodes.CheckpointLoaderSimple, base, { title: "Base" }))
      graph.add(Nodes.CheckpointLoaderSimple, base)
      return graph.memo(Nodes.CheckpointLoaderSimple, base)
    })
    assert.strictEqual(Graph.nodeId(result), "1")
    assert.deepStrictEqual(
      Array.map(Record.values(workflow), (node) => titleOf(node)),
      ["load/Base", "Load Checkpoint"]
    )
  })

  it("gives a called node that another reads", () => {
    const { result } = Graph.buildWith((graph) => {
      graph.add(Nodes.SaveImage, { images: Nodes.LoadImage({ image: "cat.png" }).IMAGE })
      return Graph.nodeId(graph.memo(Nodes.LoadImage, { image: "cat.png" }))
    })
    assert.strictEqual(result, "1")
  })

  it("finds the nodes of the workflow built onto", () => {
    const { result, workflow } = Graph.buildWith(
      (graph) => graph.memo(Nodes.CheckpointLoaderSimple, { ckpt_name: "v1-5-pruned-emaonly.safetensors" }),
      { onto: saved }
    )
    assert.strictEqual(Graph.nodeId(result), "4")
    assert.deepStrictEqual(workflow, saved)
  })

  it("compares nodes by the inputs they have now, in any order", () => {
    const Switch = Graph.node("Switch", { inputs: { slot: Graph.dynamic("COMFY_DYNAMICSLOT_V3") }, outputs: [] })
    const { result } = Graph.buildWith((graph) => {
      const first = graph.memo(Nodes.CheckpointLoaderSimple, base)
      const read = { model: first.MODEL, lora_name: "a.safetensors" }
      const lora = graph.memo(LoraLoader, read)
      const other = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "other.safetensors" })
      graph.replaceUses(first.MODEL, other.MODEL)
      return Array.map(
        [
          lora,
          graph.memo(LoraLoader, { ...read, model: other.MODEL }),
          graph.memo(LoraLoader, read),
          graph.memo(Switch, { "slot.a": 1, "slot.b": 2 }),
          graph.memo(Switch, { "slot.b": 2, "slot.a": 1 }),
          graph.memo(Switch, { "slot.a": 2, "slot.b": 1 })
        ],
        (node) => Graph.nodeId(node)
      )
    })
    assert.deepStrictEqual(result, ["2", "2", "4", "5", "5", "6"])
  })
})

describe("graph.scope", () => {
  it("puts the titles of the nodes added in it under its name and the scopes around it, and gives what its function gives", () => {
    const { result, workflow } = Graph.buildWith((graph) => {
      const photo = graph.scope("load", (scoped) => scoped.add(Nodes.LoadImage, { image: "cat.png" }))
      graph.scope("upscale", (upscale) => {
        upscale.add(Nodes.ImageScaleBy, { image: photo.IMAGE })
        upscale.scope("second", (second) => second.node("ImageInvert", { image: photo.IMAGE }, { title: "Invert" }))
      })
      graph.add(Nodes.SaveImage, { images: photo.IMAGE })
      return photo
    })
    assert.strictEqual(Graph.nodeId(result.MASK), "1")
    assert.deepStrictEqual(
      Array.map(Record.values(workflow), (node) => titleOf(node)),
      ["load/Load Image", "upscale/Upscale Image By", "upscale/second/Invert", "Save Image"]
    )
  })
})

// Never run: each line is checked by the compiler.
export const typed = () => {
  expectTypeOf(loader.CLIP).toEqualTypeOf<Graph.Output<"CLIP">>()
  return Graph.build(
    (graph) => {
      const lora = graph.add(LoraLoader, { model: loader.MODEL, lora_name: "a.safetensors" })
      // @ts-expect-error a CLIP the workflow has does not go where a MODEL goes
      graph.add(LoraLoader, { model: loader.CLIP, lora_name: "a.safetensors" })
      // @ts-expect-error what reads a CLIP does not read a MODEL
      graph.replaceUses(loader.CLIP, lora)
    },
    { onto: saved }
  )
}
