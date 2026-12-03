import { assert, describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, Option } from "effect"
import { comfyEndpoint, hostEndpoint } from "../src/internal/config.ts"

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
      const host = yield* Effect.flip(hostEndpoint.parse(provider({ COMFY_HOST_URL: "not a url" })))
      assert.include(host.message, "COMFY_HOST_URL")
    })
  )
})
