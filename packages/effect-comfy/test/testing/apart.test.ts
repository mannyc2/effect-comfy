/** Several fakes, recordings and dry runs in one program, where Effect builds each layer once. */
import { assert, describe, it } from "@effect/vitest"
import { Context, Effect, Layer, Schema } from "effect"
import type { HttpServerError } from "effect/http"
import { Reactivity } from "effect/reactivity"
import { ComfyClient, ComfyConnection, type ComfyError } from "../../src/index.ts"
import { Cassette, DryRun, FakeComfy, Samples } from "../../src/testing/index.ts"
import { NodeSpec } from "../../src/workflow/index.ts"
import { fakeComfyNodeWith } from "../FakeComfyNode.ts"

// Builds layers as one program does: what they have in common, it builds once.
const program = Effect.map(Effect.all([Layer.makeMemoMap, Effect.scope]), ([memoMap, scope]) => ({
  build: <A, E>(built: Layer.Layer<A, E>) => Layer.buildWithMemoMap(built, memoMap, scope)
}))

const inMemory = (name: string) => FakeComfy.layerClientWith({ features: { name } })
const onServer = (name: string) => fakeComfyNodeWith({ features: { name } })

const ofHost = (name: string) =>
  Layer.unwrap(Effect.map(FakeComfy.hostUrl, (url) => ComfyClient.layerRemote({ url, token: FakeComfy.token }))).pipe(
    Layer.provide(onServer(name))
  )

const dryRun = (name: string) =>
  Layer.unwrap(
    Effect.map(Effect.orDie(Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo)), (objectInfo) =>
      DryRun.layer({ objectInfo, features: { name } })
    )
  )

describe("two in one program", () => {
  it.effect.each<
    readonly [
      kind: string,
      clientOf: (
        name: string
      ) => Layer.Layer<ComfyClient.ComfyClient, HttpServerError.ServeError | ComfyError.ComfyRequestError>
    ]
  >([
    ["fakes in memory", (name) => inMemory(name)],
    ["fakes on servers", (name) => Layer.fresh(ComfyClient.layerFromConnection).pipe(Layer.provide(onServer(name)))],
    ["hosts of fakes", (name) => ofHost(name)],
    ["recordings", (name) => Cassette.layerRecord.pipe(Layer.provide(inMemory(name)))],
    ["dry runs", (name) => dryRun(name)],
    ["dry runs of a server", (name) => DryRun.layerFromClient.pipe(Layer.provide(inMemory(name)))]
  ])("%s answer each for itself", ([, clientOf]) =>
    Effect.gen(function* () {
      const { build } = yield* program
      const names = yield* Effect.forEach(["first", "second"], (name) =>
        Effect.flatMap(Effect.orDie(build(clientOf(name))), (context) =>
          Effect.map(Context.get(context, ComfyClient.ComfyClient)("GetFeatures"), (features) => features["name"])
        )
      )
      assert.deepStrictEqual(names, ["first", "second"])
    })
  )

  it.effect.each<
    readonly [
      kind: string,
      fake: Layer.Layer<FakeComfy.Fake | ComfyConnection.ComfyConnection, HttpServerError.ServeError>
    ]
  >([
    ["in memory", inMemory("one")],
    ["on a server", onServer("one")]
  ])("uses of one fake %s share it, and the program's queries", ([, fake]) =>
    Effect.gen(function* () {
      const { build } = yield* program
      const [one, same] = yield* Effect.all([Effect.orDie(build(fake)), Effect.orDie(build(fake))])
      assert.strictEqual(Context.get(one, FakeComfy.Fake), Context.get(same, FakeComfy.Fake))
      const { reactivity } = Context.get(one, ComfyConnection.ComfyConnection)
      assert.strictEqual(reactivity, Context.get(yield* build(Reactivity.layer), Reactivity.Reactivity))
    })
  )
})
