/** Opens a workflow: everything that a page shows of it, from the file and the node classes alone. */
import { Array, Effect } from "effect"
import type { ApiWorkflow, EditorWorkflow } from "effect-comfy/workflow"
import type { Arrangement, Doc } from "../data/Doc.ts"
import type { Shown } from "../data/Original.ts"
import type { Placements } from "../data/Placements.ts"
import { type Changes, changed } from "./changes.ts"
import { classesOf } from "./classes.ts"
import { json, type Specs, typescript } from "./code.ts"
import { levelsOf } from "./levels.ts"

export const open = Effect.fnUntraced(function* (options: {
  /** As ComfyUI's editor saves it, for the drawing. */
  readonly editor: EditorWorkflow.EditorWorkflow
  /** As ComfyUI runs it, for the code. */
  readonly workflow: ApiWorkflow.ApiWorkflow
  readonly specs: Specs
  readonly shown?: ReadonlyArray<Shown>
  /** The classes that nothing but the workflow's file tells of. */
  readonly guessed?: ReadonlyArray<string>
  readonly changes?: Changes
  readonly arrangement?: Arrangement
  /** Where everything is in this arrangement, if that is known. */
  readonly placements?: Placements
}) {
  const { arrangement = "tidy", changes = {}, editor, guessed, placements: known = {}, shown = [], specs } = options
  const workflow = changed(options.workflow, changes)
  const { levels, placements } = yield* levelsOf({
    editor,
    workflow,
    specs,
    shown,
    changes,
    arrangement,
    placements: known
  })
  const [first] = levels
  const rows = new Set(
    Array.flatMap(levels, ({ nodes }) =>
      Array.flatMap(nodes, ({ id, inputs }) =>
        Array.flatMap(inputs, ({ key, row, sets = [] }) =>
          row === undefined ? [] : Array.map([{ node: id, key }, ...sets], (each) => `${each.node}/${each.key}`)
        )
      )
    )
  )
  const doc: Doc = {
    description: first.drawing.scene.description,
    arrangement,
    levels,
    code: {
      typescript: yield* typescript(workflow, specs, (node, input) => rows.has(`${node}/${input}`)),
      json: json(workflow, specs)
    },
    classes: classesOf(workflow, specs, guessed)
  }
  return { doc, placements }
})
