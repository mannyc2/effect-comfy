/** The collection: a recipe for each workflow, what is like it, and what its settings are set to elsewhere. */
import { Array, Effect, FileSystem, Option, Path, Record } from "effect"
import { EditorWorkflow } from "effect-comfy/workflow"
import type { Neighbor, Recipe } from "../../src/data/Collection.ts"
import { folder } from "../files.ts"
import { costsOf } from "./costs.ts"
import { places } from "./places.ts"
import { changesBetween } from "../../src/describe/differences.ts"
import { knownFiles } from "../../src/describe/family.ts"
import { comparedWith, featuresOf, type Likeness, packed } from "../../src/describe/likeness.ts"
import { modelsOf } from "../../src/describe/models.ts"
import { partsOf } from "../../src/describe/parts.ts"
import { type Api, settingsOf } from "../../src/estimate/settings.ts"
import type { Source } from "./sources.ts"
import { sizeOf, still } from "./still.ts"
import { usageIn } from "./usage.ts"

// Every class of a workflow, those in its subgraphs too, where what runs can't be told.
const classesOf = (editor: EditorWorkflow.EditorWorkflow): Api =>
  Record.fromEntries(
    Array.map(EditorWorkflow.classTypes(editor), (name) => [name, { class_type: name, inputs: {} }] as const)
  )

/** The picture of a recipe at one size, made once. */
const pictureOf = Effect.fnUntraced(function* (name: string, bytes: Uint8Array, longest: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const file = path.join(folder, "public", "collection", name)
  if (yield* fs.exists(file)) {
    return yield* sizeOf(yield* fs.readFile(file))
  }
  const { bytes: small, height, width } = yield* still(bytes, longest)
  yield* fs.makeDirectory(path.dirname(file), { recursive: true })
  yield* fs.writeFile(file, small)
  return { width, height }
})

export interface Entry {
  readonly source: Source
  readonly recipe: Recipe
  /** The size of the larger picture, `/collection/<id>-large.webp`. */
  readonly large: { readonly width: number; readonly height: number }
  readonly near: ReadonlyArray<Neighbor>
}

export const recipes = Effect.fnUntraced(function* (sources: ReadonlyArray<Source>) {
  const described = Array.map(sources, ({ editor, family, task, workflow }) => {
    const known = Option.getOrElse(workflow, () => classesOf(editor))
    return {
      parts: partsOf(known),
      settings: Option.match(workflow, { onNone: () => ({}), onSome: (found) => settingsOf(found) }),
      nodes: Record.size(known),
      family: Option.getOrUndefined(family),
      features: featuresOf(known, [`task ${task}`, ...Option.toArray(Option.map(family, (name) => `family ${name}`))])
    }
  })
  const all = Array.zipWith(sources, described, (source, about) => ({ ...source, ...about }))
  const costs = costsOf(all)
  const closest = comparedWith(Array.map(all, ({ features }) => features))
  const near = Array.map(all, ({ features }, index) => closest(features, 7, (other) => other !== index))
  const map = places(near)
  const entries = yield* Effect.forEach(
    Array.zip(sources, described),
    Effect.fnUntraced(function* ([source, about], index) {
      const { bytes, date, family, id, opened, picture, summary, task, title, workflow } = source
      const small = yield* pictureOf(`${id}.webp`, picture, 320)
      yield* pictureOf(`${id}-tiny.webp`, picture, 112)
      const large = yield* pictureOf(`${id}-large.webp`, picture, 960)
      const recipe: Recipe = {
        id,
        title,
        summary,
        task,
        ...Record.getSomes({ family }),
        date,
        opened,
        bytes,
        nodes: about.nodes,
        parts: about.parts,
        settings: about.settings,
        cost: yield* Effect.fromOption(Array.get(costs, index)),
        picture: small,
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
        ),
        coded: Option.isSome(workflow)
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
      const entry: Entry = { source, recipe, large, near: others }
      return entry
    }),
    { concurrency: 8 }
  )
  const likeness: Likeness = packed(all)
  return {
    entries,
    likeness,
    usage: usageIn(Array.getSomes(Array.map(sources, ({ workflow }) => workflow))),
    files: knownFiles(
      Array.getSomes(
        Array.map(sources, ({ editor, family, workflow }) =>
          Option.map(workflow, (found) => ({ family, models: modelsOf(found, editor) }))
        )
      )
    )
  }
})
