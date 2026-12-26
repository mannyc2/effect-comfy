/** The page of a recipe: its workflow opened, how a run of it goes, and what is like it. */
import { Array, Effect, Option, Record } from "effect"
import { EditorWorkflow, type NodeSpec } from "effect-comfy/workflow"
import type { Settings, Usage } from "../../src/data/Collection.ts"
import type { Original } from "../../src/data/Original.ts"
import type { RecipePage } from "../../src/data/RecipePage.ts"
import type { Specs } from "../../src/engine/code.ts"
import { modelsOf } from "../../src/describe/models.ts"
import { normsOf } from "../../src/describe/norms.ts"
import { showing } from "../../src/describe/showing.ts"
import { open } from "../../src/engine/open.ts"
import { hrefOf } from "../gallery.ts"
import { Layouts } from "../layouts.ts"
import type { Entry } from "./recipes.ts"
import { takesOf } from "../../src/estimate/takes.ts"
import { takesOf as takesMeasured } from "./measured.ts"

// The gallery's picture is a small copy of what comes out.
const sizeOf = (copy: Entry["pictures"]["large"], { height, width }: Settings) =>
  width !== undefined && height !== undefined && Math.abs((width / height / copy.width) * copy.height - 1) < 0.02
    ? { width, height }
    : { width: copy.width, height: copy.height }

/** The page of a recipe, by the entries of the others, and what it takes to open it again. */
export const pageOf = Effect.fnUntraced(function* (options: {
  readonly entry: Entry
  readonly definitions: NodeSpec.ObjectInfo
  readonly specs: Specs
  readonly usage: ReadonlyArray<Usage>
  readonly others: Readonly<Record<string, Entry>>
}) {
  const { definitions, entry, others, specs, usage } = options
  const { measured, near, pictures, recipe, source } = entry
  const { editor, workflow } = source
  const layouts = yield* Layouts
  const shown = Option.toArray(
    Option.map(showing(workflow), (node) => ({
      node,
      href: `/collection/${recipe.id}-large.webp`,
      ...sizeOf(pictures.large, recipe.settings)
    }))
  )
  const known = yield* layouts.of(editor)
  const { doc, placements } = yield* open({ editor, workflow, specs, shown, placements: known })
  if (Record.isEmptyRecord(known)) {
    yield* layouts.keep(editor, placements)
  }
  const takes = takesOf(
    workflow,
    Array.map(doc.code.typescript.statements, ({ node }) => node),
    recipe.cost
  )
  const page: RecipePage = {
    recipe,
    ...Option.match(source.template, {
      onNone: () => ({}),
      onSome: (template) => ({
        template,
        gallery: { href: hrefOf(template), ...Record.getSomes({ by: source.by }) }
      })
    }),
    models: modelsOf(workflow, editor),
    doc,
    takes: Option.match(measured, { onNone: () => takes, onSome: (run) => takesMeasured(run, takes) }),
    near: Array.getSomes(
      Array.map(near, (each) => Option.map(Record.get(others, each.id), (other) => ({ ...each, recipe: other.recipe })))
    ),
    usage: Array.filter(usage, ({ classType }) => Record.has(doc.classes, classType)),
    ...Record.getSomes({
      norms: normsOf(
        Array.map(Record.values(others), (each) => each.recipe),
        recipe.family
      )
    })
  }
  const classes = new Set(EditorWorkflow.classTypes(editor))
  const original: Original = {
    editor,
    workflow,
    definitions: Record.filter(definitions, (_, name) => classes.has(name)),
    placements,
    shown
  }
  return { page, original }
})
