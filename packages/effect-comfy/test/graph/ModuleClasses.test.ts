/** Which of a server's classes a module is written for: those of some Python modules, or some by name. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Record, Ref, Schema } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import { classesOf, classOf } from "../classes.ts"

const specs = classesOf(Samples.objectInfo)

describe("NodeCodegen.selectModules", () => {
  it.effect.each<readonly [what: string, modules: ReadonlyArray<string>, classTypes: ReadonlyArray<string>]>([
    ["those of a module", ["nodes"], ["Core"]],
    ["those of the modules within one", ["comfy_extras"], ["Extra"]],
    ["those of a node pack by its folder, and of none whose name only starts so", ["comfyui-kjnodes"], ["Kj"]],
    ["those of a node pack by its whole name", ["custom_nodes.comfyui-kjnodes"], ["Kj"]],
    ["those of any of several", ["comfyui-kjnodes", "nodes"], ["Core", "Kj"]],
    ["none for a module there is none of", ["missing"], []],
    ["all when no module is named", [], ["Core", "Extra", "Kj", "Other"]]
  ])("keeps %s", ([, modules, classTypes]) =>
    Effect.gen(function* () {
      const all = yield* Effect.all({
        Core: classOf("Core", {}, { python_module: "nodes" }),
        Extra: classOf("Extra", {}, { python_module: "comfy_extras.nodes_upscale_model" }),
        Kj: classOf("Kj", {}, { python_module: "custom_nodes.comfyui-kjnodes" }),
        Other: classOf("Other", {}, { python_module: "custom_nodes.comfyui-kjnodes-fork" })
      })
      assert.deepStrictEqual(Record.keys(NodeCodegen.selectModules(all, modules)), classTypes)
    })
  )
})

describe("NodeCodegen.selectClasses", () => {
  it.effect("gives the classes asked for, each once, in the order asked", () =>
    Effect.gen(function* () {
      const all = yield* specs
      const picked = yield* NodeCodegen.selectClasses(all, ["SaveImage", "KSampler", "SaveImage"])
      assert.deepStrictEqual(Record.toEntries(picked), [
        ["SaveImage", all["SaveImage"]],
        ["KSampler", all["KSampler"]]
      ])
      assert.deepStrictEqual(yield* NodeCodegen.selectClasses(all, []), {})
    })
  )

  it.effect("fails with every class there is none of, and the nearest to it by name or title", () =>
    Effect.gen(function* () {
      const asked = ["KSamplr", "SaveImage", "Load Checkpoint", "MadeUp", "KSamplr"]
      const error = yield* Effect.flip(NodeCodegen.selectClasses(yield* specs, asked))
      assert.deepStrictEqual(
        error,
        new NodeCodegen.MissingNodeClasses({
          missing: [
            { classType: "KSamplr", closest: ["KSampler"] },
            { classType: "Load Checkpoint", closest: ["CheckpointLoaderSimple"] },
            { classType: "MadeUp", closest: [] }
          ]
        })
      )
    })
  )

  it.each<readonly [missing: NodeCodegen.MissingNodeClasses["missing"], message: string]>([
    [[{ classType: "MadeUp", closest: [] }], "the node classes have no MadeUp"],
    [
      [
        { classType: "Sampler", closest: ["KSampler", "SamplerCustom"] },
        { classType: "MadeUp", closest: [] }
      ],
      "the node classes have no Sampler (did you mean KSampler or SamplerCustom?) or MadeUp"
    ]
  ])("says which: %j", (missing, message) => {
    assert.strictEqual(new NodeCodegen.MissingNodeClasses({ missing }).message, message)
  })
})

class Unreachable extends Schema.TaggedError<Unreachable, { readonly brand: unique symbol }>()("Unreachable", {
  nodeClass: Schema.String
}) {}

// A server that answers `GET /object_info/{class}`: with the class, or `{}`
// when it has none. It keeps what it was asked for, and how many at once.
const makeServer = Effect.gen(function* () {
  const all = yield* Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo))
  const asked = yield* Ref.make<ReadonlyArray<string>>([])
  const running = yield* Ref.make(0)
  const most = yield* Ref.make(0)
  const fetch = Effect.fnUntraced(function* (nodeClass: string) {
    yield* Ref.update(asked, (classes) => Array.append(classes, nodeClass))
    const now = yield* Ref.updateAndGet(running, (count) => count + 1)
    yield* Ref.update(most, (highest) => Math.max(highest, now))
    // The others start before this one answers.
    yield* Effect.yieldNow
    yield* Ref.update(running, (count) => count - 1)
    return nodeClass === "Broken"
      ? yield* new Unreachable({ nodeClass })
      : Record.filter(all, (_, name) => name === nodeClass)
  })
  return { all, asked, fetch, most }
})

describe("NodeCodegen.fetchClasses", () => {
  it.effect.each<readonly [options: NodeCodegen.FetchOptions | undefined, atOnce: number]>([
    [undefined, 4],
    [{ concurrency: 2 }, 2]
  ])("asks a server for each class once, a few at a time: %j", ([options, atOnce]) =>
    Effect.gen(function* () {
      const { all, asked, fetch, most } = yield* makeServer
      const classes = Record.keys(all)
      const fetched = yield* NodeCodegen.fetchClasses([...classes, ...classes], (name) => fetch(name), options)
      assert.deepStrictEqual(Record.toEntries(fetched), Record.toEntries(NodeSpec.fromObjectInfo(all)))
      assert.deepStrictEqual(yield* Ref.get(asked), classes)
      assert.strictEqual(yield* Ref.get(most), atOnce)
    })
  )

  it.effect("fails with every class the server has none of, and the nearest of those asked for", () =>
    Effect.gen(function* () {
      const { fetch } = yield* makeServer
      const error = yield* Effect.flip(
        NodeCodegen.fetchClasses(["KSampler", "MadeUp", "KSamplr"], (name) => fetch(name))
      )
      assert.deepStrictEqual(
        error,
        new NodeCodegen.MissingNodeClasses({
          missing: [
            { classType: "MadeUp", closest: [] },
            { classType: "KSamplr", closest: ["KSampler"] }
          ]
        })
      )
    })
  )

  it.effect("reads only the class it asked for in an answer", () =>
    Effect.gen(function* () {
      const { all } = yield* makeServer
      const fetched = yield* NodeCodegen.fetchClasses(["KSampler"], () => Effect.succeed(all))
      assert.deepStrictEqual(Record.keys(fetched), ["KSampler"])
      const others = Effect.succeed(Record.remove(all, "KSampler"))
      const error = yield* Effect.flip(NodeCodegen.fetchClasses(["KSampler"], () => others))
      assert.deepStrictEqual(error.missing, [{ classType: "KSampler", closest: [] }])
    })
  )

  it.effect("fails as an answer fails, and asks for nothing after it", () =>
    Effect.gen(function* () {
      const { asked, fetch } = yield* makeServer
      const error = yield* Effect.flip(
        NodeCodegen.fetchClasses(["KSampler", "Broken", "SaveImage"], (name) => fetch(name), { concurrency: 1 })
      )
      assert.deepStrictEqual(error, new Unreachable({ nodeClass: "Broken" }))
      assert.deepStrictEqual(yield* Ref.get(asked), ["KSampler", "Broken"])
    })
  )
})
