/** What the figure has done for it: a worker draws, and a file that someone opens is read. */
import { Array, Effect, Layer, Option, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { Command } from "effect/ui"
import { HtmlFiles } from "effect/ui/html"
import { Download, Draw } from "../../export/commands.ts"
import { Drawer } from "../../export/Drawer.ts"
import { NodeSpecs } from "../../export/Specs.ts"
import { CannotRead, nameOf } from "../../open/files.ts"
import { read } from "../../open/read.ts"
import { Subject } from "./Drawn.ts"
import * as Worker from "./worker.ts"

const known = Effect.gen(function* () {
  const { specsFor } = yield* NodeSpecs
  const drawer = yield* Drawer
  return {
    drawer,
    specsFor,
    specsOf: (editor: unknown) => Effect.flatMap(drawer.Classes({ editor }), (classes) => specsFor(classes))
  }
})

/** Reads a workflow's file. When it is a picture that the workflow made, the node that shows pictures gets it. */
export class OpenFile extends Command.Service<OpenFile>()("docs/poster/OpenFile", {
  args: { file: Schema.instanceOf(File) },
  success: Subject,
  error: CannotRead,
  mode: "switch"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { drawer, specsFor, specsOf } = yield* known
      const held = yield* Effect.acquireRelease(
        Effect.sync(() => new Set<string>()),
        (all) =>
          Effect.sync(() => {
            for (const href of all) {
              URL.revokeObjectURL(href)
            }
          })
      )
      const endOf = (editor: unknown) =>
        specsOf(editor).pipe(
          Effect.flatMap((specs) => drawer.Read({ editor, specs })),
          Effect.map(({ ends }) => Array.last(ends)),
          Effect.orElseSucceed(() => Option.none())
        )
      return Effect.fnUntraced(function* ({ file }) {
        const bytes = yield* Effect.mapError(
          HtmlFiles.readAsBytes(file),
          () => new CannotRead({ reason: "Your browser could not read this file." })
        )
        const { editor, isResult } = yield* read(bytes, specsFor)
        const end = isResult ? yield* endOf(editor) : Option.none()
        return {
          title: nameOf(file.name),
          editor,
          pictures: Array.map(Array.fromOption(end), ({ id }) => {
            const href = URL.createObjectURL(file)
            held.add(href)
            return { node: id, href }
          })
        }
      })
    })
  )
}

/** Loads what the first picture would have to wait for. */
export class WarmUp extends Command.Service<WarmUp>()("docs/poster/WarmUp", { args: { editor: Schema.Unknown } }) {
  static readonly layer = this.toLayer(
    Effect.map(
      known,
      ({ specsOf }) =>
        ({ editor }) =>
          Effect.ignore(specsOf(editor))
    )
  )
}

export const layer = Layer.mergeAll(Draw.layer, Download.layer, OpenFile.layer, WarmUp.layer).pipe(
  Layer.provide([Worker.layer, FetchHttpClient.layer])
)
