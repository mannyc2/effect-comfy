import { assert, describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, Option, Redacted } from "effect"
import { comfyEndpoint, hostEndpoint, hostToken } from "../src/internal/config.ts"

const provider = (config: Record<string, string>) => ConfigProvider.fromUnknown(config)

describe("config", () => {
  it.effect("falls back to the local ComfyUI only when COMFYUI_URL is unset", () =>
    Effect.gen(function* () {
      const unset = yield* comfyEndpoint.parse(provider({}))
      assert.strictEqual(unset.baseUrl.href, "http://127.0.0.1:8188/")
      const noHost = yield* hostEndpoint.parse(provider({}))
      assert.isTrue(Option.isNone(noHost.host))
      assert.isTrue(Option.isNone(noHost.token))

      const set = yield* comfyEndpoint.parse(provider({ COMFYUI_URL: "http://gpu.lan:8188" }))
      assert.strictEqual(set.baseUrl.href, "http://gpu.lan:8188/")

      // A typo must not quietly send work to the default server instead.
      for (const typo of ["gpu.lan:8188", "not a url"]) {
        const error = yield* Effect.flip(comfyEndpoint.parse(provider({ COMFYUI_URL: typo })))
        assert.include(error.message, "COMFYUI_URL")
      }
    })
  )

  it.effect("takes the host as the WebSocket URL serve prints", () =>
    Effect.gen(function* () {
      const { host } = yield* hostEndpoint.parse(provider({ COMFY_HOST_URL: "wss://gpu.lan/rpc" }))
      assert.deepStrictEqual(
        Option.map(host, (url) => url.href),
        Option.some("wss://gpu.lan/rpc")
      )
      for (const typo of ["not a url", "gpu.lan:8189/rpc", "http://gpu.lan:8189/rpc"]) {
        const error = yield* Effect.flip(hostEndpoint.parse(provider({ COMFY_HOST_URL: typo })))
        assert.include(error.message, "COMFY_HOST_URL")
      }
    })
  )

  it.effect("reads an empty COMFY_HOST_TOKEN as unset, and refuses outer whitespace or ASCII control characters", () =>
    Effect.gen(function* () {
      assert.isTrue(Option.isNone(yield* hostToken.parse(provider({ COMFY_HOST_TOKEN: "" }))))
      const token = yield* hostToken.parse(provider({ COMFY_HOST_TOKEN: "s3cret" }))
      assert.deepStrictEqual(
        Option.map(token, (redacted) => Redacted.value(redacted)),
        Option.some("s3cret")
      )
      for (const bad of [
        "s3cret ",
        " s3cret",
        "s3cret\n",
        "   ",
        "s3c\nret",
        "s3c\rret",
        "s3c\tret",
        "s3c\0ret",
        "s3c\x7fret"
      ]) {
        const error = yield* Effect.flip(hostToken.parse(provider({ COMFY_HOST_TOKEN: bad })))
        assert.include(error.message, "COMFY_HOST_TOKEN")
        assert.notInclude(error.message, "s3c")
      }
    })
  )
})
