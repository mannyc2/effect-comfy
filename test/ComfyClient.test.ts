import { assert, layer } from "@effect/vitest"
import { Effect } from "effect"
import { ComfyClient } from "../src/index.ts"

const TestLayer = ComfyClient.layer({ baseUrl: new URL("http://127.0.0.1:8188") })

layer(TestLayer)("ComfyClient", (it) => {
  it.effect("resolves endpoints against the base URL", () =>
    Effect.gen(function* () {
      const client = yield* ComfyClient.ComfyClient
      assert.strictEqual(client.endpoint("/prompt").href, "http://127.0.0.1:8188/prompt")
    })
  )
})
