/**
 * The module `comfy codegen` writes for each recorded ComfyUI, and one for
 * classes made to collide: each loads, exports every class under its own name,
 * and compiles.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record } from "effect"
import { NodeCodegen } from "../../src/graph/index.ts"
import type { NodeSpec } from "../../src/workflow/index.ts"
import { classesOf } from "../classes.ts"
import * as Project from "../graph/project.ts"
import { generatedClasses } from "../graph/written.ts"
import * as Recording from "./Recording.ts"

// Loading a module finds a name that it declares or exports twice; only the
// compiler finds a key written twice, or a default that is none of its choices.
const check = Effect.fnUntraced(function* (specs: Readonly<Record<string, NodeSpec.NodeSpec>>) {
  const classes = yield* generatedClasses(specs)
  const unexported = Array.filter(
    Record.keys(specs),
    (classType) => !Option.exists(Record.get(classes, classType), (found) => found.classType === classType)
  )
  const project = yield* Project.make
  yield* project.write("nodes.ts", NodeCodegen.generate(specs, { importFrom: yield* Project.graphPath }).source)
  assert.deepStrictEqual(yield* project.compile, Project.nothingWrong)
  return unexported
}, Effect.scoped)

const empty = (name: string) => [name, { name, input: {}, output: [] }] as const

// Names that are a keyword, the module's own or made up for another class, an
// input in both groups, a default that is none of its choices, a repeated
// output, and text that would end a comment or a string early.
const collisions = {
  ...Record.fromEntries(
    Array.map(
      ["await", "default", "delete", "delete1", "generatedFrom", "generatedFrom1", "Graph", "a|b", "a_b"],
      (name) => empty(name)
    )
  ),
  Pick: {
    name: "Pick",
    description: "Ends */ a comment",
    input: {
      required: {
        image: ["IMAGE"],
        method: [["a", "b"], { default: "c" }],
        seed: ["INT", { default: 0, min: 0, max: 2 ** 64 }],
        quoted: [['say "hi"', "back\\slash", "line\nbreak"]],
        format: [
          "COMFY_DYNAMICCOMBO_V3",
          { options: [{ key: "png", inputs: { required: { bits: [["8", "16"]] } } }, { key: "exr" }] }
        ],
        images: ["COMFY_AUTOGROW_V3", { template: { input: { required: { image: ["IMAGE", {}] } }, prefix: "image" } }]
      },
      optional: { image: ["MASK"], ["__proto__"]: ["INT", { default: 1 }] }
    },
    output: ["IMAGE", "IMAGE", "IMAGE"],
    output_name: ["IMAGE", "IMAGE_2", "IMAGE"]
  }
}

layer(NodeServices.layer)("The generated module of classes made to collide", (made) => {
  made.effect(
    "loads and compiles",
    () =>
      Effect.gen(function* () {
        // What the module says of itself keeps that name.
        assert.deepStrictEqual(yield* check(yield* classesOf(collisions)), ["generatedFrom"])
      }),
    { timeout: 60_000 }
  )
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(
    `The generated module of ComfyUI ${version}`,
    (recorded) => {
      recorded.effect(
        "loads and compiles, with every class under its own name",
        () =>
          Effect.gen(function* () {
            const { objectInfo } = yield* Recording.Recording
            assert.deepStrictEqual(yield* check(yield* classesOf(yield* objectInfo)), [])
          }),
        { timeout: 120_000 }
      )
    }
  )
}
