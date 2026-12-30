import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyError, type ComfySchema } from "../../src/index.ts"
import { PoolError, PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { only, passes, passesAfter, silent, up } from "../network.ts"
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

  test.effect("goes to the only backend that has its original, though it is slow to say so", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* opened.on(gpu1, (comfy) => comfy.UploadImage(photo))
      yield* opened.reach(gpu1, { ...up, http: only("/api/view", passesAfter(TestClock.adjust("20 seconds"))) })
      yield* opened.pool("UploadMask", maskOf(photoRef))
      assert.deepStrictEqual(yield* namesOn(opened), [[], ["photo.png", "mask.png"]])
    })
  )

  test.effect.each([
    ["none of several backends has", [{}, {}]],
    ["the only backend has not", [{}]]
  ] as const)("fails with status 404 when %s its original", ([, gpus]) =>
    Effect.gen(function* () {
      const opened = yield* openPool(gpus)
      const error = yield* Effect.flip(opened.pool("UploadMask", maskOf(photoRef)))
      assert.instanceOf(error, ComfyError.ComfyRequestError)
      assert.strictEqual(error.status, 404)
      assert.include(error.message, "photo.png, the picture of the mask")
    })
  )

  test.effect("waits only a moment for the backends that are still looking, once one has its original", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, { connection: { unreachableAfter: "1000 days" } }])
      yield* opened.on(gpu0, (comfy) => comfy.UploadImage(photo))
      yield* opened.reach(gpu1, { ...up, http: ({ path }) => (path === "/api/view" ? silent : passes) })
      yield* Effect.raceFirst(opened.pool("UploadMask", maskOf(photoRef)), Effect.forever(TestClock.adjust("1 second")))
      assert.deepStrictEqual(yield* namesOn(opened), [["photo.png", "mask.png"], []])
    })
  )

  test.effect("is refused when backends have a different file under the name of its original", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* opened.on(gpu0, (comfy) => comfy.UploadImage(photo))
      yield* opened.on(gpu1, (comfy) => comfy.UploadImage({ ...photo, image: new Uint8Array([1, 2, 3]) }))
      const error = yield* Effect.flip(opened.pool("UploadMask", maskOf(photoRef)))
      assert.instanceOf(error, PoolError.BackendRequired)
      assert.deepStrictEqual(error.availableBackends, [gpu0, gpu1])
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

  test.effect("of an output goes to the backend that made it, under a name no other mask has", () =>
    Effect.gen(function* () {
      const opened = yield* openPool([{}, {}])
      yield* Effect.forEach([gpu0, gpu1], (backend) =>
        Effect.gen(function* () {
          yield* Stream.runDrain(PoolRouting.withBackend(opened.pool("Run", { workflow: Samples.txt2img }), backend))
          yield* opened.pool("UploadMask", maskOf({ ...FakeComfy.outputImage, backend }))
        })
      )
      const [first, second] = yield* namesOn(opened)
      assert.deepStrictEqual(first, ["mask.png"])
      assert.match(second![0]!, /^mask-[-0-9a-f]{36}\.png$/u)
    })
  )
})
