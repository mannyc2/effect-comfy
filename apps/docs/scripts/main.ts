/** Writes everything that the site shows and that isn't code of its own. `vite build` runs it first. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Config, Effect, Layer, Option, Record, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import { Fonts } from "effect-comfy/draw"
import { NodeSpec } from "effect-comfy/workflow"
import { withLayer } from "../src/app/withLayer.ts"
import { Collection, Usage } from "../src/data/Collection.ts"
import { Kinds } from "../src/data/Kinds.ts"
import { Original } from "../src/data/Original.ts"
import { RecipePage } from "../src/data/RecipePage.ts"
import { KnownFiles } from "../src/describe/family.ts"
import { Likeness } from "../src/describe/likeness.ts"
import { kindsOf } from "./collection/kinds.ts"
import { pageOf } from "./collection/pages.ts"
import { recipes } from "./collection/recipes.ts"
import { sources } from "./collection/sources.ts"
import { writeExamples } from "./examples.ts"
import { publish, publishData } from "./files.ts"
import * as Gallery from "./gallery.ts"
import * as Layouts from "./layouts.ts"
import { writeClasses } from "./nodes/classes.ts"
import { samples } from "./samples.ts"
import { nodeSpecs } from "./specs.ts"
import * as TypeScript from "./typescript.ts"

// While you work on one, `DOCS_ONLY=flux-schnell` writes that page alone.
const only = Config.String("DOCS_ONLY").pipe(
  Config.map((ids) => String.split(ids, ",")),
  Config.option
)
// `DOCS_PART=2/8` writes every eighth page, for a run that has other processes write the rest.
const part = Config.String("DOCS_PART").pipe(
  Config.map((text) => String.split(text, "/")),
  Config.map(([index, count = "1"]) => ({ index: Number(index), count: Number(count) })),
  Config.withDefault({ index: 0, count: 1 })
)

const program = Effect.gen(function* () {
  const { definitions, specs } = yield* nodeSpecs
  const wanted = yield* only
  const { count, index: own } = yield* part
  const { entries, files, likeness, usage } = yield* recipes(yield* sources(specs))
  // What there is one of, the first of the processes writes.
  if (own === 0) {
    const all = Array.map(entries, ({ recipe }) => recipe)
    yield* publishData("collection", Collection, { source: Gallery.commit, recipes: all })
    yield* publishData("kinds", Kinds, kindsOf(all))
    yield* publishData("nodes", NodeSpec.ObjectInfo, definitions)
    // What a page compares a workflow with that someone opens on it.
    yield* publishData("likeness", Likeness, likeness)
    yield* publishData("usage", Schema.Array(Usage), usage)
    yield* publishData("files", KnownFiles, files)
    yield* Effect.forEach(entries, ({ pictures: { large, small, tiny }, recipe: { id } }) =>
      Effect.all([
        publish(`collection/${id}.webp`, small.bytes),
        publish(`collection/${id}-tiny.webp`, tiny.bytes),
        publish(`collection/${id}-large.webp`, large.bytes)
      ])
    )
    yield* writeClasses({ definitions, specs, entries })
    yield* writeExamples(definitions)
    yield* withLayer(samples, TypeScript.layer)
  }
  const others = Record.fromEntries(Array.map(entries, (entry) => [entry.recipe.id, entry] as const))
  const asked = Option.match(wanted, {
    onNone: () => entries,
    onSome: (ids) => Array.filter(entries, ({ recipe }) => Array.contains(ids, recipe.id))
  })
  const written = Array.filter(asked, (_, index) => index % count === own)
  yield* Effect.forEach(
    written,
    Effect.fnUntraced(function* (entry) {
      const { original, page } = yield* pageOf({ entry, definitions, specs, usage, others })
      yield* publishData(`recipes/${entry.recipe.id}`, RecipePage, page)
      yield* publishData(`recipes/${entry.recipe.id}.open`, Original, original)
    })
  )
})

NodeRuntime.runMain(
  program.pipe(
    Effect.provide(
      Layer.provideMerge(
        Layer.mergeAll(Fonts.layer, Gallery.layer, Layouts.layer, Digest.layerWebCrypto),
        NodeServices.layer
      )
    )
  )
)
