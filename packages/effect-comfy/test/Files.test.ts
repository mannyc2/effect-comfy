import { assert, layer } from "@effect/vitest"
import { Array, Effect, Formatter, Option, Stream, String } from "effect"
import { ComfyClient, type ComfyConnection, type ComfyError, ComfySchema, UploadStream } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"
import * as Png from "../src/testing/internal/png.ts"

/** The mode of an image, and the samples of its pixels one after the other. */
const samplesOf = (bytes: Uint8Array) =>
  Effect.map(Png.decode(bytes), (image) => Option.map(image, ({ mode, samples }) => [mode, [...samples]]))

const input = (subfolder: string, filename: string): ComfySchema.ImageRef => ({ filename, subfolder, type: "input" })

type Sends = Effect.Effect<
  ComfySchema.ImageRef,
  ComfyError.ComfyRequestError,
  ComfyClient.ComfyClient | ComfyConnection.ComfyConnection
>

layer(FakeComfy.layerClient, { buildPerTest: true })("A file on ComfyUI", (test) => {
  test.effect("is downloaded whole, or as one channel", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      assert.deepStrictEqual(yield* comfy("GetImage", FakeComfy.outputImage), FakeComfy.imageBytes)
      const channels = yield* Effect.forEach(["rgb", "a"] as const, (channel) =>
        Effect.flatMap(comfy("GetImage", { ...FakeComfy.outputImage, channel }), (bytes) => samplesOf(bytes))
      )
      assert.deepStrictEqual(Array.getSomes(channels), [
        ["RGB", [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]],
        ["RGBA", [0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 255]]
      ])
    })
  )

  test.effect("that isn't there fails with status 404", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const error = yield* Effect.flip(comfy("GetImage", { ...FakeComfy.outputImage, filename: "nope.png" }))
      assert.strictEqual(error.status, 404)
    })
  )

  test.effect("is uploaded to a folder, and asks to replace nothing unless told to", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const upload = { image: FakeComfy.imageBytes, filename: "cat.png", subfolder: "pets" }
      assert.deepStrictEqual(yield* comfy("UploadImage", upload), input("pets", "cat.png"))
      yield* comfy("UploadImage", { ...upload, overwrite: true })
      assert.deepStrictEqual(
        Array.map(yield* fake.uploadBodies, (body) => String.includes(body, 'name="overwrite"')),
        [false, true]
      )
    })
  )

  // Under the fake's own `cat.png` is another picture, which a wrong answer would read.
  const cat = { image: new Uint8Array([1, 2, 3]), filename: "masks/cat.png" }
  const image = { ...cat, image: FakeComfy.imageBytes }

  test.effect.each<readonly [call: string, send: Sends, stored: ComfySchema.ImageRef]>([
    [
      "UploadImage",
      Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("UploadImage", cat)),
      input("masks", "cat.png")
    ],
    [
      "UploadImage to a subfolder",
      Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("UploadImage", { ...cat, subfolder: "pets" })),
      input("pets/masks", "cat.png")
    ],
    [
      "UploadMask",
      Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        comfy("UploadMask", { ...image, originalRef: FakeComfy.outputImage })
      ),
      input("masks", "cat.png")
    ],
    ["UploadStream.direct", UploadStream.direct({ ...cat, image: Stream.make(cat.image) }), input("masks", "cat.png")]
  ])("whose name holds a folder is in that folder: %s", ([, send, stored]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const ref = yield* send
      assert.deepStrictEqual(ref, stored)
      const written = Array.map(yield* fake.uploads, ({ bytes }) => bytes)
      assert.deepStrictEqual([yield* comfy("GetImage", ref)], written)
      // As the library before 0.0.12 answered, and a caller may have kept it.
      const old = { ...ref, filename: `${ref.subfolder}/${ref.filename}`, subfolder: "" }
      assert.deepStrictEqual([yield* comfy("GetImage", old)], written)
    })
  )

  test.effect("whose name holds a folder is found by the template it is uploaded for", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      yield* Stream.runDrain(
        comfy("RunTemplate", {
          source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: Samples.upscale }),
          uploads: { "Photo.image": { bytes: cat.image, filename: cat.filename } }
        })
      )
      assert.deepStrictEqual(
        Array.map(yield* fake.uploads, ({ file }) => file),
        [input("masks", "cat.png")]
      )
      assert.include(Formatter.format(yield* fake.submittedWorkflows), "masks/cat.png")
    })
  )
})

layer(FakeComfy.layerClient, { buildPerTest: true })("A mask", (test) => {
  const opaque = { width: 2, height: 2, mode: "RGB", samples: new Uint8Array(12), text: [] } as const

  test.effect("gives the original its alpha: none makes it opaque", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const upload = { filename: "subject.png", subfolder: "edits" }
      const originalRef = yield* comfy("UploadImage", { ...upload, image: FakeComfy.imageBytes })
      const image = yield* Png.encode(opaque)
      const mask = yield* comfy("UploadMask", { ...upload, image, originalRef, type: "input", overwrite: true })
      assert.deepStrictEqual(mask, input("edits", "subject.png"))
      assert.deepStrictEqual(
        yield* samplesOf(yield* comfy("GetImage", mask)),
        Option.some(["RGBA", [255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255]])
      )
    })
  )

  test.effect("of a file ComfyUI does not have is refused, where ComfyUI says that it stored it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const image = yield* Png.encode(opaque)
      const mask = comfy("UploadMask", { image, filename: "mask.png", originalRef: input("", "nope.png") })
      assert.strictEqual((yield* Effect.flip(mask)).status, 404)
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/upload/mask"), [])
    })
  )
})
