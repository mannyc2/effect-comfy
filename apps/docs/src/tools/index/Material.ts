/** A workflow, as much of it as the way into the tools needs to show what each does with it. */
import { Array, Effect, Option, Order, pipe, Schema } from "effect"
import { Query } from "effect/ui"
import { Difference } from "../../data/Collection.ts"
import { Level, Line } from "../../data/Doc.ts"
import { reader } from "../../data/Pages.ts"
import { RecipePage } from "../../data/RecipePage.ts"
import { CannotRead } from "../../open/files.ts"
import { NotHere, Opener } from "../../open/Opener.ts"
import { opensFirst } from "../opensFirst.ts"

export const Material = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** The name of its file, when someone opened it here. */
  file: Schema.NullOr(Schema.String),
  nodes: Schema.Int,
  /** Its own canvas. */
  drawing: Level.fields.drawing,
  /** What it made, where its canvas shows that. */
  result: Level.fields.result,
  /** The start of it as TypeScript. */
  code: Schema.Array(Line),
  /** The workflow that is most like it. */
  near: Schema.NullOr(
    Schema.Struct({ id: Schema.String, title: Schema.String, differences: Schema.Array(Difference) })
  )
})
export type Material = typeof Material.Type

/** The site's own, for someone who comes without a file. */
export const usual = "galaxy-in-a-bottle"

const lines = 9

const materialOf = ({ doc, near, opened, recipe }: RecipePage): Material => {
  const {
    code: { typescript },
    levels: [{ drawing, result }]
  } = doc
  const start = Option.match(Array.head(typescript.statements), { onNone: () => 0, onSome: ({ from }) => from })
  const closest = pipe(
    near,
    Array.filter((each) => each.recipe.coded),
    Array.sortWith(({ likeness }) => -likeness, Order.Number),
    Array.head
  )
  return {
    id: recipe.id,
    title: recipe.title,
    file: opened?.file ?? null,
    nodes: recipe.nodes,
    drawing,
    ...(result !== undefined && result.href !== "" && { result }),
    code: Array.take(Array.drop(typescript.lines, start), lines),
    near: Option.getOrNull(
      Option.map(closest, ({ differences, recipe: { id, title } }) => ({ id, title, differences }))
    )
  }
}

export class GetMaterial extends Query.Service<GetMaterial>()("docs/tools/GetMaterial", {
  args: { id: Schema.String },
  success: Material,
  error: Schema.Union([NotHere, CannotRead]),
  staleTime: "Infinity"
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const { page } = yield* Opener
      const read = yield* reader(RecipePage)
      const ours = (id: string) => Effect.mapError(read(`recipes/${id}`), () => new NotHere({ id }))
      return ({ id }) => Effect.map(opensFirst(id, page, ours), (found) => materialOf(found))
    })
  )
}
