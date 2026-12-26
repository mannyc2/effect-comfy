/** What ComfyUI gets for values that JSON has no word for, however a call reaches it. */
import { assert, layer } from "@effect/vitest"
import { Context, DateTime, Effect, Layer, Schema, Stream } from "effect"
import type { HttpServerError } from "effect/http"
import { ComfyClient, ComfySchema } from "../src/index.ts"
import { ComfyBackends, ComfyPool } from "../src/pool/index.ts"
import { Cassette, DryRun, FakeComfy, Samples } from "../src/testing/index.ts"
import { NodeSpec } from "../src/workflow/index.ts"
import { fakeComfyNodeWith } from "./FakeComfyNode.ts"
import { openHost } from "./hosts.ts"
import { node } from "./templates.ts"

const ComfyUI = fakeComfyNodeWith({ assets: true })

// What a program may well give: a setting left out, a division by zero, a time.
const given = {
  left_out: undefined,
  ratio: Number.NaN,
  most: Number.POSITIVE_INFINITY,
  since: DateTime.makeUnsafe(0),
  list: [undefined, 1, { deep: undefined }],
  text: "a robot"
}
const sent = { ratio: null, most: null, since: "1970-01-01T00:00:00.000Z", list: [null, 1, {}], text: "a robot" }

const workflow = { "1": node("PreviewAny", given), left_out: undefined }

type Client = ComfyClient.ComfyClient["Service"]
type Around = Layer.Success<typeof ComfyUI> | Effect.Services<ReturnType<typeof openHost>>

const clientOf = <E, R>(clients: Layer.Layer<ComfyClient.ComfyClient, E, R>) =>
  Effect.map(Layer.build(clients), (built) => Context.get(built, ComfyClient.ComfyClient))

const direct = Layer.fresh(ComfyClient.layerFromConnection)

const Posted = Schema.Struct({
  prompt: Schema.Unknown,
  extra_data: Schema.optionalKey(Schema.Struct({ note: Schema.Unknown }))
})

const lastPrompt = Effect.gen(function* () {
  const fake = yield* FakeComfy.Fake
  const bodies = yield* fake.posted("/prompt")
  return yield* Schema.decodeUnknownEffect(Posted)(bodies[bodies.length - 1])
})

const noted = (note: unknown) => ({
  ...Samples.txt2img,
  "6": node("CLIPTextEncode", { text: "a robot", clip: ["4", 1], note })
})

const queue = (comfy: Client) => comfy("QueuePrompt", { workflow, extraData: { note: given } })

const objectInfo = Schema.decodeUnknownEffect(NodeSpec.ObjectInfo)(Samples.objectInfo)

layer(ComfyUI)("values without a word in JSON", (it) => {
  it.effect.each<readonly [client: string, open: Effect.Effect<Client, HttpServerError.ServeError, Around>]>([
    ["a client in this process", clientOf(direct)],
    [
      "a pool's client",
      clientOf(ComfyPool.layerComfyClient().pipe(Layer.provide(ComfyBackends.layerFromConnection())))
    ],
    ["a client that is recorded", clientOf(Cassette.layerRecord.pipe(Layer.provide(direct)))],
    ["a host's client over WebSocket", Effect.flatMap(openHost(), (host) => host.client())],
    ["a host's client over HTTP", Effect.flatMap(openHost({ protocol: "http" }), (host) => host.client())],
    ["a client for hosts of several ComfyUIs", Effect.flatMap(openHost(), (host) => host.clusterClient())]
  ])("are sent as JSON.stringify writes them by %s", ([, open]) =>
    Effect.gen(function* () {
      const comfy = yield* open
      yield* queue(comfy)
      assert.deepStrictEqual(yield* lastPrompt, {
        prompt: { "1": node("PreviewAny", sent) },
        extra_data: { note: sent }
      })

      const { id } = yield* comfy("UploadAsset", {
        content: new Uint8Array([0, 255]),
        filename: "two.bin",
        tags: ["input"],
        userMetadata: given
      })
      assert.deepStrictEqual((yield* comfy("GetAsset", { id })).userMetadata, sent)
      yield* comfy("UpdateAsset", { id, userMetadata: { note: given } })
      assert.deepStrictEqual((yield* comfy("GetAsset", { id })).userMetadata, { note: sent })

      // A node left undefined is no node, and a value left undefined leaves the workflow's own.
      const { Inline } = ComfySchema.TemplateSource.cases
      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: Inline.make({ workflow: { ...Samples.txt2img, left_out: undefined } }),
          params: { "6.text": undefined }
        })
      )
      assert.deepStrictEqual((yield* lastPrompt).prompt, Samples.txt2img)
    })
  )

  it.effect("are sent as JSON.stringify writes them in a dry run", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(DryRun.layer({ objectInfo: yield* objectInfo }))
      const comfy = Context.get(context, ComfyClient.ComfyClient)
      yield* comfy("QueuePrompt", { workflow: { ...noted(given), left_out: undefined } })
      assert.deepStrictEqual(yield* Context.get(context, DryRun.DryRun).queued, [noted(sent)])
    })
  )

  it.effect("match the recording of the same call", () =>
    Effect.gen(function* () {
      const recording = yield* Layer.build(Cassette.layerRecord.pipe(Layer.provide(direct)))
      const queued = yield* queue(Context.get(recording, ComfyClient.ComfyClient))
      const cassette = yield* Context.get(recording, Cassette.Recorder).cassette
      assert.deepStrictEqual(
        yield* Effect.flatMap(clientOf(Cassette.layerReplay(cassette)), (comfy) => queue(comfy)),
        queued
      )
    })
  )
})
