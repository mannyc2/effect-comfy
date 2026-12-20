import { NodeServices } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Record, Result, Schema } from "effect"
import { Graph } from "../../src/graph/index.ts"
import { txt2img, upscale } from "../../src/testing/Samples.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
import * as ApiGraph from "../../src/workflow/internal/apiGraph.ts"
import * as Nodes from "../fixtures/nodes.ts"
import * as Recording from "../recorded/Recording.ts"

type Workflow = Record<string, ApiWorkflow.ApiNode>

// The samples are known to decode; a failure there is a broken test, not a result.
const nodesOf = (workflow: unknown) => Effect.orDie(Schema.decodeUnknownEffect(ApiWorkflow.Nodes)(workflow))

const ok = <A, E>(result: Result.Result<A, E>): A =>
  Result.getOrElse(result, (error) => assert.fail(`expected a success, got ${String(error)}`))

const failure = <A, E>(result: Result.Result<A, E>): E =>
  Result.match(result, {
    onFailure: (error) => error,
    onSuccess: () => assert.fail("expected a failure")
  })

const ids = (entries: ReadonlyArray<readonly [id: string, node: ApiWorkflow.ApiNode]>) =>
  Array.map(entries, ([id]) => id)

// `_meta` is ComfyUI's key, read in this one place.
const metaOf = (node: ApiWorkflow.ApiNode | undefined) => {
  const { _meta: meta } = node ?? { _meta: undefined }
  return meta
}

const titleOf = (node: ApiWorkflow.ApiNode | undefined) => metaOf(node)?.title

const node = (classType: string, inputs: Readonly<Record<string, unknown>>, title?: string): ApiWorkflow.ApiNode =>
  Predicate.isUndefined(title) ? { class_type: classType, inputs } : { class_type: classType, inputs, _meta: { title } }

// The workflow with each node under the id `rename` gives it, its links
// renamed too, in the reverse order: ids that are no integers keep the order
// they are written in.
const renumber = (workflow: ApiWorkflow.Nodes, rename: (id: string) => string): Workflow =>
  Record.fromEntries(
    Array.reverse(
      Array.map(
        Record.toEntries(workflow),
        ([id, each]) =>
          [
            rename(id),
            {
              ...each,
              inputs: Record.map(each.inputs, (value) =>
                ApiGraph.isLink(value) ? [rename(value[0]), value[1]] : value
              )
            }
          ] as const
      )
    )
  )

const renamed = (id: string) => `n${id}`

const isUnchanged = (changes: ApiWorkflow.Diff) =>
  changes.changed.length === 0 && changes.added.length === 0 && changes.removed.length === 0

interface Text2Image {
  readonly ids?: Graph.Ids
  readonly seed?: number
  readonly positive?: string
  readonly lora?: boolean
}

// The default text-to-image workflow, built, with what a test changes in it.
const text2image = (options: Text2Image = {}) =>
  Graph.buildWith(
    (graph) => {
      const checkpoint = graph.add(Nodes.CheckpointLoaderSimple, { ckpt_name: "v1-5-pruned-emaonly.safetensors" })
      const lora =
        options.lora === true
          ? Option.some(
              graph.node("LoraLoaderModelOnly", {
                model: checkpoint.MODEL,
                lora_name: "style.safetensors",
                strength_model: 0.8
              })
            )
          : Option.none()
      const positive = graph.add(
        Nodes.CLIPTextEncode,
        { text: options.positive ?? "a cat in a hat", clip: checkpoint.CLIP },
        { title: "Positive" }
      )
      const negative = graph.add(Nodes.CLIPTextEncode, { text: "blurry", clip: checkpoint.CLIP }, { title: "Negative" })
      const sampler = graph.add(Nodes.KSampler, {
        model: Option.match(lora, { onNone: () => checkpoint.MODEL, onSome: (added) => added.output(0) }),
        seed: options.seed ?? 156680208700286,
        positive,
        negative,
        latent_image: graph.add(Nodes.EmptyLatentImage, {})
      })
      const save = graph.add(Nodes.SaveImage, {
        images: graph.add(Nodes.VAEDecode, { samples: sampler, vae: checkpoint.VAE })
      })
      return {
        sampler: Graph.nodeId(sampler),
        save: Graph.nodeId(save),
        lora: Option.map(lora, (added) => Graph.nodeId(added))
      }
    },
    { ids: options.ids }
  )

// `count` photos, each loaded and saved alike.
const copies = (count: number) =>
  Graph.build((graph) => {
    for (let copy = 0; copy < count; copy++) {
      graph.add(Nodes.SaveImage, {
        images: graph.add(Nodes.LoadImage, { image: "cat.png" }).IMAGE,
        filename_prefix: "copy"
      })
    }
  })

const sampling = (seed: number, steps: number) => node("Sampler", { model: ["m", 0], seed, steps })

describe("ApiWorkflow.findNodes", () => {
  it.effect("keeps the nodes of a class, of one of several, with a title, or both, in the workflow's order", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      assert.deepStrictEqual(ids(ApiWorkflow.findNodes(workflow, { classType: "CLIPTextEncode" })), ["6", "7"])
      assert.deepStrictEqual(ids(ApiWorkflow.findNodes(workflow, { classType: ["SaveImage", "KSampler"] })), ["3", "9"])
      assert.deepStrictEqual(ids(ApiWorkflow.findNodes(workflow, { title: "Positive" })), ["6"])
      assert.deepStrictEqual(ids(ApiWorkflow.findNodes(workflow, { classType: "KSampler", title: "Positive" })), [])
      assert.deepStrictEqual(ids(ApiWorkflow.findNodes(workflow, {})), Record.keys(workflow))
    })
  )

  it.effect("keeps the nodes a function keeps, given each node and its id", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      assert.deepStrictEqual(
        ids(ApiWorkflow.findNodes(workflow, (each, id) => id !== "6" && each.class_type === "CLIPTextEncode")),
        ["7"]
      )
    })
  )
})

describe("ApiWorkflow.findSingle", () => {
  it.effect("gives the one node a filter keeps", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      const [id, found] = ok(ApiWorkflow.findSingle(workflow, { classType: "KSampler" }))
      assert.strictEqual(id, "3")
      assert.strictEqual(found.inputs["steps"], 20)
    })
  )

  it.effect("fails naming the nodes kept when it keeps none or several", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      const none = failure(ApiWorkflow.findSingle(workflow, { classType: "LoraLoader" }))
      assert.instanceOf(none, ApiWorkflow.SingleNodeNotFound)
      assert.deepStrictEqual(none.ids, [])
      assert.strictEqual(none.message, "no node matches")
      const several = failure(ApiWorkflow.findSingle(workflow, { classType: "CLIPTextEncode" }))
      assert.deepStrictEqual(several.ids, ["6", "7"])
      assert.strictEqual(several.message, "2 nodes match, not one: 6, 7")
    })
  )
})

describe("ApiWorkflow.followLink", () => {
  it.effect("gives the node a link reads from and which output", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      assert.deepStrictEqual(
        Option.map(ApiWorkflow.followLink(workflow, ["4", 1]), ({ id, node: source, slot }) => [
          id,
          source.class_type,
          slot
        ]),
        Option.some(["4", "CheckpointLoaderSimple", 1])
      )
    })
  )

  it.effect("gives none for a value, a wrapped list, a link to a node the workflow lacks, or one that is no pair", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      const values = [20, "4", { __value__: ["4", 0] }, ["12", 0], ["4", 0.5], ["4", -1], [4, 0], ["4", 0, 1]]
      for (const [index, value] of values.entries()) {
        assert.isTrue(Option.isNone(ApiWorkflow.followLink(workflow, value)), `value ${index}`)
      }
    })
  )

  it.effect("reads `Object.prototype`'s keys as no node", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      assert.isTrue(Option.isNone(ApiWorkflow.followLink(workflow, ["toString", 0])))
    })
  )
})

describe("ApiWorkflow.prune", () => {
  it.effect("keeps one of two output branches and the nodes it reads from, in the workflow's order", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(upscale)
      assert.deepStrictEqual(Record.keys(ok(ApiWorkflow.prune(workflow, ["3"]))), ["1", "2", "3"])
      assert.deepStrictEqual(Record.keys(ok(ApiWorkflow.prune(workflow, ["4"]))), ["1", "4"])
      assert.deepStrictEqual(ok(ApiWorkflow.prune(workflow, ["4", "3"])), workflow)
    })
  )

  it("keeps a built workflow's outputs by `Graph.nodeId`", () => {
    const { workflow, result } = Graph.buildWith((graph) => {
      const photo = graph.add(Nodes.LoadImage, { image: "cat.png" })
      const big = graph.add(Nodes.ImageScaleBy, { image: photo.IMAGE, scale_by: 2 })
      return {
        big: graph.add(Nodes.SaveImage, { images: big, filename_prefix: "big" }),
        small: graph.add(Nodes.SaveImage, { images: photo.IMAGE, filename_prefix: "small" })
      }
    })
    assert.deepStrictEqual(
      ok(ApiWorkflow.prune(workflow, [Graph.nodeId(result.small)])),
      Record.filter(workflow, (_, id) => id === "1" || id === "4")
    )
  })

  it.effect("fails naming each id the workflow lacks once", () =>
    Effect.gen(function* () {
      const error = failure(ApiWorkflow.prune(yield* nodesOf(upscale), ["3", "7", "toString", "7"]))
      assert.instanceOf(error, ApiWorkflow.UnknownNodes)
      assert.deepStrictEqual(error.ids, ["7", "toString"])
      assert.strictEqual(error.message, "the workflow has no node 7, toString")
    })
  )

  it("keeps a link to a node the workflow lacks as it is, and follows a loop once", () => {
    const workflow: Workflow = {
      a: node("A", { from: ["b", 0], gone: ["z", 0] }),
      b: node("B", { from: ["a", 0] }),
      c: node("C", {})
    }
    assert.deepStrictEqual(
      ok(ApiWorkflow.prune(workflow, ["a"])),
      Record.filter(workflow, (_, id) => id !== "c")
    )
  })
})

describe("ApiWorkflow.patch", () => {
  it.effect(
    "sets an input in its place, adds one last and removes one given as undefined, leaving the workflow as it was",
    () =>
      Effect.gen(function* () {
        const workflow = yield* nodesOf(txt2img)
        const copy = structuredClone(workflow)
        const patched = ok(
          ApiWorkflow.patch(workflow, { "3": { inputs: { seed: 5, denoise: undefined, extra: true } } })
        )
        assert.deepStrictEqual(patched["3"], {
          class_type: "KSampler",
          inputs: {
            seed: 5,
            steps: 20,
            cfg: 8,
            sampler_name: "euler",
            scheduler: "normal",
            model: ["4", 0],
            positive: ["6", 0],
            negative: ["7", 0],
            latent_image: ["5", 0],
            extra: true
          },
          _meta: { title: "KSampler" }
        })
        assert.deepStrictEqual(Record.keys(patched["3"]?.inputs ?? {}), [
          "seed",
          "steps",
          "cfg",
          "sampler_name",
          "scheduler",
          "model",
          "positive",
          "negative",
          "latent_image",
          "extra"
        ])
        assert.strictEqual(patched["4"], workflow["4"])
        assert.deepStrictEqual(workflow, copy)
      })
  )

  it.effect("sends a list as Graph.build does, sets a link as a link, and an object as it is", () =>
    Effect.gen(function* () {
      const patched = ok(
        ApiWorkflow.patch(yield* nodesOf(upscale), {
          "2": { inputs: { image: ["1", 1], sizes: [1, 2], pair: ["a", "b"], wrapped: { __value__: ["1", 0] } } }
        })
      )
      assert.deepStrictEqual(patched["2"]?.inputs, {
        image: ["1", 1],
        upscale_method: "area",
        scale_by: 2,
        sizes: { __value__: [1, 2] },
        pair: { __value__: ["a", "b"] },
        wrapped: { __value__: ["1", 0] }
      })
      const built = Graph.build((graph) => {
        graph.node("Lists", { sizes: [1, 2] })
      })
      assert.deepStrictEqual(built["1"]?.inputs, { sizes: { __value__: [1, 2] } })
    })
  )

  it.effect("sets a title, keeping `_meta`'s other keys, and removes one given as undefined", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(txt2img)
      const patched = ok(
        ApiWorkflow.patch(workflow, { "9": { title: "Saved" }, "3": { title: undefined }, "4": { inputs: {} } })
      )
      assert.deepStrictEqual(metaOf(patched["9"]), { title: "Saved", cnr_id: "comfy-core" })
      assert.isFalse(Predicate.hasProperty(patched["3"], "_meta"))
      assert.deepStrictEqual(patched["4"], workflow["4"])
      const untitled = ok(ApiWorkflow.patch(patched, { "9": { title: undefined } }))
      assert.deepStrictEqual(metaOf(untitled["9"]), { cnr_id: "comfy-core" })
    })
  )

  it.effect("fails naming the nodes the workflow lacks, changing nothing", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(upscale)
      const error = failure(ApiWorkflow.patch(workflow, { "2": { title: "x" }, "9": {}, toString: {} }))
      assert.instanceOf(error, ApiWorkflow.UnknownNodes)
      assert.deepStrictEqual(error.ids, ["9", "toString"])
      assert.strictEqual(titleOf(workflow["2"]), "Upscale")
    })
  )
})

describe("ApiWorkflow.diff", () => {
  it.effect("pairs an exported workflow with the same one built, node for node", () =>
    Effect.gen(function* () {
      const changes = ApiWorkflow.diff(yield* nodesOf(txt2img), text2image().workflow)
      assert.isTrue(isUnchanged(changes))
      assert.deepStrictEqual(changes.paired, [
        { before: "3", after: "5" },
        { before: "4", after: "1" },
        { before: "5", after: "4" },
        { before: "6", after: "2" },
        { before: "7", after: "3" },
        { before: "8", after: "6" },
        { before: "9", after: "7" }
      ])
    })
  )

  it("finds a workflow unchanged whatever ids it was built or renumbered with", () => {
    const sequential = text2image().workflow
    for (const strategy of ["semantic", "content"] as const) {
      const other = text2image({ ids: strategy }).workflow
      const changes = ApiWorkflow.diff(sequential, other)
      assert.isTrue(isUnchanged(changes), strategy)
      assert.strictEqual(changes.paired.length, 7)
      for (const pair of changes.paired) {
        assert.strictEqual(titleOf(sequential[pair.before]), titleOf(other[pair.after]))
      }
    }
    assert.deepStrictEqual(
      ApiWorkflow.diff(
        sequential,
        renumber(sequential, (id) => renamed(id))
      ).paired,
      Array.map(Record.keys(sequential), (id) => ({ before: id, after: renamed(id) }))
    )
  })

  it("reports a changed seed, and nothing for the nodes that read the sampler", () => {
    const was = text2image()
    const now = text2image({ seed: 5, ids: "semantic" })
    const changes = ApiWorkflow.diff(was.workflow, now.workflow)
    assert.deepStrictEqual(changes.changed, [
      {
        before: was.result.sampler,
        after: now.result.sampler,
        classType: "KSampler",
        inputs: [{ input: "seed", before: 156680208700286, after: 5 }]
      }
    ])
    assert.deepStrictEqual([changes.added, changes.removed], [[], []])
    assert.strictEqual(changes.paired.length, 7)
  })

  it("reports a LoRA inserted in the model's chain as one node added and one link changed", () => {
    const was = text2image()
    const now = text2image({ lora: true })
    const lora = Option.getOrElse(now.result.lora, () => assert.fail("no LoRA"))
    const changes = ApiWorkflow.diff(was.workflow, now.workflow)
    assert.deepStrictEqual([changes.added, changes.removed], [[lora], []])
    assert.deepStrictEqual(changes.changed, [
      {
        before: was.result.sampler,
        after: now.result.sampler,
        classType: "KSampler",
        inputs: [{ input: "model", before: ["1", 0], after: [lora, 0] }]
      }
    ])
    // Taken out again, the LoRA is removed and the link changes back.
    const back = ApiWorkflow.diff(now.workflow, was.workflow)
    assert.deepStrictEqual([back.added, back.removed], [[], [lora]])
    assert.deepStrictEqual(
      Array.map(back.changed, (change) => change.inputs),
      [[{ input: "model", before: [lora, 0], after: ["1", 0] }]]
    )
  })

  it.effect("reports a removed branch, and a node whose class changed as removed and added", () =>
    Effect.gen(function* () {
      const workflow = yield* nodesOf(upscale)
      const pruned = ok(ApiWorkflow.prune(workflow, ["3"]))
      const removed = ApiWorkflow.diff(
        workflow,
        renumber(pruned, (id) => renamed(id))
      )
      assert.deepStrictEqual([removed.removed, removed.added, removed.changed], [["4"], [], []])
      const reclassed = Record.map(workflow, (each, id) => (id === "2" ? { ...each, class_type: "ImageScale" } : each))
      const changes = ApiWorkflow.diff(workflow, reclassed)
      assert.deepStrictEqual([changes.removed, changes.added], [["2"], ["2"]])
      // The saved image reads another node, which has the old one's id.
      assert.deepStrictEqual(
        Array.map(changes.changed, (change) => [change.before, change.inputs]),
        [["3", [{ input: "images", before: ["2", 0], after: ["2", 0] }]]]
      )
    })
  )

  it("pairs identical nodes in order, and reports one of them removed", () => {
    const two = copies(2)
    const changes = ApiWorkflow.diff(
      two,
      renumber(two, (id) => renamed(id))
    )
    assert.isTrue(isUnchanged(changes))
    assert.deepStrictEqual(
      Array.map(changes.paired, (pair) => [pair.before, pair.after]),
      [
        ["1", "n3"],
        ["2", "n4"],
        ["3", "n1"],
        ["4", "n2"]
      ]
    )
    const fewer = ApiWorkflow.diff(two, copies(1))
    assert.deepStrictEqual([fewer.removed, fewer.added, fewer.changed], [["3", "4"], [], []])
  })

  it("pairs the one of several identical nodes that changed by the nodes that read it", () => {
    const loader = node("LoadImage", { image: "cat.png" })
    const was: Workflow = {
      "1": loader,
      "2": loader,
      "3": node("SaveImage", { images: ["1", 0], filename_prefix: "first" }),
      "4": node("SaveImage", { images: ["2", 0], filename_prefix: "second" })
    }
    const now = ok(
      ApiWorkflow.patch(
        renumber(was, (id) => renamed(id)),
        { n1: { inputs: { image: "dog.png" } } }
      )
    )
    const changes = ApiWorkflow.diff(was, now)
    assert.deepStrictEqual(changes.changed, [
      {
        before: "1",
        after: "n1",
        classType: "LoadImage",
        inputs: [{ input: "image", before: "cat.png", after: "dog.png" }]
      }
    ])
  })

  it("compares a link to a node the workflow lacks as it is written", () => {
    const first = node("SaveImage", { images: ["9", 0] })
    const second = node("SaveImage", { images: ["8", 0], filename_prefix: "x" })
    const was: Workflow = { "1": first, "2": second }
    const same = ApiWorkflow.diff(was, { a: second, b: first })
    assert.isTrue(isUnchanged(same))
    assert.deepStrictEqual(same.paired, [
      { before: "1", after: "b" },
      { before: "2", after: "a" }
    ])
    const moved = ApiWorkflow.diff(was, { "1": node("SaveImage", { images: ["7", 0] }), "2": second })
    assert.deepStrictEqual(moved.changed, [
      {
        before: "1",
        after: "1",
        classType: "SaveImage",
        inputs: [{ input: "images", before: ["9", 0], after: ["7", 0] }]
      }
    ])
  })

  it("compares the nodes of a loop without hanging", () => {
    const loop: Workflow = {
      "1": node("A", { from: ["2", 0], strength: 1 }),
      "2": node("B", { from: ["1", 0] }),
      "3": node("Self", { from: ["3", 0] }),
      "4": node("Save", { images: ["2", 0] })
    }
    const renumbered = renumber(loop, (id) => renamed(id))
    const same = ApiWorkflow.diff(loop, renumbered)
    assert.isTrue(isUnchanged(same))
    assert.strictEqual(same.paired.length, 4)
    const changed = ApiWorkflow.diff(loop, ok(ApiWorkflow.patch(renumbered, { n1: { inputs: { strength: 2 } } })))
    assert.deepStrictEqual(changed.changed, [
      { before: "1", after: "n1", classType: "A", inputs: [{ input: "strength", before: 1, after: 2 }] }
    ])
  })

  it("pairs nodes whose titles no other node has, however their inputs changed", () => {
    const was = text2image()
    const now = text2image({ positive: "a dog", ids: "content" })
    const [negative] = ids(ApiWorkflow.findNodes(now.workflow, { title: "Negative" }))
    const swapped = ok(ApiWorkflow.patch(now.workflow, { [negative ?? ""]: { inputs: { text: "a cat in a hat" } } }))
    const changes = ApiWorkflow.diff(was.workflow, swapped)
    assert.deepStrictEqual(
      Array.map(changes.changed, (change) => [titleOf(was.workflow[change.before]), change.inputs]),
      [
        ["Positive", [{ input: "text", before: "a cat in a hat", after: "a dog" }]],
        ["Negative", [{ input: "text", before: "blurry", after: "a cat in a hat" }]]
      ]
    )
  })

  it("pairs changed nodes of one class with the one that differs least, the nodes they read from first", () => {
    const was: Workflow = {
      m: node("UNETLoader", { unet_name: "base.safetensors" }),
      "1": sampling(1, 20),
      "2": sampling(2, 20)
    }
    const now: Workflow = {
      m: node("UNETLoader", { unet_name: "tuned.safetensors" }),
      "1": sampling(2, 30),
      "2": sampling(1, 30)
    }
    const changes = ApiWorkflow.diff(was, now)
    assert.deepStrictEqual(
      Array.map(changes.paired, (pair) => [pair.before, pair.after]),
      [
        ["1", "2"],
        ["2", "1"],
        ["m", "m"]
      ]
    )
    assert.deepStrictEqual(
      Array.map(changes.changed, (change) => [change.before, Array.map(change.inputs, ({ input }) => input)]),
      [
        ["1", ["steps"]],
        ["2", ["steps"]],
        ["m", ["unet_name"]]
      ]
    )
  })

  it("prefers a node wired the same way to one with the same values", () => {
    // Two passes with one seed, the second reading the first; the first
    // pass's seed changes, so the second pass has the values it had.
    const pass = (seed: number, latent: string) => node("KSampler", { seed, steps: 20, latent_image: [latent, 0] })
    const was: Workflow = { "1": node("EmptyLatentImage", {}), "2": pass(5, "1"), "3": pass(5, "2") }
    const now = ok(
      ApiWorkflow.patch(
        renumber(was, (id) => renamed(id)),
        { n2: { inputs: { seed: 6 } } }
      )
    )
    assert.deepStrictEqual(
      Array.map(ApiWorkflow.diff(was, now).changed, (change) => [change.before, change.after, change.inputs]),
      [["2", "n2", [{ input: "seed", before: 5, after: 6 }]]]
    )
  })

  it("tells apart identical nodes after a change by the nodes that read them", () => {
    // Two identical guiders read the model, each read by a sampler of its own.
    const was: Workflow = {
      model: node("Model", { strength: 1 }),
      g1: node("Guider", { model: ["model", 0], cfg: 1 }),
      g2: node("Guider", { model: ["model", 0], cfg: 1 }),
      s1: node("Sampler", { guider: ["g1", 0], seed: 1 }),
      s2: node("Sampler", { guider: ["g2", 0], seed: 2 })
    }
    const now = ok(
      ApiWorkflow.patch(
        renumber(was, (id) => renamed(id)),
        { nmodel: { inputs: { strength: 2 } } }
      )
    )
    const changes = ApiWorkflow.diff(was, now)
    assert.deepStrictEqual(
      Array.map(changes.paired, (pair) => [pair.before, pair.after]),
      Array.map(Record.keys(was), (id) => [id, renamed(id)])
    )
    assert.deepStrictEqual(
      Array.map(changes.changed, (change) => change.before),
      ["model"]
    )
  })

  it("reports a changed title, and an input added and removed", () => {
    const was: Workflow = { "1": node("Note", { text: "a" }, "Old") }
    const now: Workflow = { "1": node("Note", { body: "a" }) }
    assert.deepStrictEqual(ApiWorkflow.diff(was, now).changed, [
      {
        before: "1",
        after: "1",
        classType: "Note",
        title: { before: "Old" },
        inputs: [
          { input: "text", before: "a" },
          { input: "body", after: "a" }
        ]
      }
    ])
  })

  it("compares objects whatever the order of their keys, and a list value with a link as different", () => {
    const was: Workflow = {
      "1": node("Choose", { option: { b: 2, a: 1 }, list: { __value__: ["1", 0] }, mixed: ["1", 0] })
    }
    const now: Workflow = {
      "1": node("Choose", { option: { a: 1, b: 2 }, list: { __value__: ["1", 0] }, mixed: [["1", 0]] })
    }
    assert.deepStrictEqual(
      Array.flatMap(ApiWorkflow.diff(was, now).changed, (change) => Array.map(change.inputs, ({ input }) => input)),
      ["mixed"]
    )
  })

  it.effect("encodes as JSON", () =>
    Effect.gen(function* () {
      const changes = ApiWorkflow.diff(text2image().workflow, text2image({ lora: true }).workflow)
      const json = yield* Schema.encodeEffect(Schema.fromJsonString(ApiWorkflow.Diff))(changes)
      assert.deepStrictEqual(yield* Schema.decodeEffect(Schema.fromJsonString(ApiWorkflow.Diff))(json), changes)
    })
  )
})

// The editor's conversion of every template of the gallery, against a copy
// renumbered, and against copies renumbered with one value changed: one for
// each node with a number among its inputs.
for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `ApiWorkflow.diff on ComfyUI ${version}'s gallery`,
    (gallery) => {
      gallery.effect(
        "pairs every node of a renumbered template, and finds one value changed in it as that one change",
        () =>
          Effect.gen(function* () {
            const recording = yield* Recording.Recording
            const templates = yield* recording.templates
            // Some templates use custom nodes, which a clean editor writes
            // without a class.
            const workflows = Array.filterMap(templates, (template) =>
              "output" in template.editor
                ? Result.mapBoth(Schema.decodeUnknownResult(ApiWorkflow.Nodes)(template.editor.output), {
                    onFailure: () => undefined,
                    onSuccess: (workflow) => ({ name: template.name, workflow })
                  })
                : Result.failVoid
            )
            assert.isAbove(workflows.length, 100)
            for (const { name, workflow } of workflows) {
              assert.deepStrictEqual(
                ApiWorkflow.diff(workflow, workflow).paired,
                Array.map(Record.keys(workflow), (id) => ({ before: id, after: id }))
              )
              const renumbered = ApiWorkflow.diff(
                workflow,
                renumber(workflow, (id) => renamed(id))
              )
              assert.isTrue(isUnchanged(renumbered), name)
              assert.strictEqual(renumbered.paired.length, Record.size(workflow))
              // The first number input of each node that has one, changed to
              // one it cannot equal.
              const numbers = Array.filterMap(Record.toEntries(workflow), ([id, each]) =>
                Result.fromOption(
                  Array.findFirst(Record.toEntries(each.inputs), ([input, value]) =>
                    Predicate.isNumber(value)
                      ? Option.some({ id, classType: each.class_type, input, value, next: value === 0 ? 1 : -value })
                      : Option.none()
                  ),
                  () => undefined
                )
              )
              for (const { id, classType, input, value, next } of numbers) {
                const changed = ok(ApiWorkflow.patch(workflow, { [id]: { inputs: { [input]: next } } }))
                assert.deepStrictEqual(
                  ApiWorkflow.diff(
                    workflow,
                    renumber(changed, (each) => renamed(each))
                  ).changed,
                  [{ before: id, after: renamed(id), classType, inputs: [{ input, before: value, after: next }] }],
                  `${name}: ${id}.${input}`
                )
              }
            }
          }),
        { timeout: 120_000 }
      )
    }
  )
}
