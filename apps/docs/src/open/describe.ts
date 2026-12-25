/**
 * What the site can say of a workflow that nobody has described yet: what it
 * is for, what it loads, and what of the collection is like it. How long it
 * takes goes by that.
 */
import { Array, DateTime, Option, Record } from "effect"
import type { EditorWorkflow } from "effect-comfy/workflow"
import type { Collection, Cost, Recipe, Task, Usage } from "../data/Collection.ts"
import type { Doc } from "../data/Doc.ts"
import type { RecipePage } from "../data/RecipePage.ts"
import { changesBetween } from "../describe/differences.ts"
import { completed, familyOf, type KnownFiles } from "../describe/family.ts"
import { comparedWith, featuresOf, type Likeness, unpacked } from "../describe/likeness.ts"
import { modelsOf } from "../describe/models.ts"
import { normsOf } from "../describe/norms.ts"
import { partsOf } from "../describe/parts.ts"
import { summaryOf } from "../describe/summary.ts"
import { tellingOf } from "../describe/telling.ts"
import { taskOf } from "../describe/task.ts"
import { costOf } from "../estimate/cost.ts"
import { sizedLike } from "../estimate/unsized.ts"
import { type Api, settingsOf, subjectOf } from "../estimate/settings.ts"
import { takesOf } from "../estimate/takes.ts"
import { inputsOf, packsOf } from "./needs.ts"
import { titleFor } from "./title.ts"

/** The collection, ready to hold a workflow beside. */
export interface Others {
  readonly recipes: ReadonlyArray<Recipe>
  readonly closeTo: (features: ReturnType<typeof featuresOf>) => ReadonlyArray<Close>
  readonly usage: ReadonlyArray<Usage>
  readonly files: KnownFiles
}

interface Close {
  readonly recipe: Recipe
  readonly likeness: number
}

export const othersFrom = (options: {
  readonly collection: Collection
  readonly likeness: Likeness
  readonly usage: ReadonlyArray<Usage>
  readonly files: KnownFiles
}): Others => {
  const { files, likeness, usage } = options
  const { recipes } = options.collection
  const byId = Record.fromEntries(Array.map(recipes, (recipe) => [recipe.id, recipe] as const))
  const closest = comparedWith(unpacked(likeness))
  return {
    recipes,
    usage,
    files,
    closeTo: (features) =>
      Array.getSomes(
        Array.map(closest(features, recipes.length), ({ index, likeness: close }) =>
          Option.map(
            Option.flatMap(Array.get(likeness.recipes, index), ({ id }) => Record.get(byId, id)),
            (recipe) => ({ recipe, likeness: close })
          )
        )
      )
  }
}

/** One that shares less than this with a workflow says nothing of it. */
const least = 0.08

/** Of those that are close, the one whose times say most: with the same model, for the same task. */
const alikeIn = (close: ReadonlyArray<Close>, family: string | undefined, task: Task): Option.Option<Recipe> => {
  const some = Array.filter(close, ({ likeness }) => likeness >= least)
  const first = (is: (recipe: Recipe) => boolean) => Array.findFirst(some, ({ recipe }) => is(recipe))
  return Option.map(
    Option.firstSomeOf([
      first((recipe) => family !== undefined && recipe.family === family && recipe.task === task),
      first((recipe) => family !== undefined && recipe.family === family),
      first((recipe) => recipe.task === task),
      Array.head(close)
    ]),
    ({ recipe }) => recipe
  )
}

const nothing: Cost = {
  files: 2,
  once: 1,
  step: 0.1,
  steps: 1,
  looks: 1,
  words: 1,
  model: 1,
  room: 1,
  decoding: 1,
  memory: 2,
  isRough: true,
  preferred: 0.5
}

export const describe = (options: {
  readonly id: string
  /** The name of its file. */
  readonly file: string
  readonly isOnDisk: boolean
  /** When it was opened, in milliseconds. */
  readonly at: number
  /** The file is a picture that the workflow made. */
  readonly isResult: boolean
  readonly editor: EditorWorkflow.EditorWorkflow
  readonly workflow: Api
  /** The classes that this site doesn't know. */
  readonly unknown: ReadonlyArray<string>
  readonly doc: Doc
  /** The size of what it makes, as far as that is known. */
  readonly size: { readonly width: number; readonly height: number }
  readonly others: Others
}): RecipePage => {
  const { at, doc, editor, file, id, isOnDisk, isResult, others, size, unknown, workflow } = options
  const named = completed(modelsOf(workflow, editor), others.files)
  const task = taskOf(workflow)
  const family = familyOf(named, others.files)
  const models = sizedLike(named, Option.getOrUndefined(family), others.files)
  const parts = partsOf(workflow)
  const settings = settingsOf(workflow)
  const telling = tellingOf(doc)
  const known = [`task ${task}`, ...Option.toArray(Option.map(family, (name) => `family ${name}`))]
  const close = others.closeTo(featuresOf(workflow, known))
  const like = alikeIn(close, Option.getOrUndefined(family), task)
  const cost = costOf({
    workflow,
    models,
    task,
    family: Option.getOrUndefined(family),
    preferred: 0.5,
    like: Option.match(like, { onNone: () => nothing, onSome: (other) => other.cost })
  })
  const near = Array.take(
    Array.filter(close, ({ likeness }) => likeness >= least),
    7
  )
  const about = { parts, settings, family: Option.getOrUndefined(family) }
  const recipe: Recipe = {
    id,
    title: titleFor(file, { prompt: Option.map(subjectOf(workflow).prompt, ({ text }) => text), telling }),
    summary: summaryOf({
      task,
      family,
      // Without a model, the node that says most says what is done.
      parts: task === "other" && Option.isNone(family) && parts.length === 0 ? Option.toArray(telling) : parts,
      settings
    }),
    task,
    ...Record.getSomes({ family }),
    date: DateTime.formatIsoDateUtc(DateTime.makeUnsafe(at)),
    opened: 0,
    // Nobody says how large someone's own files are.
    bytes: 0,
    nodes: Record.size(workflow),
    parts,
    settings,
    cost,
    picture: size,
    place: Option.match(Array.head(near), {
      onNone: () => ({ x: 0.5, y: 0.5 }),
      onSome: ({ recipe: nearest }) => nearest.place
    }),
    kin: Array.map(
      Array.filter(Array.take(near, 2), ({ likeness }) => likeness > 0.3),
      ({ recipe: other }) => other.id
    )
  }
  return {
    recipe,
    models,
    doc,
    takes: takesOf(
      workflow,
      Array.map(doc.code.typescript.statements, ({ node }) => node),
      cost
    ),
    near: Array.map(near, ({ likeness, recipe: other }) => ({
      id: other.id,
      likeness: Math.round(likeness * 1000) / 1000,
      ...changesBetween(about, other),
      recipe: other
    })),
    usage: Array.filter(others.usage, ({ classType }) => Record.has(doc.classes, classType)),
    ...Record.getSomes({ norms: normsOf(others.recipes, Option.getOrUndefined(family)) }),
    opened: {
      file,
      isOnDisk,
      at,
      isResult,
      ...packsOf(editor, unknown),
      reads: inputsOf(workflow),
      ...Record.getSomes({ like: Option.map(like, (each) => ({ id: each.id, title: each.title })) })
    }
  }
}
