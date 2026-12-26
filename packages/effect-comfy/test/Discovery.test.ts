/** What a client learns of a ComfyUI before it makes anything: what it runs on, its models and its node classes. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record } from "effect"
import { ComfyClient, ComfyError, type ComfySchema } from "../src/index.ts"
import { envWith } from "./runs.ts"

const image = { input: { required: { image: ["IMAGE", {}] } }, output: ["IMAGE"], output_node: false }

const objectInfo = {
  Zoom: { ...image, name: "Zoom", category: null },
  Blur: {
    ...image,
    name: "Blur",
    display_name: "Soft Focus",
    category: "Filters/lens",
    description: "Makes edges vague",
    python_module: "custom_nodes.lens",
    input: { required: { image: ["IMAGE", {}] }, optional: { radius: ["INT", {}] } }
  },
  KeepImage: { ...image, name: "KeepImage", category: "image", output: [], output_node: true },
  KeepFilter: { ...image, name: "KeepFilter", category: "filters", output: [], output_node: true }
}

const models = { loras: ["ink.safetensors"], checkpoints: [], embeddings: ["vague.pt"] }

layer(envWith({ objectInfo, models }))("A ComfyUI", (test) => {
  test.effect("tells what it runs on, and which models it has", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { devices, system } = yield* comfy("GetSystemStats")
      assert.deepStrictEqual([system.os, Array.map(devices, ({ type }) => type)], ["posix", ["cuda"]])
      assert.sameMembers([...(yield* comfy("ListModelFolders"))], Record.keys(models))
      assert.deepStrictEqual(yield* comfy("ListModels", { folder: "loras" }), models.loras)
      assert.deepStrictEqual(yield* comfy("ListModels", { folder: "checkpoints" }), [])
      const missing = yield* Effect.flip(comfy("ListModels", { folder: "nope" }))
      assert.instanceOf(missing, ComfyError.ComfyRequestError)
      assert.deepStrictEqual([missing.status, missing.message], [404, 'ComfyUI has no model folder named "nope"'])
      assert.deepStrictEqual(yield* comfy("ListEmbeddings"), ["vague"])
    })
  )

  test.effect("tells of all its node classes, or of one", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.sameMembers(Record.keys(yield* comfy("GetObjectInfo", {})), Record.keys(objectInfo))
      const one = yield* comfy("GetObjectInfo", { nodeClass: "Blur" })
      assert.deepStrictEqual(Record.keys(one), ["Blur"])
      assert.strictEqual(one["Blur"]?.display_name, "Soft Focus")
    })
  )

  test.effect.each<
    readonly [
      asked: {
        readonly query?: string
        readonly category?: string
        readonly outputOnly?: boolean
        readonly limit?: number
      },
      found: ReadonlyArray<string>,
      total?: number
    ]
  >([
    [{}, ["Blur", "KeepFilter", "KeepImage", "Zoom"]],
    [{ query: "zOO" }, ["Zoom"]],
    // By its name, its shown name, its category and its description.
    [{ query: "blur" }, ["Blur"]],
    [{ query: " soft focus " }, ["Blur"]],
    [{ query: "filter" }, ["Blur", "KeepFilter"]],
    [{ query: "vague" }, ["Blur"]],
    [{ query: "nothing" }, []],
    [{ category: " FILTERS " }, ["Blur", "KeepFilter"]],
    [{ category: "filters/" }, ["Blur"]],
    [{ category: "lens" }, []],
    [{ outputOnly: true }, ["KeepFilter", "KeepImage"]],
    [{ outputOnly: true, category: "filters" }, ["KeepFilter"]],
    [{ limit: 2 }, ["Blur", "KeepFilter"], 4]
  ])("finds its node classes by %j: %j", ([asked, found, total = found.length]) =>
    Effect.gen(function* () {
      const result = yield* (yield* ComfyClient.ComfyClient)("SearchNodes", asked)
      assert.deepStrictEqual([Array.map(result.nodes, ({ name }) => name), result.total], [found, total])
    })
  )

  test.effect("tells of the classes it finds what a caller needs to choose one", () =>
    Effect.gen(function* () {
      const { nodes } = yield* (yield* ComfyClient.ComfyClient)("SearchNodes", {})
      const summaries: ReadonlyArray<ComfySchema.NodeSummary | undefined> = [
        {
          name: "Blur",
          displayName: "Soft Focus",
          category: "Filters/lens",
          description: "Makes edges vague",
          module: "custom_nodes.lens",
          outputNode: false,
          inputs: ["image", "radius"],
          outputs: ["IMAGE"]
        },
        { name: "Zoom", displayName: "Zoom", category: "", outputNode: false, inputs: ["image"], outputs: ["IMAGE"] }
      ]
      assert.deepStrictEqual([nodes[0], nodes[3]], summaries)
    })
  )
})
