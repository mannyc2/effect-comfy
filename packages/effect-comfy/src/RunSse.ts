/**
 * A run's progress as server-sent events, for an app server on `effect/http`
 * that starts a run for a browser and streams it back.
 *
 * `fromEvents` sends a `Run`, `RunTemplate` or `WatchPrompt` stream, one
 * event per `RunEvent`, named by its tag (`Queued`, `Started`, ...,
 * `Succeeded`); `fromStates` sends a stream of `PromptState` snapshots
 * (`PromptState.fold` of one), each an event named `state`. Each event's
 * data is the value as JSON, encoded with its schema, so `RunEvent` or
 * `PromptState` decodes it back (a preview's image is base64). A stream that
 * fails sends a last event named `error`, whose data is the error encoded
 * with `RunError`, and ends. Formatting is Effect's own `Sse.encoder`.
 *
 * The response sends a comment (`: keepalive`) every `keepAlive` while it
 * is open, so a proxy that closes a silent response (nginx after 60 seconds,
 * by default) keeps it, and `x-accel-buffering: no` asks nginx not to buffer
 * it.
 *
 * The stream runs as the server writes the response, after the handler
 * returned, in the request's fiber, with the context the handler had (its
 * services, and its span as the parent of the run's). When the client goes
 * away, the server interrupts that fiber (Node's `NodeHttpServer` does, when
 * the connection closes before the response ends), and a `Run` stream
 * stopped early takes its prompt off ComfyUI's queue or interrupts it. So a
 * browser that closes the page stops the run it started, unless the run has
 * `leaveOnStop`.
 *
 * A browser's `EventSource` opens the URL again when a response ends, which
 * for a route that starts a run starts another: close it on `Succeeded`, on
 * the last `state`, or on `error`. `EventSource` reports a connection it
 * lost as an `error` event too, without `data`, so a listener tells the two
 * apart by `data`. Reading the response with `fetch` (a `POST` with the
 * workflow in its body) has neither problem.
 *
 * As a `ComfyHost` does, the events carry no ComfyUI error body (an
 * `ErrorStatus`'s `body`) and no Python traceback (a validation report's
 * `traceback`), which can name ComfyUI's address and the server's paths.
 *
 * ```ts
 * HttpRouter.add(
 *   "POST",
 *   "/run",
 *   Effect.gen(function* () {
 *     const { workflow } = yield* HttpServerRequest.schemaBodyJson(Schema.Struct({ workflow: ApiWorkflow.ApiWorkflow }))
 *     const comfy = yield* ComfyClient.ComfyClient
 *     return yield* RunSse.fromEvents(comfy("Run", { workflow }))
 *   })
 * )
 * ```
 *
 * @since 0.0.4
 */
import { Array, Duration, Effect, Formatter, Option, Predicate, Record, Schema, Stream, Struct } from "effect"
import { Sse } from "effect/encoding"
import { HttpServerResponse } from "effect/http"
import { InvalidOption } from "./ComfyConnection.ts"
import {
  ComfyRequestError,
  ErrorStatus,
  PromptNotFound,
  PromptValidationError,
  RunFailed,
  RunInterrupted,
  WorkflowNotFound
} from "./ComfyError.ts"
import { ExtraInfo, type NodeErrors, RunEvent } from "./ComfySchema.ts"
import { withoutTracebacks } from "./internal/wire.ts"
import * as PromptState from "./PromptState.ts"
import { ConversionFailed } from "./workflow/EditorWorkflow.ts"
import { TemplateInvalid } from "./workflow/Template.ts"

/**
 * Every error a `Run`, `RunTemplate` or `WatchPrompt` stream fails with, as
 * the `error` event's data encodes it.
 *
 * @since 0.0.4
 * @category models
 */
export const RunError = Schema.Union([
  ComfyRequestError,
  PromptValidationError,
  PromptNotFound,
  RunFailed,
  RunInterrupted,
  TemplateInvalid,
  ConversionFailed,
  WorkflowNotFound
])

/**
 * @since 0.0.4
 * @category models
 */
export type RunError = typeof RunError.Type

/**
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /**
   * How often to send a comment while the response is open. Defaults to 15
   * seconds; it must be a finite duration longer than zero, or `false`,
   * which sends none.
   */
  readonly keepAlive?: Duration.Input | false | undefined
}

const defaultKeepAlive = Duration.seconds(15)

// SSE readers skip a line that starts with a colon.
const keepAliveComment = ": keepalive\n\n"

const headers = { "cache-control": "no-cache, no-transform", "x-accel-buffering": "no" }

const keepAliveOf = (options: Options | undefined): Effect.Effect<Option.Option<Duration.Duration>> => {
  const input = options?.keepAlive ?? defaultKeepAlive
  if (input === false) {
    return Effect.succeedNone
  }
  return Option.match(
    Option.filter(
      Duration.fromInput(input),
      (duration) => Duration.isFinite(duration) && Duration.isPositive(duration)
    ),
    {
      onNone: () =>
        Effect.die(
          new InvalidOption({
            option: "keepAlive",
            value: Formatter.format(input),
            expected: "a finite duration longer than zero, or false"
          })
        ),
      onSome: (duration) => Effect.succeedSome(duration)
    }
  )
}

const encodeEvent = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(RunEvent)))
const encodeState = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(PromptState.PromptState)))
const encodeError = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(RunError)))

const write = (event: string, data: string): string => Sse.encoder.write({ _tag: "Event", event, id: undefined, data })

const decodeExtraInfo = Schema.decodeUnknownOption(ExtraInfo)

// At any depth, as a host drops them: what is left is still an `ExtraInfo`.
const scrubExtraInfo = (info: ExtraInfo): ExtraInfo =>
  Option.getOrElse(decodeExtraInfo(withoutTracebacks(info)), () => ({}))

const scrubNodeErrors = (nodeErrors: NodeErrors): NodeErrors =>
  Record.map(nodeErrors, (node) => ({
    ...node,
    errors: Array.map(node.errors, (issue) => ({ ...issue, extraInfo: scrubExtraInfo(issue.extraInfo) }))
  }))

const scrubEvent = (event: RunEvent): RunEvent =>
  RunEvent.guards.Queued(event) && event.nodeErrors !== undefined
    ? { ...event, nodeErrors: scrubNodeErrors(event.nodeErrors) }
    : event

const scrubState = (state: PromptState.PromptState): PromptState.PromptState =>
  state.nodeErrors === undefined ? state : { ...state, nodeErrors: scrubNodeErrors(state.nodeErrors) }

const isRequestError = Schema.is(ComfyRequestError)
const isValidationError = Schema.is(PromptValidationError)

const scrubError = (error: RunError): RunError => {
  if (isRequestError(error) && Predicate.isTagged(error.reason, "ErrorStatus") && error.reason.body !== undefined) {
    return new ComfyRequestError({
      reason: new ErrorStatus({ status: error.reason.status, message: error.reason.message })
    })
  }
  if (isValidationError(error)) {
    // Field by field: an error's `message` is not one a spread copies.
    const { details, extraInfo } = error
    return new PromptValidationError({
      message: error.message,
      errorType: error.errorType,
      ...(details === undefined ? {} : { details }),
      ...(extraInfo === undefined ? {} : { extraInfo: scrubExtraInfo(extraInfo) }),
      nodeErrors: scrubNodeErrors(error.nodeErrors)
    })
  }
  return error
}

const respond = <A, R>(
  values: Stream.Stream<A, RunError, R>,
  frame: (value: A) => Effect.Effect<string>,
  options: Options | undefined
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  Effect.gen(function* () {
    const keepAlive = yield* keepAliveOf(options)
    const context = yield* Effect.context<R>()
    const frames = Stream.mapEffect(values, (value) => frame(value)).pipe(
      Stream.catch((error) =>
        Stream.fromEffect(Effect.map(Effect.orDie(encodeError(scrubError(error))), (data) => write("error", data)))
      )
    )
    const body = Option.match(keepAlive, {
      onNone: () => frames,
      onSome: (every) =>
        Stream.merge(
          frames,
          // `tick` emits at once, then after every interval; the first is not a pause.
          Stream.map(Stream.drop(Stream.tick(every), 1), () => keepAliveComment),
          { haltStrategy: "left" }
        )
    })
    return HttpServerResponse.stream(Stream.encodeText(Stream.provideContext(body, context)), {
      contentType: "text/event-stream",
      headers
    })
  })

/**
 * A `text/event-stream` response of a `Run`, `RunTemplate` or `WatchPrompt`
 * stream: one event per `RunEvent`, named by its tag, ending with
 * `Succeeded` or, when the stream fails, with an `error` event. The stream
 * runs once the server writes the response, with the context of the
 * effect, and the client going away interrupts it, which cancels a run
 * without `leaveOnStop`. Dies with `ComfyConnection.InvalidOption` for a
 * `keepAlive` it cannot take.
 *
 * **Example** (The events a run sends)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { HttpServerResponse } from "effect/http"
 * import { ComfySchema, RunSse } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = Stream.make(
 *   ComfySchema.RunEvent.cases.Started.make({ promptId }),
 *   ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
 * )
 *
 * const response = Effect.runSync(RunSse.fromEvents(events, { keepAlive: false }))
 * await HttpServerResponse.toWeb(response).text() // => 'event: Started\ndata: {"_tag":"Started","promptId":"p1"}\n\nevent: Succeeded\ndata: {"_tag":"Succeeded","promptId":"p1","outputs":{}}\n\n'
 * ```
 *
 * @since 0.0.4
 * @category constructors
 */
export const fromEvents = <R>(
  events: Stream.Stream<RunEvent, RunError, R>,
  options?: Options
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  respond(
    events,
    (event) =>
      Effect.map(Effect.orDie(encodeEvent(scrubEvent(event))), (data) => write(Struct.get(event, "_tag"), data)),
    options
  )

/**
 * A `text/event-stream` response of a stream of `PromptState` snapshots,
 * each an event named `state`. `PromptState.fold` folds a run's
 * `RunFailed` and `RunInterrupted` into its last snapshot, so a run ends
 * with a `state` whose `status` is `succeeded`, `failed` or `interrupted`;
 * any other failure sends an `error` event. The client going away does what
 * it does with `fromEvents`.
 *
 * **Example** (A run's snapshots, the way a page shows them)
 *
 * ```ts import.meta.vitest
 * import { Effect, Stream } from "effect"
 * import { HttpServerResponse } from "effect/http"
 * import { ComfyError, ComfySchema, PromptState, RunSse } from "effect-comfy"
 *
 * const promptId = ComfySchema.PromptId.make("p1")
 * const events = Stream.concat(
 *   Stream.make(ComfySchema.RunEvent.cases.Started.make({ promptId })),
 *   Stream.fail(new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" }))
 * )
 *
 * const response = Effect.runSync(RunSse.fromStates(PromptState.fold(events), { keepAlive: false }))
 * const text = await HttpServerResponse.toWeb(response).text()
 * text.split("\n\n").length // => 4
 * text.includes('"status":"failed"') // => true
 * ```
 *
 * @since 0.0.4
 * @category constructors
 */
export const fromStates = <R>(
  states: Stream.Stream<PromptState.PromptState, RunError, R>,
  options?: Options
): Effect.Effect<HttpServerResponse.HttpServerResponse, never, R> =>
  respond(
    states,
    (state) => Effect.map(Effect.orDie(encodeState(scrubState(state))), (data) => write("state", data)),
    options
  )
