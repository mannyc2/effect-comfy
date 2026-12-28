/** The addresses at which a host of several ComfyUIs serves their files and previews: whose a request gets, and when none. */
import { assert, layer } from "@effect/vitest"
import { Bytes, Effect } from "effect"
import { CircuitBreaker } from "effect/persistence"
import { RpcSerialization } from "effect/rpc"
import { ComfySchema } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { bearer, openPoolHost, rpcOf } from "../hosts.ts"
import { down } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { workflow } from "../runs.ts"
import { bytesOf, textOf } from "../uploads.ts"

const login = bearer(FakeComfy.token)

layer(Platform)("A file asked of a host of several ComfyUIs", (test) => {
  test.effect.each<readonly [name: string, path: string, named: string | undefined, answer: number | string]>([
    ["that one of them has", "/images/one.png?type=input", undefined, "on gpu-1"],
    ["that each made one of", `/images/${FakeComfy.outputImage.filename}`, undefined, 400],
    [
      "that each has one of, with the backend's name",
      "/images/both.png?type=input&backend=gpu-1",
      undefined,
      "gpu-1's"
    ],
    ["that each has one of, with the backend's name in a header", "/images/both.png?type=input", "gpu-1", "gpu-1's"],
    [
      "with one backend's name and another in a header",
      "/images/both.png?type=input&backend=gpu-1",
      "gpu-0",
      "gpu-1's"
    ],
    ["at the backend's own address", "/backends/gpu-1/images/both.png?type=input", undefined, "gpu-1's"],
    ["at the address of one that lacks it", "/backends/gpu-0/images/one.png?type=input", undefined, 404],
    ["that none of them has", "/images/none.png?type=input", undefined, 404],
    ["of a backend it doesn't have", "/images/one.png?type=input&backend=gpu-9", undefined, 404],
    ["of a backend with a name that none can have", "/images/one.png?type=input&backend=%20", undefined, 404],
    ["at the address of a backend it doesn't have", "/backends/gpu-9/images/one.png?type=input", undefined, 404]
  ])("%s", ([, path, named, answer]) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}])
      // Uploaded past the pool, which would have given the second of a name another one.
      yield* pool.on(gpu0, ({ UploadImage }) => UploadImage({ image: bytesOf("gpu-0's"), filename: "both.png" }))
      yield* pool.on(gpu1, ({ UploadImage }) => UploadImage({ image: bytesOf("gpu-1's"), filename: "both.png" }))
      yield* pool.on(gpu1, ({ UploadImage }) => UploadImage({ image: bytesOf("on gpu-1"), filename: "one.png" }))
      const { send } = yield* openPoolHost(pool)
      const response = yield* send("GET", path, named === undefined ? login : { ...login, "x-comfy-backend": named })
      const got = response.status === 200 ? textOf(new Uint8Array(yield* response.arrayBuffer)) : response.status
      assert.strictEqual(got, answer)
      if (got === 400) {
        assert.include(yield* response.text, "?backend=")
      }
    }).pipe(Effect.scoped)
  )

  test.effect("answers 502 while its backend is down, and 503 once the pool has given it up", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}], { circuitBreaker: { tripPolicy: CircuitBreaker.consecutive(1) } })
      const { send } = yield* openPoolHost(pool)
      yield* pool.reach(gpu1, down)
      const image = `/backends/gpu-1/images/${FakeComfy.outputImage.filename}`
      assert.strictEqual((yield* send("GET", image, login)).status, 502)
      yield* pool.until(gpu1, ({ circuit }) => circuit === "Open")
      assert.strictEqual((yield* send("GET", image, login)).status, 503)
      // One it doesn't have is never given up: it isn't there.
      const absent = Effect.map(send("GET", `/backends/gpu-9/images/one.png`, login), ({ status }) => status)
      assert.deepStrictEqual(yield* Effect.all([absent, absent]), [404, 404])
    }).pipe(Effect.scoped)
  )

  test.effect.each<readonly [backendRoutes: `/${string}` | false, own: number, usual: number]>([
    ["/gpus", 200, 404],
    [false, 404, 404]
  ])("is at a backend's own address where the host puts those: %s", ([backendRoutes, own, usual]) =>
    Effect.gen(function* () {
      const { send } = yield* openPoolHost(yield* openPool([{}]), { backendRoutes })
      const image = `gpu-0/images/${FakeComfy.outputImage.filename}`
      assert.strictEqual((yield* send("GET", `/gpus/${image}`, login)).status, own)
      assert.strictEqual((yield* send("GET", `/backends/${image}`, login)).status, usual)
    }).pipe(Effect.scoped)
  )

  test.effect("comes from another backend while one is down, when they share their files", () =>
    Effect.gen(function* () {
      const pool = yield* openPool([{}, {}], { storage: "shared", order: [gpu0, gpu1] })
      const { send } = yield* openPoolHost(pool, { storage: "shared" })
      yield* pool.reach(gpu0, down)
      const answer = yield* send("GET", `/images/${FakeComfy.outputImage.filename}`, login)
      assert.strictEqual(answer.status, 200)
      assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* answer.arrayBuffer), FakeComfy.imageBytes))
      assert.deepStrictEqual(yield* pool.failovers, [["GetImage", gpu0, gpu1, "ComfyUnreachable"]])
    }).pipe(Effect.scoped)
  )
})

layer(Platform)("A host of several ComfyUIs", (test) => {
  test.effect("shows a prompt while it runs on any of them, though its caller wants no previews", () =>
    Effect.gen(function* () {
      const host = yield* openPoolHost(yield* openPool([{}, {}]))
      for (const id of [gpu0, gpu1]) {
        const comfy = yield* host.client({ token: FakeComfy.token }, rpcOf(id))
        const promptId = yield* ComfySchema.randomPromptId
        yield* ComfySchema.outputsOf(comfy("Run", { workflow: workflow("KSampler"), promptId, previews: false }))
        const preview = yield* host.send("GET", `/previews/${promptId}`, login)
        assert.strictEqual(preview.headers["content-type"], "image/jpeg")
        assert.isTrue(Bytes.Equivalence(new Uint8Array(yield* preview.arrayBuffer), FakeComfy.previewBytes))
      }
    }).pipe(Effect.scoped)
  )

  test.effect.each(["/rpc", rpcOf(gpu0)])("carries bytes in Effect's binary format at %s", (path) =>
    Effect.gen(function* () {
      const serialization = RpcSerialization.layerSchemaBinary()
      const host = yield* openPoolHost(yield* openPool([{}]), { serialization })
      const comfy = yield* host.poolClient({ token: FakeComfy.token, serialization }, path)
      assert.isTrue(Bytes.Equivalence(yield* comfy("GetImage", FakeComfy.outputImage), FakeComfy.imageBytes))
    }).pipe(Effect.scoped)
  )
})
