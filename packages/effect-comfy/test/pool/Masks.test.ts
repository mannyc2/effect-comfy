import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Stream } from "effect"
import { ComfyError, type ComfySchema } from "../../src/index.ts"
import { PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { passes, silent, up } from "../network.ts"
import { gpu0, gpu1, openPool } from "../pools.ts"
import { loading, type Pool } from "../uploads.ts"

// ComfyUI opens the original and the mask with Pillow, so both are images, of one size.
const photo = { image: FakeComfy.imageBytes, filename: "photo.png" }
const photoRef: ComfySchema.ImageRef = { filename: "photo.png", subfolder: "", type: "input" }
const maskOf = (originalRef: ComfySchema.ImageRef) => ({
  image: FakeComfy.imageBytes,
  filename: "mask.png",
  originalRef
})

/** The names of the files each ComfyUI was given, `gpu-0` first. */
const namesOn = ({ fakes }: Pool) =>
  Effect.forEach(fakes, (fake) => Effect.map(fake.uploads, (files) => Array.map(files, ({ file }) => file.filename)))

layer(NodeSocket.layerWebSocketConstructor)("A mask", (test) => {
  test.effect("goes where its original is, also when the pool did not put that there", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}], { order: [gpu0, gpu1] })
      yield* opened.on(gpu1, (comfy) => comfy.UploadImage(photo))
      yield* opened.pool("UploadMask", maskOf(photoRef))
      assert.deepStrictEqual(yield* namesOn(opened), [[], ["photo.png", "mask.png"]])
      assert.deepStrictEqual(yield* opened.decisions, [["UploadMask", gpu1, false]])
    })
  )

  test.effect("fails with status 404 when no backend has its original", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      const error = yield* Effect.flip(opened.pool("UploadMask", maskOf(photoRef)))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.strictEqual(error.status, 404)
    })
  )

  test.effect("does not wait for the backends that are still looking, once one has its original", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* opened.on(gpu0, (comfy) => comfy.UploadImage(photo))
      yield* opened.reach(gpu1, { ...up, http: ({ path }) => (path === "/api/view" ? silent : passes) })
      yield* opened.pool("UploadMask", maskOf(photoRef))
      assert.deepStrictEqual(yield* namesOn(opened), [["photo.png", "mask.png"], []])
    })
  )

  test.effect("goes to a copy of its original on a backend that takes work", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* PoolRouting.withBackend(opened.pool("UploadImage", photo), gpu0)
      yield* PoolRouting.withBackend(opened.pool("QueuePrompt", { workflow: loading("photo.png") }), gpu1)
      yield* opened.backends.drain(gpu0)
      yield* opened.pool("UploadMask", maskOf(photoRef))
      assert.deepStrictEqual(yield* namesOn(opened), [["photo.png"], ["photo.png", "mask.png"]])
    })
  )

  test.effect("is what ComfyUI makes of it in a pool of one, which looks for nothing first", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}])
      const answer = yield* opened.pool("UploadMask", maskOf(photoRef))
      assert.deepStrictEqual(answer, { filename: "mask.png", subfolder: "", type: "input" })
      assert.deepStrictEqual(yield* namesOn(opened), [[]])
    })
  )

  test.effect("of an output goes to the backend that made it, under a name no other mask has", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Effect.forEach([gpu0, gpu1], (backend) =>
        Effect.gen(function* () {
          yield* Stream.runDrain(PoolRouting.withBackend(opened.pool("Run", { workflow: Samples.txt2img }), backend))
          yield* opened.pool("UploadMask", maskOf({ ...FakeComfy.outputImage, backend }))
        })
      )
      assert.deepStrictEqual(yield* namesOn(opened), [["mask.png"], ["mask (1).png"]])
    })
  )
})
