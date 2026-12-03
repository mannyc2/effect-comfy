import { assert, describe, it } from "@effect/vitest"
import { Array, Context, Effect, Layer, MutableRef } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import * as Files from "../../src/internal/files.ts"
import * as ComfyHttp from "../../src/internal/http.ts"

const path = ComfySchema.WorkflowPath.make("old.json")

describe("Files.deleteWorkflow", () => {
  it.effect("reads the body of the answer, and tells a missing workflow apart", () =>
    Effect.gen(function* () {
      // ComfyUI answers 204, but a proxy in front of it may send a body, which
      // would hold the connection until it is read.
      const answers = MutableRef.make<ReadonlyArray<Response>>([])
      const found = MutableRef.make(true)
      const server = HttpClient.make((request) => {
        const answer = MutableRef.get(found) ? new Response("deleted") : new Response("missing", { status: 404 })
        MutableRef.update(answers, (earlier) => [...earlier, answer])
        return Effect.succeed(HttpClientResponse.fromWeb(request, answer))
      })
      const context = yield* Layer.build(
        Files.layer.pipe(
          Layer.provide(ComfyHttp.layer),
          Layer.provide(ComfyConnection.layer({ baseUrl: new URL("http://comfy.test") })),
          Layer.provide(Layer.succeed(HttpClient.HttpClient, server)),
          Layer.provide(Socket.layerWebSocketConstructorGlobal)
        )
      )
      const { deleteWorkflow } = Context.get(context, Files.Files)
      yield* deleteWorkflow(path)
      MutableRef.set(found, false)
      assert.deepStrictEqual(yield* Effect.flip(deleteWorkflow(path)), new ComfyError.WorkflowNotFound({ path }))
      assert.deepStrictEqual(
        Array.map(MutableRef.get(answers), (answer) => answer.bodyUsed),
        [true, true]
      )
    }).pipe(Effect.scoped)
  )
})
