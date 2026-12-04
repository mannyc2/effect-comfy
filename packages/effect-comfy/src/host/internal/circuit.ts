/**
 * Domain-aware `effect/persistence/CircuitBreaker` integration for
 * `ComfyBackends` and `MultiHost`.
 *
 * - Keys each backend's circuit as `comfy-backend:<id>` (or
 *   `comfy-backend:<id>@<epoch>` after `resetCircuit`).
 * - Classifies only transient infrastructure failures (`ComfyUnreachable`,
 *   transient 408/429/5xx `ErrorStatus`, defects) as circuit failures;
 *   user/workflow errors (`PromptValidationError`, `RunFailed`,
 *   `RunInterrupted`, `PromptNotFound`, `InvalidAnswer`, non-transient 4xx)
 *   are `Ignored` so caller mistakes or malformed saved workflows never trip a
 *   healthy GPU's circuit.
 * - Guards streaming RPCs (`Run`, `RunTemplate`, `WatchPrompt`) by pulling
 *   their initial handshake chunk inside `breaker.execute` on a forked child
 *   scope that closes immediately on error/empty or when the stream ends — so
 *   `CircuitOpen` fails fast before touching ComfyUI, `HalfOpen` probes close
 *   immediately on `Queued`, and `Prompts.CallerGone` is preserved.
 */
import {
  type Array,
  Cause,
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
import { ComfyRequestError } from "../../ComfyError.ts"
import * as ComfyHttp from "../../internal/http.ts"
import { NoAvailableBackend, NoBackendReason } from "../HostError.ts"
import { BackendId } from "../HostSchema.ts"

const CIRCUIT_PREFIX = "comfy-backend:"

const decodeBackendId = Schema.decodeUnknownOption(BackendId)
const isComfyRequestError = Schema.is(ComfyRequestError)

/** Runtime type guard for `CircuitBreaker.CircuitBreakerError`. */
export const isCircuitBreakerError = Schema.is(CircuitBreaker.CircuitBreakerError)

/**
 * Default backoff schedule for reopened backend circuits: capped exponential
 * backoff from 5 seconds up to 60 seconds, jittered.
 */
export const defaultOpenDuration: Schedule.Schedule<Duration.Duration> = Schedule.min([
  Schedule.exponential("5 seconds"),
  Schedule.spaced("60 seconds")
]).pipe(Schedule.jittered)

/**
 * Options for `ComfyBackends.layerCircuitBreaker`.
 */
export interface CircuitBreakerOptions {
  /** Policy deciding when a closed circuit opens. Default: `CircuitBreaker.consecutive(3)`. */
  readonly tripPolicy?: CircuitBreaker.TripPolicy | undefined
  /**
   * How long an opened circuit stays open before admitting a `HalfOpen` probe.
   * Default: capped jittered exponential backoff (`5s` up to `60s`).
   */
  readonly openDuration?: Duration.Input | Schedule.Schedule<unknown, number> | undefined
  /** Idle TTL for entries in the default in-memory `CircuitBreakerStore`. */
  readonly idleTimeToLive?: Duration.Input | undefined
}

/** Stable `CircuitBreaker` key for a backend at reset `epoch` (default `0`). */
export const circuitKey = (id: BackendId, epoch = 0): string =>
  epoch === 0 ? `${CIRCUIT_PREFIX}${id}` : `${CIRCUIT_PREFIX}${id}@${epoch}`

/** Extracts `{ id, epoch }` from a `circuitKey` string, if it matches. */
export const backendIdAndEpochFromCircuitKey = (
  key: string
): Option.Option<{ readonly id: BackendId; readonly epoch: number }> => {
  if (!String.startsWith(CIRCUIT_PREFIX)(key)) {
    return Option.none()
  }
  const rest = String.slice(CIRCUIT_PREFIX.length)(key)
  const at = String.indexOf("@")(rest)
  if (Option.isNone(at)) {
    return Option.map(decodeBackendId(rest), (id) => ({ id, epoch: 0 }))
  }
  const idPart = String.slice(0, at.value)(rest)
  const epochPart = String.slice(at.value + 1)(rest)
  if (!/^\d+$/.test(epochPart)) {
    return Option.none()
  }
  const epoch = globalThis.Number.parseInt(epochPart, 10)
  return globalThis.Number.isSafeInteger(epoch)
    ? Option.map(decodeBackendId(idPart), (id) => ({ id, epoch }))
    : Option.none()
}

/** Extracts the `BackendId` from a `circuitKey` string (ignoring any `@epoch` suffix). */
export const backendIdFromCircuitKey = (key: string): Option.Option<BackendId> =>
  Option.map(backendIdAndEpochFromCircuitKey(key), (parsed) => parsed.id)

/** Classifies a typed error value for ComfyUI backend circuits. */
export const classifyBackendError = (error: unknown): CircuitBreaker.Outcome =>
  isComfyRequestError(error) && ComfyHttp.isTransient(error) ? CircuitBreaker.failure() : CircuitBreaker.ignored

/**
 * Domain-aware exit classifier for ComfyUI backend calls.
 *
 * Transient infrastructure failures trip the circuit; caller / workflow errors
 * and interruptions are ignored so user mistakes never trip a healthy GPU.
 */
export const classifyBackendExit: CircuitBreaker.Classifier<unknown, unknown> = (exit) => {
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
  if (Option.isNone(failure)) {
    return CircuitBreaker.ignored
  }
  return classifyBackendError(failure.value)
}

/** True when `error` is a `CircuitOpen` or `CircuitHalfOpen` rejection. */
export const isCircuitRejection = (error: unknown): error is CircuitBreaker.CircuitBreakerError =>
  isCircuitBreakerError(error) && !Predicate.isTagged(error.reason, "CircuitBreakerStoreError")

/** Translates a `CircuitBreakerError` into a wire-safe `NoAvailableBackend`. */
export const circuitErrorToNoAvailableBackend = (error: CircuitBreaker.CircuitBreakerError): NoAvailableBackend => {
  if (Predicate.isTagged(error.reason, "CircuitOpen")) {
    const retryAfterMs = Math.max(0, Math.ceil(Duration.toMillis(error.reason.retryAfter)))
    return new NoAvailableBackend({
      reason: NoBackendReason.cases.AllUnhealthy.make({}),
      retryAfterMs
    })
  }
  return new NoAvailableBackend({
    reason: NoBackendReason.cases.AllUnhealthy.make({})
  })
}

/**
 * Provides a `CircuitBreaker` configured with ComfyUI-friendly defaults
 * (`consecutive(3)` + capped jittered exponential backoff). Uses an outer
 * `CircuitBreakerStore` from context if provided (e.g. Redis), or an in-memory
 * store otherwise.
 */
export const layerCircuitBreaker = (options?: CircuitBreakerOptions): Layer.Layer<CircuitBreaker.CircuitBreaker> =>
  Layer.unwrap(
    Effect.map(Effect.serviceOption(CircuitBreaker.CircuitBreakerStore), (existingStore) => {
      const base = CircuitBreaker.layer({
        tripPolicy: options?.tripPolicy ?? CircuitBreaker.consecutive(3),
        openDuration: options?.openDuration ?? defaultOpenDuration
      })
      return Option.isSome(existingStore)
        ? base.pipe(Layer.provide(Layer.succeed(CircuitBreaker.CircuitBreakerStore, existingStore.value)))
        : base.pipe(Layer.provide(CircuitBreaker.layerStoreMemory({ idleTimeToLive: options?.idleTimeToLive })))
    })
  )

/** Runs an `Effect` through `breaker` (when present) using `classifyBackendExit`. */
export const executeWithCircuit = <A, E, R>(
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  key: string,
  effect: Effect.Effect<A, E, R>,
  options?: { readonly onRejection?: "fail" | "allow" | undefined }
): Effect.Effect<A, E | CircuitBreaker.CircuitBreakerError, R> =>
  Option.match(breaker, {
    onNone: () => effect,
    onSome: (service) =>
      service.execute(effect, {
        key,
        classify: (exit, ctx) => classifyBackendExit(exit, ctx),
        onRejection: options?.onRejection
      })
  })

/**
 * Tagged failure envelope keeping domain errors `E` disjoint from
 * `CircuitBreakerError` inside `ExecutionPlan`.
 */
export type CircuitStepFailure<E> =
  | { readonly kind: "Domain"; readonly error: E }
  | { readonly kind: "Circuit"; readonly error: CircuitBreaker.CircuitBreakerError }

const domainStepFailure = <E>(error: E): CircuitStepFailure<E> => ({ kind: "Domain", error })
const circuitStepFailure = <E>(error: CircuitBreaker.CircuitBreakerError): CircuitStepFailure<E> => ({
  kind: "Circuit",
  error
})

/** Maps a `CircuitStepFailure<E>` back to `E | NoAvailableBackend`. */
export const unwrapCircuitFailure = <E>(failure: CircuitStepFailure<E>): E | NoAvailableBackend =>
  failure.kind === "Circuit" ? circuitErrorToNoAvailableBackend(failure.error) : failure.error

const classifyStepExit = <A, E>(exit: Exit.Exit<A, CircuitStepFailure<E>>): CircuitBreaker.Outcome => {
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
  if (Option.isNone(failure)) {
    return CircuitBreaker.ignored
  }
  return failure.value.kind === "Domain" ? classifyBackendError(failure.value.error) : CircuitBreaker.ignored
}

/**
 * Runs an `Effect` through `breaker` (when present), classifying the real
 * domain error `E` while returning a disjoint `CircuitStepFailure<E>` envelope
 * for `ExecutionPlan` failover.
 */
export const executeWithCircuitStep = <A, E, R>(
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  key: string,
  effect: Effect.Effect<A, E, R>,
  options?: { readonly onRejection?: "fail" | "allow" | undefined }
): Effect.Effect<A, CircuitStepFailure<E>, R> => {
  const wrapped = Effect.mapError(effect, (error) => domainStepFailure(error))
  return Option.match(breaker, {
    onNone: () => wrapped,
    onSome: (service) =>
      service
        .execute(wrapped, {
          key,
          classify: (exit) => classifyStepExit(exit),
          onRejection: options?.onRejection
        })
        .pipe(Effect.catchTag("CircuitBreakerError", (error) => Effect.fail(circuitStepFailure<E>(error))))
  })
}

/**
 * Guards a streaming backend call with `breaker` (when present) using the real
 * domain error `E` for classification, returning a disjoint
 * `CircuitStepFailure<E>` envelope for `Stream.withExecutionPlan` failover.
 *
 * Forks a child scope for the inner stream so failed/empty attempts close
 * immediately without leaking onto the caller's outer scope.
 */
export const guardStreamOpenStep = <A, E, R>(
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  key: string,
  stream: Stream.Stream<A, E, R>,
  options?: { readonly onRejection?: "fail" | "allow" | undefined }
): Stream.Stream<A, CircuitStepFailure<E>, R> =>
  Option.match(breaker, {
    onNone: () => Stream.mapError(stream, (error) => domainStepFailure(error)),
    onSome: (service) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const scope = yield* Effect.scope
          type Opened = Option.Option<{
            readonly chunk: Array.NonEmptyReadonlyArray<A>
            readonly pull: Pull.Pull<Array.NonEmptyReadonlyArray<A>, E>
            readonly innerScope: Scope.Closeable
          }>
          const openStep: Effect.Effect<Opened, CircuitStepFailure<E>, R> = Effect.gen(function* () {
            const innerScope = yield* Scope.fork(scope)
            const opened = yield* Effect.gen(function* () {
              const pull = yield* Scope.provide(Stream.toPull(stream), innerScope)
              return yield* Pull.matchEffect(pull, {
                onSuccess: (chunk) => Effect.succeedSome({ chunk, pull, innerScope }),
                onDone: () => Effect.succeedNone,
                onFailure: (cause) => Effect.failCause(cause)
              })
            }).pipe(
              Effect.mapError((error) => domainStepFailure(error)),
              Effect.onError(() => Scope.close(innerScope, Exit.void))
            )
            if (Option.isNone(opened)) {
              yield* Scope.close(innerScope, Exit.void)
            }
            return opened
          })

          const opened = yield* service
            .execute(openStep, {
              key,
              classify: (exit) => classifyStepExit(exit),
              onRejection: options?.onRejection
            })
            .pipe(Effect.catchTag("CircuitBreakerError", (error) => Effect.fail(circuitStepFailure<E>(error))))

          if (Option.isNone(opened)) {
            return Stream.empty
          }
          const { chunk, innerScope, pull } = opened.value
          return Stream.concat(
            Stream.fromArray(chunk),
            Stream.fromPull(Effect.succeed(pull)).pipe(Stream.mapError((error) => domainStepFailure(error)))
          ).pipe(Stream.ensuring(Scope.close(innerScope, Exit.void)))
        })
      )
  })

/**
 * Runs an `Effect` through `breaker` (when present) while keeping `E` disjoint
 * from `CircuitBreakerError`, mapping any circuit rejection cleanly into
 * `NoAvailableBackend`.
 */
export const executeWithCircuitMapped = <A, E, R>(
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  key: string,
  effect: Effect.Effect<A, E, R>,
  options?: { readonly onRejection?: "fail" | "allow" | undefined }
): Effect.Effect<A, E | NoAvailableBackend, R> =>
  executeWithCircuitStep(breaker, key, effect, options).pipe(
    Effect.mapError((failure) => unwrapCircuitFailure(failure))
  )

/**
 * Same as `guardStreamOpenStep`, mapping circuit rejections cleanly into
 * `NoAvailableBackend` while preserving `E`.
 */
export const guardStreamOpenMapped = <A, E, R>(
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  key: string,
  stream: Stream.Stream<A, E, R>,
  options?: { readonly onRejection?: "fail" | "allow" | undefined }
): Stream.Stream<A, E | NoAvailableBackend, R> =>
  guardStreamOpenStep(breaker, key, stream, options).pipe(Stream.mapError((failure) => unwrapCircuitFailure(failure)))
