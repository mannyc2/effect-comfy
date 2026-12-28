/** `comfy` as the tests of run records use it: on a fake ComfyUI, with its records in a folder of the test's own. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { Effect, FileSystem, Layer, Path, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection } from "effect-comfy"
import { type RunNotes, RunRecords } from "effect-comfy/records"
import { FakeComfy, Samples } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

/** A fake ComfyUI, and what `comfy` runs on. */
export const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor)),
  Layer.provideMerge(
    Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto)
  )
)

/** `comfy` with its records in `directory`, or with none, and with `notes` in place of ComfyUI's add-on. */
export const comfyIn = (
  directory: string | undefined,
  args: ReadonlyArray<string>,
  notes?: Layer.Layer<RunNotes.RunNotes>
) =>
  Effect.andThen(
    // The order of the records is that of when their runs started.
    TestClock.adjust("1 second"),
    Cli.run({
      version: "0.0.0",
      server: ({ host, maxPayload }) => nodeServer({ host, maxPayload }),
      client: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
      logClient: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
      connection: Layer.effect(ComfyConnection.ComfyConnection, Effect.service(ComfyConnection.ComfyConnection)),
      records: directory === undefined ? undefined : RunRecords.layerWith({ directory }),
      notes
    })(args)
  )

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

/** A folder for records, and beside it the workflows the tests run. */
export const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const at = yield* fs.makeTempDirectoryScoped()
  const file = (name: string) => path.join(at, name)
  yield* fs.writeFileString(file("api.json"), yield* toJson(Samples.txt2img))
  yield* fs.writeFileString(file("editor.json"), yield* toJson(Samples.txt2imgEditor))
  yield* fs.writeFileString(
    file("fails.json"),
    yield* toJson({
      "3": { class_type: "Fails", inputs: { seed: 1 } },
      "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
    })
  )
  return { directory: file("records"), file }
})

/** Runs `effect` in what `of` builds anew, for a test that needs more than one of a kind. */
export const provideNew = <A, E, R, Provided, LayerError, Needed>(
  effect: Effect.Effect<A, E, R>,
  of: Layer.Layer<Provided, LayerError, Needed>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.buildWithMemoMap(of, yield* Layer.makeMemoMap, yield* Effect.scope)
      return yield* Effect.provide(effect, context)
    })
  )
