import { assert, it } from "@effect/vitest"
import { Context, Effect, Layer, MutableRef, Stream } from "effect"
import { HttpClient } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyClient, ComfyError, ComfySchema } from "../src/index.ts"
import { Samples } from "../src/testing/index.ts"

// A client that notes each address it is about to reach, over HTTP or its WebSocket.
const clientNoting = (reached: MutableRef.MutableRef<ReadonlyArray<string>>) => {
  const note = (address: string) => MutableRef.update(reached, (all) => [...all, address])
  return ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(
    Layer.provide([
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((_, url) =>
          Effect.andThen(
            Effect.sync(() => note(url.href)),
            Effect.die("no ComfyUI here")
          )
        )
      ),
      Layer.succeed(Socket.WebSocketConstructor, (url) => {
        note(url)
        return {
          readyState: 3,
          addEventListener: () => undefined,
          removeEventListener: () => undefined,
          close: () => undefined,
          send: () => undefined
        }
      })
    ])
  )
}

it.effect("Run and QueuePrompt refuse a workflow as ComfyUI's editor saves it, before they reach ComfyUI", () =>
  Effect.gen(function* () {
    const reached = MutableRef.make<ReadonlyArray<string>>([])
    const comfy = Context.get(yield* Layer.build(clientNoting(reached)), ComfyClient.ComfyClient)
    const workflow = Samples.txt2imgEditor
    const promptId = yield* ComfySchema.randomPromptId
    const refusals = yield* Effect.all([
      Effect.flip(Stream.runDrain(comfy("Run", { workflow }))),
      Effect.flip(Stream.runDrain(comfy("Run", { workflow, promptId }))),
      Effect.flip(comfy("QueuePrompt", { workflow })),
      Effect.flip(comfy("QueuePrompt", { workflow, promptId }))
    ])
    for (const error of refusals) {
      assert.instanceOf(error, ComfyError.PromptValidationError)
      assert.strictEqual(error.errorType, "editor_format")
      assert.include(error.message, "RunTemplate")
    }
    assert.deepStrictEqual(MutableRef.get(reached), [])
  })
)
