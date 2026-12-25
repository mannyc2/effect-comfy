/** Fetches the gallery and makes its pictures, once, before the processes that all write a part of the pages from them. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Layer } from "effect"
import { Digest } from "effect/crypto"
import { picturesOf } from "./collection/pictures.ts"
import { sources } from "./collection/sources.ts"
import * as Gallery from "./gallery.ts"
import { nodeSpecs } from "./specs.ts"

NodeRuntime.runMain(
  Effect.gen(function* () {
    const { specs } = yield* nodeSpecs
    yield* Effect.forEach(yield* sources(specs), ({ picture }) => picturesOf(picture), {
      concurrency: 8,
      discard: true
    })
  }).pipe(Effect.provide(Layer.provideMerge(Layer.merge(Gallery.layer, Digest.layerWebCrypto), NodeServices.layer)))
)
