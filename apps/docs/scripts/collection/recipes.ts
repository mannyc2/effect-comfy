/** The collection: a recipe for each workflow, what is like it, and what its settings are set to elsewhere. */
import { Array, Effect, Option, Record, Schema } from "effect"
import type { Neighbor, Recipe } from "../../src/data/Collection.ts"
import type { ModelFile } from "../../src/data/RecipePage.ts"
import { costsOf } from "./costs.ts"
import { places } from "./places.ts"
import { changesBetween } from "../../src/describe/differences.ts"
import { knownFiles } from "../../src/describe/family.ts"
import { comparedWith, featuresOf, type Likeness, packed } from "../../src/describe/likeness.ts"
import { modelsOf } from "../../src/describe/models.ts"
import { partsOf } from "../../src/describe/parts.ts"
import { settingsOf } from "../../src/estimate/settings.ts"
import { picturesOf } from "./pictures.ts"
import { allOf, sized, sizesOf } from "./sizes.ts"
import type { Source } from "./sources.ts"
import { usageIn } from "./usage.ts"

/** Nothing says how large the files of a workflow are. Put its `bytes` in `workflows/words.json`. */
class SizeUnknown extends Schema.TaggedError<SizeUnknown, { readonly brand: unique symbol }>()("SizeUnknown", {
  id: Schema.String,
  files: Schema.Array(Schema.String)
}) {}

export interface Entry {
  readonly source: Source
  readonly recipe: Recipe
  readonly models: ReadonlyArray<ModelFile>
  /** The files that show it, `/collection/<id>.webp` and those beside it. */
  readonly pictures: Effect.Success<ReturnType<typeof picturesOf>>
  readonly near: ReadonlyArray<Neighbor>
}

export const recipes = Effect.fnUntraced(function* (sources: ReadonlyArray<Source>) {
  const sizes = yield* sizesOf(Array.flatMap(sources, ({ editor, workflow }) => modelsOf(workflow, editor)))
  const described = yield* Effect.forEach(
    sources,
    Effect.fnUntraced(function* ({ bytes, editor, family, id, task, workflow }) {
      const read = sized(modelsOf(workflow, editor), sizes)
      // Where nothing says how large a file is, `bytes` does, if it is the only one.
      const models =
        read.length === 1 ? Array.map(read, (file) => ({ ...Record.getSomes({ bytes }), ...file })) : read
      return {
        models,
        bytes: yield* Effect.mapError(
          Effect.fromOption(Option.orElse(allOf(models), () => bytes)),
          () => new SizeUnknown({ id, files: Array.map(models, ({ file }) => file) })
        ),
        parts: partsOf(workflow),
        settings: settingsOf(workflow),
        nodes: Record.size(workflow),
        family: Option.getOrUndefined(family),
        features: featuresOf(workflow, [
          `task ${task}`,
          ...Option.toArray(Option.map(family, (name) => `family ${name}`))
        ])
      }
    })
  )
  const all = Array.zipWith(sources, described, (source, about) => ({ ...source, ...about }))
  const costs = costsOf(all)
  const closest = comparedWith(Array.map(all, ({ features }) => features))
  const near = Array.map(all, ({ features }, index) => closest(features, 7, (other) => other !== index))
  const map = places(near)
  const entries = yield* Effect.forEach(
    Array.zip(sources, described),
    Effect.fnUntraced(function* ([source, about], index) {
      const { date, family, id, opened, picture, summary, task, title } = source
      const pictures = yield* picturesOf(picture)
      const { height, width } = pictures.small
      const recipe: Recipe = {
        id,
        title,
        summary,
        task,
        ...Record.getSomes({ family }),
        date,
        opened,
        bytes: about.bytes,
        nodes: about.nodes,
        parts: about.parts,
        settings: about.settings,
        cost: yield* Effect.fromOption(Array.get(costs, index)),
        picture: { width, height },
        place: yield* Effect.fromOption(Array.get(map, index)),
        kin: Array.getSomes(
          Array.map(
            Array.filter(
              Array.take(
                Option.getOrElse(Array.get(near, index), () => []),
                2
              ),
              ({ likeness }) => likeness > 0.3
            ),
            ({ index: at }) => Option.map(Array.get(sources, at), (other) => other.id)
          )
        )
      }
      const others = Array.getSomes(
        Array.map(
          Option.getOrElse(Array.get(near, index), () => []),
          ({ index: at, likeness }) =>
            Option.map(
              Option.all({ other: Array.get(sources, at), to: Array.get(described, at) }),
              ({ other, to }): Neighbor => ({
                id: other.id,
                likeness: Math.round(likeness * 1000) / 1000,
                ...changesBetween(about, to)
              })
            )
        )
      )
      const entry: Entry = { source, recipe, models: about.models, pictures, near: others }
      return entry
    }),
    { concurrency: 8 }
  )
  const likeness: Likeness = packed(all)
  return {
    entries,
    likeness,
    usage: usageIn(Array.map(sources, ({ workflow }) => workflow)),
    files: knownFiles(Array.zipWith(sources, described, ({ family }, { models }) => ({ family, models })))
  }
})
