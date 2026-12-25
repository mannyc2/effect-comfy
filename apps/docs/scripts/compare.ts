/** Compares the pairs that the page for it shows by itself: `data/compare/<a>..<b>.json`. It reads the recipes that `main.ts` wrote. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Path, Schema } from "effect"
import { Fonts } from "effect-comfy/draw"
import { NodeSpec } from "effect-comfy/workflow"
import { Original } from "../src/data/Original.ts"
import { compare } from "../src/tools/compare/compare.ts"
import { Comparison } from "../src/tools/compare/Comparison.ts"
import { fileOf, ready } from "../src/tools/compare/ready.ts"
import { folder, publishData } from "./files.ts"

const read = Effect.fnUntraced(function* <A, I>(name: string, schema: Schema.Codec<A, I>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(folder, "public", "data", `${name}.json`))
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(text)
})

const program = Effect.gen(function* () {
  const givenOf = Effect.fnUntraced(function* (id: string) {
    const { definitions, editor, workflow } = yield* read(`recipes/${id}.open`, Original)
    return { given: { editor, workflow }, specs: NodeSpec.fromObjectInfo(definitions) }
  })
  yield* Effect.forEach(
    ready,
    Effect.fnUntraced(function* ({ a, b }) {
      const [one, other] = [yield* givenOf(a), yield* givenOf(b)]
      const comparison = yield* compare({ a: one.given, b: other.given }, { ...one.specs, ...other.specs })
      yield* publishData(fileOf(a, b), Comparison, comparison)
    })
  )
})

NodeRuntime.runMain(program.pipe(Effect.provide(Layer.provideMerge(Fonts.layer, NodeServices.layer))))
