/** `comfy convert` and `comfy to-ts`: a workflow file in another form, printed or written to a file. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Order, Record, Schema } from "effect"
import { RpcCli } from "effect-comfy/cli"
import { GraphCodegen } from "effect-comfy/graph"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { ApiWorkflow, EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import { Unusable } from "../src/internal/unusable.ts"
import { comfy, folderOf, layerWith, nowhere, parsed, refused, withoutKSampler, workflows } from "./comfy.ts"

const Api = Schema.Record(Schema.String, ApiWorkflow.ApiNode)

const specs = Effect.map(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo), (definitions) =>
  NodeSpec.fromObjectInfo(definitions)
)

// The sample in the editor's format, in the API format.
const converted = Effect.flatMap(specs, (all) =>
  Effect.flatMap(EditorWorkflow.decode(Samples.txt2imgEditor), (editor) => EditorWorkflow.toApi(editor, all))
)

const madeUp = { version: 0.4, nodes: [{ id: 1, type: "MadeUp", mode: 0 }], links: [] }

// One whose empty latent leaves its batch size to the default.
const sparse = {
  ...Samples.txt2img,
  "5": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512 } }
}

// The workflows, a node list saved with `get-object-info`, and workflows that can't be written in another form.
const folder = Effect.gen(function* () {
  const at = yield* folderOf({
    ...(yield* workflows),
    "object_info.json": Samples.objectInfo,
    "made-up.json": { "1": { class_type: "MadeUp", inputs: { strength: 2 } } },
    "made-up-editor.json": madeUp,
    "loop.json": {
      "1": { class_type: "MadeUp", inputs: { image: ["2", 0] } },
      "2": { class_type: "MadeUp", inputs: { image: ["1", 0] } },
      "3": { class_type: "MadeUp", inputs: { image: ["9", 0] } }
    },
    "not-a-workflow.json": { "1": 5 },
    "sparse.json": sparse
  })
  return { at, saved: ["--object-info", at("object_info.json")] }
})

layer(layerWith({}), { buildPerTest: true })("comfy convert", (it) => {
  it.effect("prints a workflow in the API format, with the classes of the server or of a saved node list", () =>
    Effect.gen(function* () {
      const { at, saved } = yield* folder
      const live = yield* comfy(["convert", at("editor.json")])
      assert.deepStrictEqual(yield* parsed(Api)(live.out), yield* converted)
      assert.deepStrictEqual((yield* comfy(["convert", at("editor.json"), ...saved], nowhere)).out, live.out)
    })
  )

  it.effect("writes it to a file, in a folder it makes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { at, saved } = yield* folder
      const out = at("made/for/it/api.json")
      const { err, out: lines } = yield* comfy(["convert", at("editor.json"), ...saved, "--out", out], nowhere)
      assert.deepStrictEqual(yield* parsed(Api)([yield* fs.readFileString(out)]), yield* converted)
      assert.deepStrictEqual([lines, err], [[], [`wrote 7 nodes to ${out}`]])
    })
  )

  it.effect.each(["convert", "to-ts"])("%s keeps the file it reads, and says so", (command) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { at, saved } = yield* folder
      const before = yield* fs.readFileString(at("editor.json"))
      yield* fs.symlink(at("editor.json"), at("link.json"))
      for (const out of [at("made/../editor.json"), at("link.json")]) {
        const { error } = yield* refused([command, at("editor.json"), ...saved, "--out", out], nowhere)
        assert.instanceOf(error, Unusable)
        assert.match(error.message, /(editor|link)\.json: This is the file it is made from\. Give --out another name$/)
        assert.strictEqual(yield* fs.readFileString(at("editor.json")), before)
      }
    })
  )

  it.effect("passes the API format through", () =>
    Effect.gen(function* () {
      const { at } = yield* folder
      assert.deepStrictEqual(
        yield* parsed(Api)((yield* comfy(["convert", at("api.json")], nowhere)).out),
        Samples.txt2img
      )
    })
  )

  it.effect("prints which class the node list lacks, or the server cannot define", () =>
    Effect.gen(function* () {
      const { at, saved } = yield* folder
      const problems = Effect.fnUntraced(function* (command: ReturnType<typeof refused>) {
        const { err, error } = yield* command
        assert.instanceOf(error, RpcCli.ProcedureFailed)
        return (yield* parsed(EditorWorkflow.ConversionFailed)(err)).problems
      })
      assert.deepStrictEqual(yield* problems(refused(["convert", at("made-up-editor.json"), ...saved], nowhere)), [
        { _tag: "UnknownNodeClass", nodeId: "1", classType: "MadeUp", closest: [] }
      ])
      assert.deepStrictEqual(yield* problems(withoutKSampler(refused(["convert", at("editor.json")]))), [
        { _tag: "UnknownNodeClass", nodeId: "3", classType: "KSampler", closest: [] }
      ])
    })
  )
})

layer(layerWith({}), { buildPerTest: true })("comfy to-ts", (it) => {
  it.effect.each<readonly [what: string, name: string, flags: ReadonlyArray<string>, options: GraphCodegen.Options]>([
    ["a workflow in the API format", "api.json", [], {}],
    ["the one in a PNG", "api.png", [], {}],
    ["one in the editor's format", "editor.json", [], {}],
    [
      "one that leaves out a default",
      "sparse.json",
      ["--nodes", "../nodes.ts", "--import", "@me/graph"],
      { nodesFrom: "../nodes.ts", importFrom: "@me/graph" }
    ],
    ["one that leaves out a default, which its class sends", "sparse.json", ["--omit-defaults"], { omitDefaults: true }]
  ])("prints %s as code, or writes it to a file", ([, name, flags, options]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { at, saved } = yield* folder
      const api = name === "editor.json" ? yield* converted : name === "sparse.json" ? sparse : Samples.txt2img
      const { source } = yield* GraphCodegen.generate(api, yield* specs, options)
      const args = ["to-ts", at(name), ...saved, ...flags]
      assert.strictEqual(`${Array.join((yield* comfy(args, nowhere)).out, "\n")}\n`, source)
      const { err } = yield* comfy([...args, "--out", at("made/graph.ts")], nowhere)
      assert.strictEqual(yield* fs.readFileString(at("made/graph.ts")), source)
      assert.strictEqual(err.at(-1), `wrote ${Record.size(api)} nodes to ${at("made/graph.ts")}`)
    })
  )

  it.effect("asks the server for just the classes that the workflow uses", () =>
    Effect.gen(function* () {
      const { at } = yield* folder
      const { out } = yield* comfy(["to-ts", at("api.json")])
      assert.include(Array.join(out, "\n"), "Nodes.CheckpointLoaderSimple({")
      const { classRequests } = yield* FakeComfy.Fake
      assert.deepStrictEqual(Array.sort(yield* classRequests, Order.String), [
        "CLIPTextEncode",
        "CheckpointLoaderSimple",
        "EmptyLatentImage",
        "KSampler",
        "SaveImage",
        "VAEDecode"
      ])
    })
  )

  it.effect("says which nodes it cannot check", () =>
    Effect.gen(function* () {
      const { at, saved } = yield* folder
      const { err, out } = yield* comfy(["to-ts", at("made-up.json"), ...saved], nowhere)
      assert.include(Array.join(out, "\n"), 'Graph.unchecked("MadeUp", {')
      assert.deepStrictEqual(err, ['node 1 (MadeUp) is written with Graph.unchecked: "MadeUp" is not in the node list'])
    })
  )

  it.effect("prints every problem of a workflow that is no graph, or whose format it cannot leave", () =>
    Effect.gen(function* () {
      const { at, saved } = yield* folder
      const loop = yield* refused(["to-ts", at("loop.json"), ...saved], nowhere)
      assert.instanceOf(loop.error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual((yield* parsed(EditorWorkflow.ConversionFailed)(loop.err)).problems, [
        { _tag: "MissingSource", nodeId: "3", classType: "MadeUp", input: "image", source: "9" },
        { _tag: "Loop", nodes: ["1", "2"] }
      ])
      const editor = yield* refused(["to-ts", at("made-up-editor.json"), ...saved], nowhere)
      assert.instanceOf(editor.error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual((yield* parsed(EditorWorkflow.ConversionFailed)(editor.err)).problems, [
        { _tag: "UnknownNodeClass", nodeId: "1", classType: "MadeUp", closest: [] }
      ])
    })
  )

  it.effect("names a file whose JSON is no workflow", () =>
    Effect.gen(function* () {
      const { at, saved } = yield* folder
      const { error } = yield* refused(["to-ts", at("not-a-workflow.json"), ...saved], nowhere)
      assert.instanceOf(error, Unusable)
      assert.strictEqual(error.given, at("not-a-workflow.json"))
    })
  )
})
