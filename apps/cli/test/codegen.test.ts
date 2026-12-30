/** `comfy codegen`: which classes it writes, from where, and what `--check` says of a file. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, FileSystem, Option, Order, Record, String } from "effect"
import { RpcCli } from "effect-comfy/cli"
import { NodeCodegen } from "effect-comfy/graph"
import { FakeComfy, Samples } from "effect-comfy/testing"
import { comfy, folderOf, layerWith, nowhere, refused, withoutKSampler, workflows } from "./comfy.ts"

// The classes that a generated file says it holds.
const classesIn = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  return Option.map(NodeCodegen.recordedHashes(yield* fs.readFileString(file)), (hashes) => Record.keys(hashes))
})

// The classes that the server was asked for one by one, in order.
const askedFor = Effect.gen(function* () {
  const { classRequests } = yield* FakeComfy.Fake
  return Array.sort(yield* classRequests, Order.String)
})

const upscaling = ["ImageScaleBy", "LoadImage", "SaveImage"]

/** A node list of one class, whose widget's `max` is written as `max` says. */
const listing = (max: string) =>
  `{"Odd": {"name": "Odd", "input": {"required": {"strength": ["FLOAT", {"max": ${max}}]}}, "output": ["IMAGE"]}}`

layer(layerWith({}), { buildPerTest: true })("comfy codegen", (it) => {
  it.effect("writes the classes of a module, with the server's version, in a folder it makes", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const out = (yield* folderOf({}))("generated/comfy/nodes.ts")
      yield* comfy(["codegen", "--out", out, "--module", "nodes", "--import", "@me/graph"])
      const source = yield* fs.readFileString(out)
      assert.include(source, 'from "@me/graph"')
      assert.include(source, 'export const KSampler = Graph.node("KSampler", {')
      assert.include(source, 'comfyui: "0.3.40"')
      assert.notInclude(source, "ExampleDynamic")
    })
  )

  it.effect.each<
    readonly [
      what: string,
      args: (at: (name: string) => string) => ReadonlyArray<string>,
      classes: ReadonlyArray<string>,
      asked?: ReadonlyArray<string>
    ]
  >([
    [
      "named, each once",
      () => ["--classes", "SaveImage, KSampler", "--classes", "LoadImage,KSampler"],
      ["KSampler", "LoadImage", "SaveImage"]
    ],
    [
      "named that are in a module named, though another module has none",
      () => ["--classes", "KSampler", "--module", "nodes", "--module", "comfy_extras"],
      ["KSampler"]
    ],
    ["that a workflow uses", (at) => ["--from-workflows", at("upscale.json")], upscaling],
    [
      "that a PNG's workflow uses, and those named",
      (at) => ["--from-workflows", at("upscale.png"), "--classes", "KSampler"],
      ["ImageScaleBy", "KSampler", "LoadImage", "SaveImage"]
    ],
    [
      "of a workflow in the editor's format, but for its notes",
      (at) => ["--from-workflows", at("editor.json")],
      ["CheckpointLoaderSimple", "CLIPTextEncode", "EmptyLatentImage", "KSampler", "SaveImage", "VAEDecode"]
    ],
    [
      "of a workflow that are in a module named",
      (at) => ["--from-workflows", at("upscale.json"), "--module", "comfy_extras"],
      ["ImageScaleBy"],
      upscaling
    ]
  ])("writes the classes %s, and asks the server for no other", ([, args, classes, asked = classes]) =>
    Effect.gen(function* () {
      const at = yield* folderOf(yield* workflows)
      const { err } = yield* comfy(["codegen", "--out", at("nodes.ts"), ...args(at)])
      assert.deepStrictEqual(yield* classesIn(at("nodes.ts")), Option.some(Array.sort(classes, Order.String)))
      assert.deepStrictEqual(err, [`wrote ${classes.length} node classes to ${at("nodes.ts")}`])
      assert.deepStrictEqual(yield* askedFor, Array.sort(asked, Order.String))
    })
  )

  it.effect("writes the file only when it changes", () =>
    Effect.gen(function* () {
      const out = (yield* folderOf({}))("nodes.ts")
      const args = ["codegen", "--out", out, "--classes", "KSampler,LoadImage"]
      assert.deepStrictEqual((yield* comfy(args)).err, [`wrote 2 node classes to ${out}`])
      assert.deepStrictEqual((yield* comfy(args)).err, [`${out} already holds the 2 node classes`])
      assert.deepStrictEqual((yield* comfy([...args, "--check"])).err, [`${out} matches the server's 2 node classes`])
    })
  )

  it.effect.each<
    readonly [what: string, change: (source: string) => string, args: ReadonlyArray<string>, says: string]
  >([
    [
      "a class has changed, and some are new",
      (source) => String.replace(source, /KSampler: "[0-9a-f]{8}"/, 'KSampler: "00000000"'),
      [],
      "FILE is out of date (changed: KSampler; new on the server: ExampleDynamic, ImageScaleBy); generate it again"
    ],
    [
      "a class is gone",
      (source) => source,
      ["--classes", "KSampler"],
      "FILE is out of date (gone from the server: CLIPTextEncode, CheckpointLoaderSimple, EmptyLatentImage, LoadImage, SaveImage, VAEDecode); generate it again"
    ],
    ["it has no hashes", () => "export const KSampler = 1\n", [], "cannot find the hashes in FILE; generate it again"],
    [
      "a line was added to its hashes",
      (source) => String.replace(source, "hashes: {\n", "hashes: {\n    // regenerated\n"),
      [],
      "cannot find the hashes in FILE; generate it again"
    ]
  ])("--check fails when %s", ([, change, args, says]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const out = (yield* folderOf({}))("nodes.ts")
      yield* comfy(["codegen", "--out", out, "--module", "nodes"])
      const changed = change(yield* fs.readFileString(out))
      yield* fs.writeFileString(out, changed)
      const { err, error } = yield* refused(["codegen", "--out", out, ...args, "--check"])
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual(err, [
        String.replace(says, "FILE", out),
        `run comfy codegen without --check to write ${out} again`
      ])
      assert.strictEqual(yield* fs.readFileString(out), changed)
    })
  )

  it.effect("--check reads a file whose quotes a formatter changed", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const out = (yield* folderOf({}))("nodes.ts")
      yield* comfy(["codegen", "--out", out])
      yield* fs.writeFileString(out, String.replaceAll(yield* fs.readFileString(out), '"', "'"))
      assert.deepStrictEqual((yield* comfy(["codegen", "--out", out, "--check"])).err, [
        `${out} matches the server's 9 node classes`
      ])
    })
  )

  const hints = [
    "leave them out of --classes and --from-workflows, or generate from a server that has them",
    "if one is installed, ComfyUI's log says why it does not work"
  ]

  it.effect.each<readonly [what: string, args: ReadonlyArray<string>, says: ReadonlyArray<string>]>([
    ["no name", ["--classes", " ,"], ["--classes and --from-workflows name no node class"]],
    [
      "a module no class is in",
      ["--module", "comfy_extra"],
      ["--module comfy_extra: none of the 9 node classes is in it"]
    ],
    [
      "two such modules beside one",
      ["--module", "nodes", "--module", "node", "--module", "comfyui-kjnodes"],
      ["--module node, comfyui-kjnodes: none of the 9 node classes is in it"]
    ],
    [
      "a module that no class named is in",
      ["--classes", "KSampler", "--module", "nodez"],
      ["--module nodez: none of the node classes asked for is in it"]
    ],
    ["a saved node list without a class", ["--object-info", "none.json"], ["the node list has no node class"]],
    // Asked for one class at a time, the server names no others, so the nearest is one asked for.
    [
      "classes the server lacks",
      ["--classes", "KSampler,KSamplr,MadeUp"],
      ["the node classes have no KSamplr (did you mean KSampler?) or MadeUp", ...hints]
    ],
    [
      "a class the saved node list lacks",
      ["--object-info", "object_info.json", "--classes", "Load Image"],
      ["the node classes have no Load Image (did you mean LoadImage?)", ...hints]
    ]
  ])("refuses %s, and leaves the file alone", ([, args, says]) =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "nodes.ts": "kept", "object_info.json": Samples.objectInfo, "none.json": {} })
      const { err, error } = yield* refused([
        "codegen",
        "--out",
        at("nodes.ts"),
        ...Array.map(args, (arg) => (String.endsWith(arg, ".json") ? at(arg) : arg))
      ])
      assert.instanceOf(error, RpcCli.ProcedureFailed)
      assert.deepStrictEqual(err, says)
      assert.strictEqual(yield* fs.readFileString(at("nodes.ts")), "kept")
    })
  )

  it.effect("names a class whose definition fails on the server as one it lacks", () =>
    Effect.gen(function* () {
      const at = yield* folderOf(yield* workflows)
      const { err } = yield* withoutKSampler(
        refused(["codegen", "--out", at("nodes.ts"), "--from-workflows", at("editor.json")])
      )
      assert.deepStrictEqual(err, ["the node classes have no KSampler", ...hints])
    })
  )

  it.effect("reads the node list that get-object-info printed, and calls no server", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({ "object_info.json": Array.join((yield* comfy(["get-object-info"])).out, "\n") })
      const saved = ["--object-info", at("object_info.json")]
      yield* comfy(["codegen", "--out", at("live.ts")])
      yield* comfy(["codegen", "--out", at("saved.ts"), ...saved], nowhere)
      assert.deepStrictEqual(yield* classesIn(at("saved.ts")), yield* classesIn(at("live.ts")))
      assert.notInclude(yield* fs.readFileString(at("saved.ts")), "comfyui:")
      const { err } = yield* comfy(["codegen", "--out", at("live.ts"), "--check", ...saved], nowhere)
      assert.deepStrictEqual(err, [`${at("live.ts")} matches the 9 node classes in the saved node list`])
      yield* refused(["codegen", "--out", at("saved.ts")], nowhere)
    })
  )

  it.effect("reads one that curl saved, with an infinity as Python writes it, and names one it can't read", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const at = yield* folderOf({
        "curl.json": listing("Infinity"),
        "null.json": listing("null"),
        "cut.json": '{"Odd"'
      })
      const codeFrom = Effect.fnUntraced(function* (list: string) {
        yield* comfy(["codegen", "--out", at("nodes.ts"), "--object-info", at(list)], nowhere)
        return yield* fs.readFileString(at("nodes.ts"))
      })
      assert.strictEqual(yield* codeFrom("curl.json"), yield* codeFrom("null.json"))
      const { err } = yield* refused(["codegen", "--out", at("cut.ts"), "--object-info", at("cut.json")], nowhere)
      assert.match(Array.join(err, "\n"), /--object-info: "\S+cut\.json"\. Expected: .*valid JSON/)
    })
  )
})
