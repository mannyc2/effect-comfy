/** A workflow saved in the editor's format, converted whole, and the template settings it carries. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option } from "effect"
import { EditorWorkflow, WorkflowProblem } from "../../../src/workflow/index.ts"
import {
  nestedApi,
  nestedEditor,
  subgraphApi,
  subgraphEditor,
  txt2img,
  txt2imgEditor
} from "../../../src/testing/Samples.ts"
import { samples } from "./graphs.ts"

const Problem = WorkflowProblem.WorkflowProblem

// The sample says of its last node which pack it is from too, which the library leaves out.
const txt2imgApi = {
  ...txt2img,
  "9": {
    class_type: "SaveImage",
    inputs: { images: ["8", 0], filename_prefix: "ComfyUI" },
    _meta: { title: "Save Image" }
  }
}

describe("A saved workflow", () => {
  it.effect.each<readonly [workflow: string, saved: unknown, exported: unknown]>([
    ["ComfyUI's default one", txt2imgEditor, txt2imgApi],
    ["one with a subgraph", subgraphEditor, subgraphApi],
    ["one with a subgraph in a subgraph", nestedEditor, nestedApi]
  ])("converts to what Export (API) writes: %s", ([, saved, exported]) =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode(saved)
      assert.deepStrictEqual(yield* EditorWorkflow.toApi(editor, yield* samples), exported)
    })
  )

  // The editor skips such a field of a node (`configureCanonicalField`) and of the file.
  it.effect("may hold null in a field it can leave out", () =>
    Effect.gen(function* () {
      const nodes = Array.map(txt2imgEditor.nodes, (node) => ({
        title: null,
        widgets_values_named: null,
        ...node,
        mode: null
      }))
      const editor = yield* EditorWorkflow.decode({ ...txt2imgEditor, nodes, extra: null, definitions: null })
      assert.deepStrictEqual(yield* EditorWorkflow.toApi(editor, yield* samples), txt2imgApi)
    })
  )

  it.effect("names the classes it uses, those inside its subgraphs too", () =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode(nestedEditor)
      assert.deepStrictEqual(EditorWorkflow.classTypes(editor), ["LoadImage", "SaveImage", "ImageScaleBy"])
    })
  )
})

describe("The template settings in a workflow's extra", () => {
  const settingsIn = Effect.fnUntraced(function* (extra: Readonly<Record<string, unknown>>) {
    return yield* EditorWorkflow.settings(yield* EditorWorkflow.decode({ nodes: [], extra }))
  })

  it.effect("are read, when there are any", () =>
    Effect.gen(function* () {
      const settings = { description: "A cat", params: { prompt: { input: "6.text" } } }
      assert.deepStrictEqual(yield* settingsIn({ "effect-comfy": settings }), Option.some(settings))
      assert.deepStrictEqual(yield* settingsIn({}), Option.none())
    })
  )

  it.effect("are refused when they are not settings", () =>
    Effect.gen(function* () {
      const refused = yield* Effect.flip(settingsIn({ "effect-comfy": 1 }))
      assert.deepStrictEqual(
        Array.map(refused.problems, (problem) => Problem.guards.BadSettings(problem)),
        [true]
      )
    })
  )
})
