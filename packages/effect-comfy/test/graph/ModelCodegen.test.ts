/** The names of a server's model files, as `comfy models` writes them for the editor to suggest. */
import { assert, describe, expectTypeOf, it } from "@effect/vitest"
import { Array, Effect, Record, String } from "effect"
import { Graph, ModelCodegen } from "../../src/graph/index.ts"
import { classOf, type Inputs } from "../classes.ts"

// What `comfy models` writes, for a class that only this file has.
declare module "../../src/graph/index.ts" {
  interface ModelNames {
    MadeUpLoader: {
      model: "folder/made-up-one.safetensors" | "made-up-two.safetensors"
      loras: { name: "made-up-lora.safetensors" }
      sampler: "made-up-sampler"
    }
  }
}

// What the generator writes for classes with these required inputs.
const written = (classes: Readonly<Record<string, Inputs>>) =>
  Effect.map(Effect.all(Record.map(classes, (required, classType) => classOf(classType, required))), (specs) =>
    ModelCodegen.generate(specs)
  )

// A list of rows, each with these inputs.
const rows = (required: Inputs) => ["COMFY_DYNAMICGROUP_V3", { min: 0, max: 50, template: { required } }]

describe("A module of model names", () => {
  it.effect("has the names of each loader's files, by class and input, a custom node's too", () =>
    Effect.gen(function* () {
      const { classTypes, source } = yield* written({
        UNETLoader: {
          unet_name: [["made-up-one.safetensors", "SD1.5\\made-up-two.safetensors", "made-up-one.safetensors"], {}],
          weight_dtype: [["default", "fp8_e4m3fn"], {}]
        },
        "Made Up|loader": {
          model: ["COMBO", { options: ["None", 'a "quoted" one.gguf'] }],
          strength: ["FLOAT", { default: 1 }]
        },
        LoadLoraModel: {
          loras: rows({ lora_name: ["COMBO", { options: ["made-up-lora.safetensors"] }], strength: ["FLOAT", {}] })
        }
      })
      assert.deepStrictEqual(classTypes, ["UNETLoader", "Made Up|loader", "LoadLoraModel"])
      assert.strictEqual(
        source,
        `/**
 * The model names of a ComfyUI server, written by \`comfy models\` for the editor
 * to suggest. Everything compiles the same without this file. Do not commit it:
 * the names are those of the files on that server.
 */

import type {} from "effect-comfy/graph"

declare module "effect-comfy/graph" {
  interface ModelNames {
    UNETLoader: {
      unet_name:
        | "made-up-one.safetensors"
        | "SD1.5\\\\made-up-two.safetensors"
    }
    "Made Up|loader": {
      model:
        | "None"
        | "a \\"quoted\\" one.gguf"
    }
    LoadLoraModel: {
      loras: {
        lora_name:
          | "made-up-lora.safetensors"
      }
    }
  }
}
`
      )
    })
  )

  it.effect("has a long list once, and then the type of the input that it was written for", () =>
    Effect.gen(function* () {
      const files = ["COMBO", { options: Array.makeBy(20, (index) => `made-up-${index}.safetensors`) }]
      const { source } = yield* written({
        LoadLoraModel: { loras: rows({ lora_name: files }) },
        LoraStack: { lora_1: files, lora_2: files }
      })
      assert.lengthOf(String.split(source, "made-up-19.safetensors"), 2)
      const first = 'ModelNames["LoadLoraModel"]["loras"]["lora_name"]'
      assert.include(source, `    LoraStack: {\n      lora_1: ${first}\n      lora_2: ${first}\n    }`)
    })
  )

  it.effect.each<readonly [what: string, input: unknown]>([
    ["a list with no file in it", [[], {}]],
    ["a list of folders", [["a-folder", "another"], {}]],
    ["a list of the user's own pictures", [["photo.png"], { image_upload: true }]],
    ["a list that the editor asks for later", ["COMBO", { remote: { route: "/internal/files/output" } }]],
    ["rows that name no file", rows({ strength: ["FLOAT", {}] })]
  ])("has nothing of %s", ([, input]) =>
    Effect.gen(function* () {
      const { classTypes, source } = yield* written({ Loader: { input } })
      assert.deepStrictEqual(classTypes, [])
      assert.include(source, "\n  interface ModelNames {}\n")
    })
  )
})

describe("With a module of model names", () => {
  const inputs = {
    model: Graph.file(),
    other: Graph.optional(Graph.file()),
    sampler: Graph.combo(["euler", "ddim"]),
    loras: Graph.dynamicGroup({ name: Graph.file(), strength: Graph.float({ default: 1 }) }, { min: 0, max: 50 })
  }
  const Named = Graph.node("MadeUpLoader", { inputs, outputs: [["MODEL", "MODEL"]] })
  const Unnamed = Graph.node("AnotherLoader", { inputs, outputs: [["MODEL", "MODEL"]] })
  type Any = string | Graph.Output<"COMBO">

  it("a class suggests its names and takes any other string, in a call and in graph.add", () => {
    type Given = Parameters<typeof Named>[0]
    // Not equal to `Any`: TypeScript has kept the names, and not made one `string` of them.
    expectTypeOf<Given["model"]>().toEqualTypeOf<
      "folder/made-up-one.safetensors" | "made-up-two.safetensors" | (string & {}) | Graph.Output<"COMBO">
    >()
    expectTypeOf<Given["model"]>().not.toEqualTypeOf<Any>()
    expectTypeOf<NonNullable<Given["loras"]>[number]["name"]>().toEqualTypeOf<
      "made-up-lora.safetensors" | (string & {}) | Graph.Output<"COMBO">
    >()

    const name: string = "not-on-that-server.safetensors"
    const { workflow } = Graph.compile({ loaded: Named({ model: name, sampler: "euler" }) })
    assert.strictEqual(workflow["1"]?.inputs["model"], name)
    const added = Graph.build((graph) => {
      graph.add(Named, { model: name, sampler: "euler" })
    })
    assert.deepStrictEqual(added, workflow)
  })

  it("nothing changes for an input that it has no names for, nor for a fixed choice", () => {
    type Given = Parameters<typeof Named>[0]
    expectTypeOf<Given["other"]>().toEqualTypeOf<Any | undefined>()
    expectTypeOf<Given["sampler"]>().toEqualTypeOf<"euler" | "ddim" | Graph.Output<"COMBO">>()
    expectTypeOf<Parameters<typeof Unnamed>[0]>().toEqualTypeOf<Graph.Values<typeof inputs>>()
    expectTypeOf<Parameters<typeof Unnamed>[0]["model"]>().toEqualTypeOf<Any>()
  })
})
