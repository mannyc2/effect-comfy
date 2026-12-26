/** The spans of a host of several ComfyUIs: of the calls to it, and of the pictures it serves. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Option } from "effect"
import { PoolRouting } from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { bearer, openPoolHost } from "../hosts.ts"
import { down } from "../network.ts"
import { gpu0, gpu1, openPool, Platform } from "../pools.ts"
import { detailsOf, recording } from "../telemetry.ts"

layer(Platform)("A host of several ComfyUIs", (test) => {
  test.effect("names the backend that did a call, and the one that had a picture", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const pool = yield* openPool([{}, {}], { storage: "shared", order: [gpu0, gpu1] })
      const host = yield* Effect.withTracer(openPoolHost(pool, { storage: "shared" }), tracer)
      const comfy = yield* host.typedClient()
      const { filename } = yield* PoolRouting.withBackend(
        comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "a.png" }),
        gpu1
      )
      yield* pool.backends.drain(gpu0)
      const { promptId, queueNumber } = yield* comfy("QueuePrompt", { workflow: Samples.txt2img })
      assert.deepStrictEqual(detailsOf(spans, "QueuePrompt"), {
        "comfy.backend": gpu1,
        "comfy.node_count": 7,
        "comfy.prompt_id": promptId,
        "comfy.queue_number": queueNumber
      })

      yield* pool.reach(gpu0, down)
      const path = `/images/${filename}`
      assert.strictEqual((yield* host.send("GET", `${path}?type=input`, bearer(FakeComfy.token))).status, 200)
      const served = Array.findFirst(
        spans,
        ({ attributes, kind }) => kind === "server" && attributes.get("url.path") === path
      )
      assert.deepStrictEqual(
        Option.map(served, ({ attributes }) => attributes.get("comfy.backend")),
        Option.some(gpu1)
      )
    }).pipe(Effect.scoped)
  )
})
