/** Everything the page of one recipe shows. */
import { Schema } from "effect"
import { Neighbor, Recipe, Usage } from "./Collection.ts"
import { Norms } from "../describe/norms.ts"
import { Doc } from "./Doc.ts"
import { Opened } from "./Opened.ts"

/** What a node of a run took, in the order they ran, on the GPU that the others are compared with. */
export const Take = Schema.Struct({
  node: Schema.String,
  seconds: Schema.Finite,
  /** Seconds more to read its files, when they are not in memory. */
  load: Schema.optionalKey(Schema.Finite),
  steps: Schema.optionalKey(Schema.Int),
  /** Seconds of one step, where someone measured that. A sampler also takes time before the first. */
  step: Schema.optionalKey(Schema.Finite)
})
export type Take = typeof Take.Type

/** A model file that a workflow loads. */
export const ModelFile = Schema.Struct({
  file: Schema.String,
  /** The folder of ComfyUI's `models` that it goes in. */
  folder: Schema.String,
  /** Where the workflow says to get it. */
  url: Schema.optionalKey(Schema.String)
})
export type ModelFile = typeof ModelFile.Type

export const RecipePage = Schema.Struct({
  recipe: Recipe,
  /** Its name in ComfyUI's gallery. One made for this site has none. */
  template: Schema.optionalKey(Schema.String),
  /** Where it is there, and who made it if the gallery names someone. */
  gallery: Schema.optionalKey(Schema.Struct({ href: Schema.String, by: Schema.optionalKey(Schema.String) })),
  models: Schema.Array(ModelFile),
  doc: Doc,
  takes: Schema.Array(Take),
  near: Schema.Array(Schema.Struct({ ...Neighbor.fields, recipe: Recipe })),
  usage: Schema.Array(Usage),
  /** What others with the same model are set to. */
  norms: Schema.optionalKey(Norms),
  /** Only for a workflow that someone opened here. */
  opened: Schema.optionalKey(Opened)
})
export type RecipePage = typeof RecipePage.Type
