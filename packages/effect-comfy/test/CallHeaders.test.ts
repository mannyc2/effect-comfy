/**
 * What a call's own headers do at a host whose client sends some on its
 * connection already, and which of a host's ComfyUIs a call then reaches.
 */
import { assert, layer } from "@effect/vitest"
import { Effect, Redacted, Stream } from "effect"
import { RpcClientError } from "effect/rpc"
import { ComfyClient, ComfyError } from "../src/index.ts"
import { PoolRouting } from "../src/pool/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode } from "./FakeComfyNode.ts"
import { bearer, openHost, openPoolHost } from "./hosts.ts"
import { openPool } from "./pools.ts"

const protocols = ["websocket", "http"] as const

layer(FakeComfyNode, { buildPerTest: true })("A call with a login of its own", (test) => {
  // An MCP server over HTTP passes its agent's `authorization` on with each call.
  test.effect.each(protocols)("goes by the login of its connection, over %s", (protocol) =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openHost({ protocol })).client()
      for (const agent of [bearer(Redacted.make("the agent's")), bearer(FakeComfy.token)]) {
        yield* comfy("GetSystemStats").pipe(ComfyClient.withHeaders(agent))
        yield* Stream.runDrain(comfy("GetImageStream", FakeComfy.outputImage).pipe(ComfyClient.withHeaders(agent)))
      }
    }).pipe(Effect.scoped)
  )

  test.effect("is let in by it over HTTP, when the connection has none", () =>
    Effect.gen(function* () {
      const comfy = yield* (yield* openHost({ protocol: "http" })).client({})
      yield* comfy("GetSystemStats").pipe(ComfyClient.withHeaders(bearer(FakeComfy.token)))
      const refused = yield* Effect.flip(comfy("GetSystemStats"))
      assert.instanceOf(refused, ComfyError.ComfyRequestError)
      assert.strictEqual(refused.status, 401)
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode, { buildPerTest: true })("A call for a named backend", (test) => {
  test.effect.each(protocols)("reaches it, whichever its client names for the others, over %s", (protocol) =>
    Effect.gen(function* () {
      const pool = yield* openPool([{ fake: { features: { name: "a" } } }, { fake: { features: { name: "b" } } }])
      const host = yield* openPoolHost(pool, { protocol })
      const comfy = yield* host.client({
        token: FakeComfy.token,
        headers: { [PoolRouting.backendHeader]: "gpu-0" }
      })
      const features = comfy("GetFeatures")
      assert.deepStrictEqual(
        [
          yield* features,
          yield* features.pipe(PoolRouting.withBackend("gpu-0")),
          yield* features.pipe(PoolRouting.withBackend("gpu-1"))
        ],
        [{ name: "a" }, { name: "a" }, { name: "b" }]
      )
    }).pipe(Effect.scoped)
  )

  test.effect.each(protocols)("does nothing at a host of a single ComfyUI, over %s", (protocol) =>
    Effect.gen(function* () {
      const host = yield* openHost({ protocol })
      const comfy = yield* host.client()
      const clear = comfy("ClearQueue")
      for (const [call, says] of [
        [PoolRouting.withBackend(clear, "gpu-2"), 'Unknown ComfyUI backend "gpu-2": this host serves a single ComfyUI'],
        [PoolRouting.withTags(clear, ["a100"]), 'No ComfyUI backend has the tags "a100": this host serves a single']
      ] as const) {
        const refused = yield* Effect.flip(call)
        assert.instanceOf(refused, ComfyError.ComfyRequestError)
        assert.strictEqual(refused.status, 404)
        assert.include(refused.message, says)
      }
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/queue"), [])
      yield* PoolRouting.withTags(clear, [])
      assert.lengthOf(yield* (yield* FakeComfy.Fake).posted("/queue"), 1)
    }).pipe(Effect.scoped)
  )
})

layer(FakeComfyNode, { buildPerTest: true })("A question about a host's backends", (test) => {
  test.effect.each(protocols)("fails at a host of a single ComfyUI, saying so, over %s", (protocol) =>
    Effect.gen(function* () {
      const control = yield* (yield* openHost({ protocol })).control()
      for (const failed of [
        yield* Effect.flip(control("ListBackends")),
        yield* Effect.flip(Stream.runDrain(control("WatchBackends")))
      ]) {
        assert.instanceOf(failed, RpcClientError.RpcClientError)
        assert.include(failed.message, "it serves a single ComfyUI")
      }
    }).pipe(Effect.scoped)
  )
})
