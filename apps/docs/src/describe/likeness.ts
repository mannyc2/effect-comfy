/**
 * How alike workflows are, by the classes in them and the links between those.
 * What nearly every workflow has counts for little.
 */
import { Array, HashSet, Number, Option, Record, Schema, Predicate } from "effect"
import type { Api } from "../estimate/settings.ts"

export type Features = HashSet.HashSet<string>

/** Another workflow, by its place in a list, and how alike it is: 1 for the same parts. */
export interface Close {
  readonly index: number
  readonly likeness: number
}

// Nodes that hold a value, show something or write a note say nothing of what a workflow does.
const silent =
  /^(?:Primitive|Preview|MarkdownNote|Note|Reroute|Comfy(?:Switch|Math)|String|Get|Save|Load(?:Image|Video|Audio)$)/

/** The features of a workflow: its classes, and which class feeds which. */
export const featuresOf = (api: Api, extra: ReadonlyArray<string> = []): Features => {
  const telling = Array.filter(Record.toEntries(api), ([, { class_type: classType }]) => !silent.test(classType))
  const classAt = new Map(Array.map(telling, ([id, node]) => [id, node.class_type] as const))
  return HashSet.fromIterable([
    ...extra,
    ...classAt.values(),
    ...Array.flatMap(telling, ([, { class_type: classType, inputs }]) =>
      Array.flatMap(Record.values(inputs), (value) => {
        const from = Array.isArray(value) && Predicate.isString(value[0]) ? classAt.get(value[0]) : undefined
        return from === undefined ? [] : [`${from} > ${classType}`]
      })
    )
  ])
}

/** Finds what is most like a workflow in a list of others: the more so, the fewer have what the two share. */
export const comparedWith = (all: ReadonlyArray<Features>) => {
  const holders = new Map<string, number>()
  for (const features of all) {
    for (const feature of features) {
      holders.set(feature, (holders.get(feature) ?? 0) + 1)
    }
  }
  const weigh = (features: Features) =>
    Array.reduce(Array.fromIterable(features), 0, (sum, each) => sum + Math.log(all.length / (holders.get(each) ?? 1)))
  const weights = Array.map(all, (features) => weigh(features))
  return (one: Features, count: number, isOther: (index: number) => boolean = () => true): ReadonlyArray<Close> => {
    const own = weigh(one)
    const others = Array.flatMap(all, (other, index): ReadonlyArray<Close> => {
      if (!isOther(index)) {
        return []
      }
      const shared = weigh(HashSet.intersection(one, other))
      const either = own + Option.getOrElse(Array.get(weights, index), () => 0) - shared
      return [{ index, likeness: either === 0 ? 0 : shared / either }]
    })
    return Array.take(
      Array.sortWith(others, ({ likeness }) => -likeness, Number.Order),
      count
    )
  }
}

/** The features of all recipes, small enough for a page to load. */
export const Likeness = Schema.Struct({
  features: Schema.Array(Schema.String),
  /** What each recipe has of them, by place in that list. */
  recipes: Schema.Array(Schema.Struct({ id: Schema.String, has: Schema.Array(Schema.Int) }))
})
export type Likeness = typeof Likeness.Type

export const packed = (recipes: ReadonlyArray<{ readonly id: string; readonly features: Features }>): Likeness => {
  const features = Array.dedupe(Array.flatMap(recipes, (each) => Array.fromIterable(each.features)))
  const places = new Map(Array.map(features, (feature, index) => [feature, index] as const))
  return {
    features,
    recipes: Array.map(recipes, (each) => ({
      id: each.id,
      has: Array.getSomes(
        Array.map(Array.fromIterable(each.features), (name) => Option.fromUndefinedOr(places.get(name)))
      )
    }))
  }
}

export const unpacked = ({ features, recipes }: Likeness): ReadonlyArray<Features> =>
  Array.map(recipes, ({ has }) =>
    HashSet.fromIterable(Array.getSomes(Array.map(has, (index) => Array.get(features, index))))
  )
