/** What only a page that changes a workflow loads: the library's drawing, and the typefaces it measures text with. */
import { Effect, Layer, Record, Schema } from "effect"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { Arrangement } from "../data/Doc.ts"
import { Original } from "../data/Original.ts"
import { arranged } from "./arranged.ts"
import { type Changes, changed } from "./changes.ts"
import { open } from "./open.ts"
import * as Typefaces from "./typefaces.ts"

export const start = Effect.gen(function* () {
  const fonts = yield* Layer.build(Typefaces.layer)
  /** Gives what works on a workflow with other values, for the file of one. */
  return Effect.fnUntraced(function* (file: unknown) {
    const { definitions, placements, ...original } = yield* Schema.decodeUnknownEffect(Original)(file)
    const { editor, workflow } = original
    const specs = NodeSpec.fromObjectInfo(definitions)
    return {
      definitions,
      draw: (changes: Changes, arrangement: Arrangement) =>
        open({ ...original, specs, changes, arrangement, ...(arrangement === "tidy" && { placements }) }).pipe(
          Effect.map(({ doc }) => doc),
          Effect.provide(fonts)
        ),
      write: Effect.fnUntraced(function* (changes: Changes, arrangement: Arrangement) {
        const written = Record.isEmptyRecord(changes)
          ? editor
          : yield* EditorWorkflow.withValues(editor, changed(workflow, changes), specs)
        if (arrangement === "saved") {
          return written
        }
        const { doc } = yield* Effect.provide(open({ ...original, specs, changes, arrangement, placements }), fonts)
        return yield* Effect.provide(
          arranged({
            editor: written,
            workflow: changed(workflow, changes),
            specs,
            levels: doc.levels,
            placements
          }),
          fonts
        )
      })
    }
  })
})
