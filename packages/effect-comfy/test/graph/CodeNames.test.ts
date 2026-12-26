/** The names a workflow's module declares, whatever its options ask for. */
import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { asCode } from "./written.ts"

const note = { "1": { class_type: "Note", inputs: { text: "a cat" }, _meta: { title: "Note" } } }

describe("The name of the workflow in its module", () => {
  // What else would have that name in the module gives way.
  it.effect.each<readonly [name: string, declaration: string]>([
    ["workflow", "{ workflow, ids } = Graph.compile({ note })"],
    ["txt2img", "{ workflow: txt2img, ids } = Graph.compile({ note })"],
    ["ids", "{ workflow: ids, ids: ids1 } = Graph.compile({ note })"],
    ["Graph", "{ workflow: Graph, ids } = Graph1.compile({ note })"],
    ["note", "{ workflow: note, ids } = Graph.compile({ note2 })"]
  ])("can be %s", ([name, declaration]) =>
    Effect.gen(function* () {
      const { source, workflow } = yield* asCode(note, {}, { name })
      assert.include(source, `export const ${declaration}\n`)
      assert.deepStrictEqual(workflow, note)
    })
  )
})
