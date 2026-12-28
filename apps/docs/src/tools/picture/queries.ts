/** What the page asks for: the workflow of its address, and the one that is there without. */
import { Array, Effect, Option, Predicate, Schema } from "effect"
import { Query } from "effect/ui"
import { Original } from "../../data/Original.ts"
import { PageMissing, reader } from "../../data/Pages.ts"
import { Shelved } from "../../open/commands.ts"
import { CannotRead } from "../../open/files.ts"
import { NotHere, Opener } from "../../open/Opener.ts"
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

/** An opened file goes by the start of its hash (`open/opens.ts`), and a workflow of the site by its name. */
const isOpened = (id: string): boolean => /^[0-9a-f]{12}$/.test(id)

export class GetSubject extends Query.Service<GetSubject>()("docs/tools/picture/GetSubject", {
  args: { id: Schema.String },
  success: Subject,
  error: Schema.Union([NotHere, CannotRead]),
  staleTime: "Infinity",
  // One that wasn't there is, once someone opens it again.
  tags: [Shelved]
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { page, write } = yield* Opener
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
        return {
          id,
          title: recipe.title,
          file: own?.file ?? `${id}.json`,
          isResult: own?.isResult ?? false,
          editor: yield* write(id, {}, "saved"),
          pictures: result === undefined || result.href === "" ? [] : [{ node: result.node, href: result.href }]
        }
      })
      const ours = (id: string) =>
        Effect.mapBoth(Effect.all([titleOf(`recipes/${id}`), originalOf(`recipes/${id}.open`)], { concurrency: 2 }), {
          onFailure: () => new NotHere({ id }),
          onSuccess: ([{ recipe }, { editor, shown }]) => ({
            id,
            title: recipe.title,
            file: `${id}.json`,
            isResult: false,
            editor,
            pictures: Array.map(shown, ({ href, node }) => ({ node, href }))
          })
        })
      return ({ id }) => (isOpened(id) ? opened(id) : ours(id))
    })
  )
}

const notHere = "This browser doesn’t have that workflow. Open its file again."

/** For someone who came by the address of a file that is on another computer, or that can't be read any more. */
export const whyNot = (error: Option.Option<NotHere | CannotRead>): string =>
  Option.match(error, {
    onNone: () => notHere,
    onSome: (each) => (Predicate.isTagged(each, "CannotRead") ? each.reason : notHere)
  })
