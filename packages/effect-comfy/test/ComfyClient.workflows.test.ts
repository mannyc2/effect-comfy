/** The workflows a user keeps on the server, and the gallery of templates. */
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Layer, Option, Record, Schema } from "effect"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"

const Env = ComfyClient.layerFromConnection.pipe(Layer.provideMerge(FakeComfyNode))

const client = ComfyClient.ComfyClient

const at = (path: string) => ComfySchema.WorkflowPath.make(path)
const called = (name: string) => ComfySchema.GalleryName.make(name)

describe("ComfySchema.WorkflowPath", () => {
  // The editor keeps files of its own in the folder, whose names start with a dot.
  it.each<readonly [path: string, isPath: boolean]>([
    ["fox.json", true],
    ["portraits/fox.json", true],
    ["../secrets.json", false],
    [".index.json", false],
    [".hidden/fox.json", false],
    ["notes.txt", false]
  ])("%s names a workflow: %s", (path, isPath) => {
    assert.strictEqual(Schema.is(ComfySchema.WorkflowPath)(path), isPath)
  })
})

layer(Env, { buildPerTest: true })("A user's workflows", (test) => {
  const paths = Effect.gen(function* () {
    const entries = yield* (yield* client)("ListWorkflows")
    return Array.map(entries, ({ path }) => path)
  })

  test.effect("are listed with their size and age, without the editor's bookmarks and other files", () =>
    Effect.gen(function* () {
      const entries = yield* (yield* client)("ListWorkflows")
      const modified = DateTime.makeUnsafe(1_764_000_000_250)
      assert.deepStrictEqual(entries, [
        { path: at("txt2img.json"), size: 100, modified },
        { path: at("api/upscale.json"), size: 100, modified }
      ])
    })
  )

  test.effect("are read as they were saved", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { extra } = yield* comfy("GetWorkflow", { path: at("txt2img.json") })
      assert.deepStrictEqual(extra, { "effect-comfy": FakeComfy.savedSettings })
    })
  )

  test.effect("are saved in new folders, and replaced only when asked to be", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const { files } = yield* FakeComfy.Fake
      const copy = { path: at("copies/fox.json"), workflow: yield* comfy("GetWorkflow", { path: at("txt2img.json") }) }
      const other = { ...copy, workflow: { nodes: [] } }
      assert.strictEqual((yield* comfy("SaveWorkflow", copy)).path, copy.path)
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("SaveWorkflow", other)),
        new ComfyError.WorkflowExists({ path: copy.path })
      )
      assert.deepStrictEqual(Record.get(yield* files, "workflows/copies/fox.json"), Option.some(copy.workflow))
      yield* comfy("SaveWorkflow", { ...other, overwrite: true })
      assert.deepStrictEqual(yield* comfy("GetWorkflow", { path: copy.path }), other.workflow)
    })
  )

  test.effect("are moved, not onto another, and deleted", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const from = at("txt2img.json")
      const to = at("archive/txt2img.json")
      const taken = at("api/upscale.json")
      assert.strictEqual((yield* comfy("MoveWorkflow", { from, to })).path, to)
      // ComfyUI lists the files by name, whatever folder they are in.
      assert.deepStrictEqual(yield* paths, [to, taken])
      assert.deepStrictEqual(
        yield* Effect.flip(comfy("MoveWorkflow", { from: to, to: taken })),
        new ComfyError.WorkflowExists({ path: taken })
      )
      yield* comfy("DeleteWorkflow", { path: to })
      assert.deepStrictEqual(yield* paths, [taken])
    })
  )

  test.effect("that are not there are named in the error", () =>
    Effect.gen(function* () {
      const comfy = yield* client
      const path = at("missing.json")
      const missing = new ComfyError.WorkflowNotFound({ path })
      assert.deepStrictEqual(yield* Effect.flip(comfy("GetWorkflow", { path })), missing)
      assert.deepStrictEqual(yield* Effect.flip(comfy("DeleteWorkflow", { path })), missing)
      assert.deepStrictEqual(yield* Effect.flip(comfy("MoveWorkflow", { from: path, to: at("b.json") })), missing)
    })
  )

  test.effect("are those of the user the client is for", () =>
    Effect.gen(function* () {
      const { baseUrl } = yield* ComfyConnection.ComfyConnection
      const alice = yield* Layer.build(ComfyClient.layer({ baseUrl, user: "alice" }))
      yield* Effect.provideContext(paths, alice)
      yield* paths
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).users, ["alice", ""])
    })
  )
})

layer(Env)("The template gallery", (test) => {
  test.effect("has ComfyUI's templates, then the custom nodes'", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* (yield* client)("ListTemplates"), [
        {
          _tag: "Builtin",
          name: called("default"),
          group: "Basics",
          title: "Image Generation",
          description: "Make a picture",
          mediaType: "image",
          tags: ["Text to Image", "Image"],
          models: ["SD1.5"],
          size: 4_265_146_304,
          usage: 120
        },
        { _tag: "Custom", name: called("scale-photo"), module: called("comfyui-scaler") }
      ])
    })
  )

  test.effect.each<readonly [what: string, query: string, names: ReadonlyArray<string>]>([
    ["by what it does", "txt2img", ["default"]],
    ["of a custom node by its name", "scale my photo", ["scale-photo"]],
    ["that is not there, as none", "lip sync", []]
  ])("finds a template %s", ([, query, names]) =>
    Effect.gen(function* () {
      const found = yield* (yield* client)("SearchTemplates", { query, localOnly: true })
      assert.deepStrictEqual(
        Array.map(found, ({ name }) => name),
        Array.map(names, (name) => called(name))
      )
    })
  )
})
