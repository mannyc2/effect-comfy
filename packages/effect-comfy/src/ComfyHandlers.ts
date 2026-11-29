/**
 * Implements `ComfyRpcs` against a ComfyUI server over its REST API.
 *
 * The layer needs `ComfyClient` (where the server is) and an `HttpClient`
 * (how to reach it). Provide it to `RpcServer` to host the operations, or to
 * `RpcTest.makeClient` to call them in-process.
 *
 * @since 0.0.0
 */
import { Effect, type Layer, Schema } from "effect"
import { HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyClient } from "./ComfyClient.ts"
import {
  ComfyRequestError,
  ComfyRpcs,
  PromptValidationError,
  type QueuedPrompt,
  SystemStats,
  type Workflow
} from "./ComfyRpcs.ts"

const PromptAccepted = Schema.Struct({
  prompt_id: Schema.String,
  number: Schema.Finite
})

const PromptRejected = Schema.Struct({
  error: Schema.Struct({ message: Schema.String }),
  node_errors: Schema.Record(Schema.String, Schema.Unknown)
})

const requestError = (cause: { readonly message: string }) => new ComfyRequestError({ message: cause.message })

/**
 * @since 0.0.0
 * @category layers
 */
export const layer: Layer.Layer<
  Rpc.ToHandler<RpcGroup.Rpcs<typeof ComfyRpcs>>,
  never,
  ComfyClient | HttpClient.HttpClient
> = ComfyRpcs.toLayer(
  Effect.gen(function* () {
    const comfy = yield* ComfyClient
    const http = yield* HttpClient.HttpClient

    const getSystemStats = http
      .get(comfy.endpoint("/system_stats"))
      .pipe(
        Effect.flatMap(HttpClientResponse.filterStatusOk),
        Effect.flatMap(HttpClientResponse.schemaBodyJson(SystemStats)),
        Effect.mapError(requestError)
      )

    const queuePrompt = Effect.fnUntraced(function* (payload: {
      readonly workflow: typeof Workflow.Type
      readonly front?: boolean | undefined
    }): Effect.fn.Return<typeof QueuedPrompt.Type, ComfyRequestError | PromptValidationError> {
      const response = yield* HttpClientRequest.post(comfy.endpoint("/prompt")).pipe(
        HttpClientRequest.bodyJsonUnsafe({ prompt: payload.workflow, front: payload.front }),
        http.execute,
        Effect.mapError(requestError)
      )
      if (response.status === 400) {
        const rejected = yield* HttpClientResponse.schemaBodyJson(PromptRejected)(response).pipe(
          Effect.mapError(requestError)
        )
        return yield* new PromptValidationError({
          message: rejected.error.message,
          nodeErrors: rejected.node_errors
        })
      }
      const accepted = yield* HttpClientResponse.filterStatusOk(response).pipe(
        Effect.flatMap(HttpClientResponse.schemaBodyJson(PromptAccepted)),
        Effect.mapError(requestError)
      )
      return { promptId: accepted.prompt_id, number: accepted.number }
    })

    return ComfyRpcs.of({
      GetSystemStats: () => getSystemStats,
      QueuePrompt: queuePrompt
    })
  })
)
