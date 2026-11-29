/**
 * Implements `ComfyRpcs` against a ComfyUI server over its REST API.
 *
 * The layer needs `ComfyClient` (where the server is) and an `HttpClient`
 * (how to reach it). Provide it to `RpcServer` to host the operations, or to
 * `RpcTest.makeClient` to call them in-process.
 *
 * `QueuePrompt` is safe to retry. It sends a prompt id with every workflow
 * (the caller's, or a fresh UUID from `SecureRandom` when one is provided,
 * otherwise from `globalThis.crypto`). When the request fails in transit, so
 * that ComfyUI may or may not have queued it, the handler looks the id up in
 * the queue and history, and posts once more only when it is in neither.
 *
 * @since 0.0.0
 */
import { Array, Effect, type Layer, Option, Predicate, Schema } from "effect"
import { SecureRandom } from "effect/crypto"
import { HttpClient, type HttpClientError, HttpClientRequest, HttpClientResponse } from "effect/http"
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

// A queue entry or a history entry's `prompt`: [number, prompt id, ...].
const QueueItem = Schema.TupleWithRest(Schema.Tuple([Schema.Finite, Schema.String]), [Schema.Unknown])

const Queue = Schema.Struct({
  queue_running: Schema.Array(QueueItem),
  queue_pending: Schema.Array(QueueItem)
})

const History = Schema.Record(Schema.String, Schema.Struct({ prompt: QueueItem }))

const requestError = (cause: { readonly message: string }) => new ComfyRequestError({ message: cause.message })

// The request may have reached ComfyUI before the connection failed.
const isOutcomeUnknown = (error: HttpClientError.HttpClientError) => Predicate.isTagged(error.reason, "TransportError")

const defaultRandom = SecureRandom.make(SecureRandom.randomBytesUnsafe)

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
    const random = Option.getOrElse(yield* Effect.serviceOption(SecureRandom.SecureRandom), () => defaultRandom)

    const getJson = <S extends Schema.Codec<unknown, unknown>>(path: string, schema: S) =>
      http
        .get(comfy.endpoint(path))
        .pipe(
          Effect.flatMap(HttpClientResponse.filterStatusOk),
          Effect.flatMap(HttpClientResponse.schemaBodyJson(schema)),
          Effect.mapError(requestError)
        )

    const getSystemStats = getJson("/system_stats", SystemStats)

    // Where a prompt id is queued or has run, if anywhere.
    const findPrompt = Effect.fnUntraced(function* (promptId: string) {
      const queue = yield* getJson("/queue", Queue)
      const queued = Array.findFirst([...queue.queue_running, ...queue.queue_pending], ([, id]) => id === promptId)
      if (Option.isSome(queued)) {
        return Option.some(queued.value[0])
      }
      const history = yield* getJson(`/history/${promptId}`, History)
      return Option.map(Option.fromUndefinedOr(history[promptId]), (entry) => entry.prompt[0])
    })

    const post = Effect.fnUntraced(function* (body: {
      readonly prompt: typeof Workflow.Type
      readonly front: boolean | undefined
      readonly prompt_id: string
    }): Effect.fn.Return<
      typeof QueuedPrompt.Type,
      HttpClientError.HttpClientError | ComfyRequestError | PromptValidationError
    > {
      const response = yield* HttpClientRequest.post(comfy.endpoint("/prompt")).pipe(
        HttpClientRequest.bodyJsonUnsafe(body),
        http.execute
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

    const queuePrompt = Effect.fnUntraced(function* (payload: {
      readonly workflow: typeof Workflow.Type
      readonly front?: boolean | undefined
      readonly promptId?: string | undefined
    }): Effect.fn.Return<typeof QueuedPrompt.Type, ComfyRequestError | PromptValidationError> {
      const promptId = payload.promptId ?? (yield* random.uuidV4())
      const body = { prompt: payload.workflow, front: payload.front, prompt_id: promptId }
      return yield* post(body).pipe(
        Effect.catchTag("HttpClientError", (error) =>
          isOutcomeUnknown(error)
            ? findPrompt(promptId).pipe(
                Effect.flatMap(
                  Option.match({
                    onSome: (number) => Effect.succeed({ promptId, number }),
                    onNone: () =>
                      post(body).pipe(
                        Effect.mapError((e) => (Predicate.isTagged(e, "HttpClientError") ? requestError(e) : e))
                      )
                  })
                )
              )
            : Effect.fail(requestError(error))
        )
      )
    })

    return ComfyRpcs.of({
      GetSystemStats: () => getSystemStats,
      QueuePrompt: queuePrompt
    })
  })
)
