import { assert, describe, it } from "@effect/vitest"
import { ConfigProvider, Effect, Option } from "effect"
import { endpoints } from "../src/internal/config.ts"

const read = (config: Record<string, string>) => endpoints.parse(ConfigProvider.fromUnknown(config))

describe("config", () => {
  it.effect("falls back to the local ComfyUI only when COMFYUI_URL is unset", () =>
    Effect.gen(function* () {
      const unset = yield* read({})
      assert.strictEqual(unset.baseUrl.href, "http://127.0.0.1:8188/")
      assert.isTrue(Option.isNone(unset.host))
      assert.isTrue(Option.isNone(unset.token))

      const set = yield* read({ COMFYUI_URL: "http://gpu.lan:8188" })
      assert.strictEqual(set.baseUrl.href, "http://gpu.lan:8188/")

      // A typo must not quietly send work to the default server instead.
      for (const typo of ["gpu.lan:8188", "not a url"]) {
        const error = yield* Effect.flip(read({ COMFYUI_URL: typo }))
        assert.include(error.message, "COMFYUI_URL")
      }
      const host = yield* Effect.flip(read({ COMFY_HOST_URL: "not a url" }))
      assert.include(host.message, "COMFY_HOST_URL")
    })
  )
})
