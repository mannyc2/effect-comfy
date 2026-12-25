import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Effect, Layer } from "effect"
import { sources } from "./collection/sources.ts"
import { sized, sizesOf } from "./collection/sizes.ts"
import { modelsOf } from "../src/describe/models.ts"
import { settingsOf } from "../src/estimate/settings.ts"
import * as Gallery from "./gallery.ts"
import { nodeSpecs } from "./specs.ts"
import * as TypeScript from "./typescript.ts"

const program = Effect.gen(function* () {
  const { specs } = yield* nodeSpecs
  const all = yield* sources(specs)
  const sizes = yield* sizesOf(Array.flatMap(all, ({ editor, workflow }) => modelsOf(workflow, editor)))
  yield* Effect.promise(() => Bun.write(process.env.DUMP!, JSON.stringify(Array.map(all, ({ editor, picture: _, workflow, family, bytes, template, by: _by, ...rest }) => ({
    ...rest, family: family._tag === "Some" ? family.value : undefined, bytes: bytes._tag === "Some" ? bytes.value : undefined,
    models: sized(modelsOf(workflow, editor), sizes), settings: settingsOf(workflow), workflow
  })))))
})
NodeRuntime.runMain(program.pipe(Effect.provide(Layer.provideMerge(Gallery.layer, NodeServices.layer))) as any)
