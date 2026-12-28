import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { type Array, Effect, FileSystem, Option, Path } from "effect"
import { ComfySchema } from "effect-comfy"
import { Samples } from "effect-comfy/testing"
import type { Workflow } from "effect-comfy/workflow"
import { readTemplate } from "../src/internal/workflows.ts"

const text = (holds: string) => new TextEncoder().encode(holds)

const read = (reference: string) => readTemplate(reference, Option.none())

// The template source as plain fields, to compare with what a test expects.
const fields = (source: ComfySchema.TemplateSource): Readonly<Record<string, unknown>> =>
  ComfySchema.TemplateSource.match(source, {
    Saved: ({ path }) => ({ saved: path }),
    Gallery: ({ module, name }) => ({ gallery: name, module }),
    Inline: () => ({ inline: true })
  })

layer(NodeServices.layer)("workflow references", (it) => {
  it.effect("reads saved: as a saved workflow's path", () =>
    Effect.gen(function* () {
      const saved = yield* read("saved:portraits/fox.json")
      assert.strictEqual(saved.name, "fox")
      assert.deepStrictEqual(fields(saved.source), { saved: "portraits/fox.json" })
    })
  )

  it.effect("reads gallery: with or without a custom node, split at the first /", () =>
    Effect.gen(function* () {
      const core = yield* read("gallery:basic")
      assert.deepStrictEqual(fields(core.source), { gallery: "basic", module: undefined })
      const custom = yield* read("gallery:comfyui-scaler/scale-photo")
      assert.strictEqual(custom.name, "scale-photo")
      assert.deepStrictEqual(fields(custom.source), { gallery: "scale-photo", module: "comfyui-scaler" })
      const nested = yield* read("gallery:sd/x/basic")
      assert.deepStrictEqual(fields(nested.source), { gallery: "x/basic", module: "sd" })
    })
  )

  // Each says what was given, since `run` and `mcp` print nothing else.
  it.effect.each<readonly [reference: string, reason: RegExp]>([
    ["saved:../fox.json", /./],
    ["saved:", /./],
    ["gallery:/basic", /./],
    ["gallery:basic/", /./],
    ["saved-fox.json", /^There is no such file$/]
  ])("refuses %s by its name", ([reference, reason]) =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(read(reference))
      assert.strictEqual(refused.given, reference)
      assert.match(refused.reason, reason)
    })
  )

  // Writes these files in a new folder, and reads the first.
  const readFirst = Effect.fnUntraced(function* (
    files: Array.NonEmptyReadonlyArray<readonly [name: string, holds: Uint8Array]>
  ) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* Effect.orDie(fs.makeTempDirectoryScoped())
    yield* Effect.forEach(files, ([name, holds]) => Effect.orDie(fs.writeFile(path.join(folder, name), holds)))
    return yield* Effect.mapError(read(path.join(folder, files[0][0])), (refused) => ({
      file: path.basename(refused.given),
      reason: refused.reason
    }))
  })

  const ran = '{"1":{"class_type":"LoadImage","inputs":{"image":"fox.png"}}}'
  const nodes = { "1": { class_type: "LoadImage", inputs: { image: "fox.png" } } }
  const drawn = '{"nodes":[],"links":[]}'
  const graph = { nodes: [], links: [] }

  it.effect.each<readonly [what: string, name: string, holds: Uint8Array, workflow: Workflow.Workflow]>([
    ["JSON", "fox.json", text(ran), nodes],
    ["JSON called a picture", "fox.png", text(drawn), graph],
    [
      "what ComfyUI ran to make a picture, not the graph beside it",
      "fox.png",
      Samples.png(Samples.pngText("workflow", drawn), Samples.pngText("prompt", ran)),
      nodes
    ],
    ["the graph of a picture of the workflow", "drawn.png", Samples.png(Samples.pngText("workflow", drawn)), graph],
    ["a PNG under another name", "download", Samples.png(Samples.pngText("prompt", ran)), nodes]
  ])("reads %s", ([, name, holds, workflow]) =>
    Effect.gen(function* () {
      const { source } = yield* readFirst([[name, holds]])
      assert.deepStrictEqual(source, ComfySchema.TemplateSource.cases.Inline.make({ workflow }))
    })
  )

  it.effect.each<
    readonly [
      what: string,
      files: Array.NonEmptyReadonlyArray<readonly [name: string, holds: Uint8Array]>,
      refused: string,
      reason: RegExp
    ]
  >([
    [
      "text",
      [["notes.png", text("a fox")]],
      "notes.png",
      /^This is neither JSON nor a PNG, .* If ComfyUI made it, open it there, and save the workflow as a file\.$/
    ],
    [
      "JSON that is no workflow",
      [["list.json", text("[1]")]],
      "list.json",
      /^This is not a ComfyUI workflow\. Save one from ComfyUI/
    ],
    [
      "another kind of picture",
      [["fox.png", new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 11, 8, 0, 2, 0, 3, 1, 1, 0x11, 0])]],
      "fox.png",
      /^This is neither JSON nor a PNG/
    ],
    ["a PNG without a workflow", [["fox.png", Samples.png()]], "fox.png", /^This PNG holds no workflow/],
    [
      "settings beside it that are none",
      [
        ["fox.json", text("{}")],
        ["fox.template.json", text("oops")]
      ],
      "fox.template.json",
      /JSON/
    ]
  ])("refuses %s, and says which file", ([, files, refused, reason]) =>
    Effect.gen(function* () {
      const said = yield* Effect.flip(readFirst(files))
      assert.strictEqual(said.file, refused)
      assert.match(said.reason, reason)
    })
  )
})
