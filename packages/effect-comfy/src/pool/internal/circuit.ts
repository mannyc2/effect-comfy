/**
 * Domain-aware `effect/persistence/CircuitBreaker` integration for
 * `ComfyBackends` and `MultiHost`.
 *
 * - Keys each backend's circuit as `comfy-backend:<id>` (or
 *   `comfy-backend:<id>@<epoch>` after `resetCircuit`).
 * - Classifies only transient infrastructure failures (`ComfyUnreachable`,
 *   408, 429 and 5xx answers other than 500, defects, and an `UploadNotCopied`
 *   whose write to the backend failed so) as circuit failures;
 *   user/workflow errors (`PromptValidationError`, `RunFailed`,
 *   `RunInterrupted`, `PromptNotFound`, `InvalidAnswer`, non-transient 4xx)
 *   are `Ignored` so caller mistakes or malformed saved workflows never trip a
 *   healthy GPU's circuit.
 * - Guards streaming RPCs (`Run`, `RunTemplate`, `WatchPrompt`, `GetImageStream`,
 *   `GetAssetContentStream`) by pulling their initial handshake chunk inside
 *   `breaker.execute` on a forked child scope that closes immediately on
 *   error/empty or when the stream ends — so `CircuitOpen` fails fast before
 *   touching ComfyUI, `HalfOpen` probes close immediately on `Queued`, and
 *   `Prompts.CallerGone` is preserved.
 */
import {
  Cause,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Predicate,
  Pull,
  Schedule,
  Schema,
  Scope,
  Stream,
  String
} from "effect"
import { CircuitBreaker } from "effect/persistence"
import { ComfyRequestError, isTransient } from "../../ComfyError.ts"
import { NoAvailableBackend, NoBackendReason, UploadNotCopied } from "../PoolError.ts"
import { BackendId } from "../PoolSchema.ts"

const CIRCUIT_PREFIX = "comfy-backend:"

const decodeBackendId = Schema.decodeUnknownOption(BackendId)
const isComfyRequestError = Schema.is(ComfyRequestError)
const isUploadNotCopied = Schema.is(UploadNotCopied)

/** Runtime type guard for `CircuitBreaker.CircuitBreakerError`. */
export const isCircuitBreakerError = Schema.is(CircuitBreaker.CircuitBreakerError)

/**
 * Default backoff schedule for reopened backend circuits: capped exponential
 * backoff from 5 seconds up to 60 seconds, jittered.
 */
const defaultOpenDuration: Schedule.Schedule<Duration.Duration> = Schedule.min([
  Schedule.exponential("5 seconds"),
  Schedule.spaced("60 seconds")
]).pipe(Schedule.jittered)

/**
 * How a pool's circuit breaker opens a backend's circuit, and for how long.
 */
export interface CircuitBreakerOptions {
  /** Policy deciding when a closed circuit opens. Default: `CircuitBreaker.consecutive(3)`. */
  readonly tripPolicy?: CircuitBreaker.TripPolicy | undefined
  /**
   * How long an opened circuit stays open before admitting a `HalfOpen` probe.
   * Default: capped jittered exponential backoff (`5s` up to `60s`).
   */
  readonly openDuration?: Duration.Input | Schedule.Schedule<unknown, number> | undefined
  /**
   * What a call does while the `CircuitBreakerStore` fails: runs without being
   * counted (`"allow"`, default), or fails with `NoAvailableBackend` (`"fail"`).
   *
   * @since 0.0.13
   */
  readonly onStoreError?: "allow" | "fail" | undefined
  /** Idle TTL for entries in the default in-memory `CircuitBreakerStore`. */
  readonly idleTimeToLive?: Duration.Input | undefined
}

/**
 * Stable `CircuitBreaker` key for a backend at reset `epoch` (default `0`). A
 * breaker of your own, over the `CircuitBreakerStore` that is around the pool
 * too, runs a call through the backend's circuit with it.
 */
export const circuitKey = (id: BackendId, epoch = 0): string =>
  epoch === 0 ? `${CIRCUIT_PREFIX}${id}` : `${CIRCUIT_PREFIX}${id}@${epoch}`

/** Extracts `{ id, epoch }` from a `circuitKey` string, if it matches. */
export const backendIdAndEpochFromCircuitKey = (
  key: string
): Option.Option<{ readonly id: BackendId; readonly epoch: number }> => {
  if (!String.startsWith(key, CIRCUIT_PREFIX)) {
    return Option.none()
  }
  const rest = String.slice(key, CIRCUIT_PREFIX.length)
  const at = String.indexOf(rest, "@")
  if (Option.isNone(at)) {
    return Option.map(decodeBackendId(rest), (id) => ({ id, epoch: 0 }))
  }
  const idPart = String.slice(rest, 0, at.value)
  const epochPart = String.slice(rest, at.value + 1)
  if (!/^\d+$/.test(epochPart)) {
    return Option.none()
  }
  const epoch = globalThis.Number.parseInt(epochPart, 10)
  return globalThis.Number.isSafeInteger(epoch)
    ? Option.map(decodeBackendId(idPart), (id) => ({ id, epoch }))
    : Option.none()
}

// A copy that failed writing to the backend counts against it; one that
// failed reading the file counted against the backend it read from. A 500 says
// that one of ComfyUI's handlers raised, as for a video read as an image or a
// model folder whose drive is gone, rather than that ComfyUI is down: one that
// is fails its health probes too.
const classifyBackendError = (error: unknown): CircuitBreaker.Outcome => {
  const cause = isUploadNotCopied(error) && error.step === "upload" ? error.cause : error
  return isComfyRequestError(cause) && isTransient(cause) && cause.status !== 500
    ? CircuitBreaker.failure()
    : CircuitBreaker.ignored
}

// Domain-aware exit classifier for ComfyUI backend calls: transient
// infrastructure failures trip the circuit; caller / workflow errors and
// interruptions are ignored so user mistakes never trip a healthy GPU.
const classifyExit = <A, E>(exit: Exit.Exit<A, E>): CircuitBreaker.Outcome => {
  if (Exit.isSuccess(exit)) {
    return CircuitBreaker.success
  }
  if (Cause.hasInterruptsOnly(exit.cause)) {
    return CircuitBreaker.ignored
  }
  if (Cause.hasDies(exit.cause)) {
    return CircuitBreaker.failure()
  }
  const failure = Cause.findErrorOption(exit.cause)
  return Option.isNone(failure) ? CircuitBreaker.ignored : classifyBackendError(failure.value)
}

/** True when `error` is a `CircuitOpen` or `CircuitHalfOpen` rejection. */
export const isCircuitRejection = (error: unknown): error is CircuitBreaker.CircuitBreakerError =>
  isCircuitBreakerError(error) && !Predicate.isTagged(error.reason, "CircuitBreakerStoreError")

/** Translates a `CircuitBreakerError` into a wire-safe `NoAvailableBackend` that names the backend. */
const circuitErrorToNoAvailableBackend = ({ reason }: CircuitBreaker.CircuitBreakerError): NoAvailableBackend =>
  new NoAvailableBackend({
    reason: NoBackendReason.cases.AllUnhealthy.make({}),
    ...(Predicate.isTagged(reason, "CircuitOpen")
      ? { retryAfterMs: Math.max(0, Math.ceil(Duration.toMillis(reason.retryAfter))) }
      : {}),
    ...(Predicate.isTagged(reason, "CircuitBreakerStoreError")
      ? {}
      : Option.match(backendIdAndEpochFromCircuitKey(reason.key), {
          onNone: () => ({}),
          onSome: ({ id }) => ({ backendIds: [id] })
        }))
  })

/** An error of a guarded call as its caller gets it: a circuit that refuses the call is a `NoAvailableBackend`. */
export const withoutCircuitError = <E>(error: E | CircuitBreaker.CircuitBreakerError): E | NoAvailableBackend =>
  isCircuitBreakerError(error) ? circuitErrorToNoAvailableBackend(error) : error

/**
 * A `CircuitBreaker` configured with ComfyUI-friendly defaults
 * (`consecutive(3)` + capped jittered exponential backoff). Uses an outer
 * `CircuitBreakerStore` from context if provided (e.g. Redis), or an in-memory
 * store otherwise.
 */
export const makeCircuitBreaker = Effect.fnUntraced(function* (options: CircuitBreakerOptions) {
  const around = yield* Effect.serviceOption(CircuitBreaker.CircuitBreakerStore)
  const store = Option.isSome(around)
    ? around.value
    : Context.get(
        yield* Layer.build(CircuitBreaker.layerStoreMemory({ idleTimeToLive: options.idleTimeToLive })),
        CircuitBreaker.CircuitBreakerStore
      )
  return yield* Effect.provideService(
    CircuitBreaker.make({
      tripPolicy: options.tripPolicy ?? CircuitBreaker.consecutive(3),
      openDuration: options.openDuration ?? defaultOpenDuration,
      onStoreError: options.onStoreError
    }),
    CircuitBreaker.CircuitBreakerStore,
    store
  )
})

/** Runs an `Effect` through `breaker` (when present) using the backend exit classifier. */
export const executeWithCircuit = <A, E, R>(
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  key: string,
  effect: Effect.Effect<A, E, R>
): Effect.Effect<A, E | CircuitBreaker.CircuitBreakerError, R> =>
  Option.match(breaker, {
    onNone: () => effect,
    onSome: (service) =>
      service.execute(effect, {
        key,
        classify: (exit) => classifyExit(exit)
      })
  })

/** A stream pulled up to its first chunk, and how to let it go unread. */
export interface OpenedStream<A, E> {
  /** The stream from its first chunk; its end closes `close`'s scope, with how it ended. */
  readonly stream: Stream.Stream<A, E>
  /** Closes the request a stream that will not be read holds open. */
  readonly close: Effect.Effect<void>
}

/**
 * Pulls `stream` up to its first chunk, in a scope forked from `scope`, so
 * whatever opened it (a request, a lease on a backend) lives as long as the
 * rest is read. A stream that fails or ends before its first chunk closes
 * that scope at once. The scope closes with how the stream ended, since a run
 * reads there whether its caller went away (`Prompts.CallerGone`).
 */
export const openStream = <A, E, R>(
  scope: Scope.Scope,
  stream: Stream.Stream<A, E, R>
): Effect.Effect<OpenedStream<A, E>, E, R> =>
  Effect.flatMap(Scope.fork(scope), (innerScope) => {
    const close = Scope.close(innerScope, Exit.void)
    return Scope.provide(Stream.toPull(stream), innerScope).pipe(
      Effect.flatMap((pull) =>
        Pull.matchEffect(pull, {
          onSuccess: (chunk) =>
            Effect.succeed({
              stream: Stream.concat(Stream.fromArray(chunk), Stream.fromPull(Effect.succeed(pull))).pipe(
                Stream.onExit((exit) => Scope.close(innerScope, exit))
              ),
              close
            }),
          onDone: () => Effect.as(close, { stream: Stream.empty, close }),
          onFailure: (cause) => Effect.failCause(cause)
        })
      ),
      Effect.onError((cause) => Scope.close(innerScope, Exit.failCause(cause)))
    )
  })
