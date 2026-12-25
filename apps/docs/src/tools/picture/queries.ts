/** What the page asks for: the workflow of its address, and the one that is there without. */
import { Array, Effect, Schema } from "effect"
import { Query } from "effect/ui"
import { Original } from "../../data/Original.ts"
import { PageMissing, reader } from "../../data/Pages.ts"
import { CannotRead } from "../../open/files.ts"
import { NotHere, Opener } from "../../open/Opener.ts"
import { opensFirst } from "../opensFirst.ts"
import { Still, Subject } from "./Subject.ts"

export class GetStill extends Query.Service<GetStill>()("docs/tools/picture/GetStill", {
  success: Still,
  error: PageMissing,
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(Effect.map(reader(Still), (read) => () => read("labs/picture")))
}

/** What a workflow of the site is called. */
const Titled = Schema.Struct({ recipe: Schema.Struct({ title: Schema.String }) })

export class GetSubject extends Query.Service<GetSubject>()("docs/tools/picture/GetSubject", {
  args: { id: Schema.String },
  success: Subject,
  error: Schema.Union([NotHere, CannotRead]),
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { definitions, page, write } = yield* Opener
      const titleOf = yield* reader(Titled)
      const originalOf = yield* reader(Original)

      const opened = Effect.fnUntraced(function* (id: string) {
        const {
          doc: {
            levels: [{ result }]
          },
          opened: own,
          recipe
        } = yield* page(id)
        const { classes, editor } = yield* Effect.all(
          { classes: definitions(id), editor: write(id, {}, "saved") },
          { concurrency: 2 }
        )
        return {
          id,
          title: recipe.title,
          file: own?.file ?? `${id}.json`,
          isResult: own?.isResult ?? false,
          editor,
          pictures: result === undefined || result.href === "" ? [] : [{ node: result.node, href: result.href }],
          definitions: classes
        }
      })
      const ours = (id: string) =>
        Effect.all([titleOf(`recipes/${id}`), originalOf(`recipes/${id}.open`)], { concurrency: 2 }).pipe(
          Effect.map(([{ recipe }, { definitions: classes, editor, shown }]) => ({
            id,
            title: recipe.title,
            file: `${id}.json`,
            isResult: false,
            editor,
            pictures: Array.map(shown, ({ href, node }) => ({ node, href })),
            definitions: classes
          })),
          Effect.mapError(() => new NotHere({ id }))
        )
      return ({ id }) => opensFirst(id, opened, ours)
    })
  )
}
