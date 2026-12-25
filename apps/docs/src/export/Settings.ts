/** How a workflow is drawn, as someone sets it: names, that the worker turns into what the library takes. */
import { Schema } from "effect"

export const Arrangement = Schema.Literals(["tidy", "steps", "rows", "cards", "saved"])
export type Arrangement = typeof Arrangement.Type

export const LookName = Schema.Literals(["nodes2", "classic", "overview"])
export type LookName = typeof LookName.Type

export const Colors = Schema.Literals(["dark", "light"])
export type Colors = typeof Colors.Type

export const SizeName = Schema.Literals(["fit", "og", "square", "landscape", "vertical"])
export type SizeName = typeof SizeName.Type

/** What is around the nodes: a window on one of the first five, just the canvas, or nothing. */
export const Ground = Schema.Literals(["picture", "aurora", "gradient", "dots", "blueprint", "canvas", "nothing"])
export type Ground = typeof Ground.Type

/** Some of a workflow: a group by its place among the groups, or what is in a subgraph by the id of its node. */
export const Part = Schema.TaggedUnion({
  Whole: {},
  Group: { index: Schema.Finite },
  Inside: { id: Schema.String }
})
export type Part = typeof Part.Type

export const Settings = Schema.Struct({
  part: Part,
  arrangement: Arrangement,
  /** The notes of the author, which are about where the nodes were. An arrangement of theirs always has them. */
  notes: Schema.Boolean,
  look: LookName,
  colors: Colors,
  size: SizeName,
  ground: Ground,
  /** What the window's tab says. */
  title: Schema.String
})
export type Settings = typeof Settings.Type

export const usual = (title: string, hasPicture: boolean): Settings => ({
  part: Part.cases.Whole.make({}),
  arrangement: "tidy",
  notes: false,
  look: "nodes2",
  colors: "dark",
  size: "fit",
  ground: hasPicture ? "picture" : "gradient",
  title
})
