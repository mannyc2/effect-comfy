/**
 * `ExecutionPlan`-based safe failover across ranked ComfyUI backends.
 *
 * - Idempotent reads fail over on `CircuitOpen`, `CircuitHalfOpen`, transient
 *   `ComfyRequestError` (`ComfyUnreachable`, 408/429/5xx), `InvalidAnswer`,
 *   missing custom nodes (`UnknownNodeClass`), or transient pool admission
 *   races (`NoAvailableBackend`, `UnknownBackend`).
 * - Prompt-owning writes fail over ONLY on definitely pre-dispatch failures
 *   (`CircuitOpen`, `CircuitHalfOpen`, admission `NoAvailableBackend` /
 *   `UnknownBackend`, or pre-queue `missing_node_type` / `UnknownNodeClass`
 *   validation rejections) — NEVER after an outcome-unknown `POST /prompt`
 *   `ComfyUnreachable` transport failure!
 */
import { Array, Cause, Context, Effect, ExecutionPlan, Match, Option, Predicate, Ref, Schema, Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import { ComfyRequestError, PromptValidationError } from "../../ComfyError.ts"
import * as ComfyHttp from "../../internal/http.ts"
import * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import * as Template from "../../workflow/Template.ts"
import type { NoAvailableBackend } from "../HostError.ts"
import { type HostHooks, runHook } from "../HostObservability.ts"
import type { BackendId } from "../HostSchema.ts"
import {
  executeWithCircuitStep,
  guardStreamOpenStep,
  isCircuitBreakerError,
  isCircuitRejection,
  unwrapCircuitFailure
} from "./circuit.ts"

const isComfyRequestError = Schema.is(ComfyRequestError)
const isPromptValidationError = Schema.is(PromptValidationError)
const isTemplateInvalid = Schema.is(Template.TemplateInvalid)
const isConversionFailed = Schema.is(EditorWorkflow.ConversionFailed)

/** Internal context service carrying the candidate backend for the active `ExecutionPlan` step. */
export class SelectedBackend extends Context.Service<SelectedBackend, BackendId>()(
  "effect-comfy/host/internal/SelectedBackend"
) {}

const unwrapError = (failure: unknown): unknown => {
  if (Predicate.isObject(failure) && "kind" in failure && "error" in failure) {
    if (failure.kind === "Domain" || failure.kind === "Circuit") {
      return failure.error
    }
  }
  return failure
}

const hasUnknownNodeClass = (error: unknown): boolean => {
  if (isTemplateInvalid(error)) {
    return Array.some(error.problems, (problem) => Template.Problem.guards.UnknownNodeClass(problem))
  }
  if (isConversionFailed(error)) {
    return Array.some(error.problems, (problem) => EditorWorkflow.Problem.guards.UnknownNodeClass(problem))
  }
  return false
}

/** True when an idempotent read may safely fail over to the next candidate backend. */
export const canFailoverRead = (error: unknown): boolean => {
  if (isCircuitRejection(error)) {
    return true
  }
  if (Predicate.isTagged(error, "NoAvailableBackend") || Predicate.isTagged(error, "UnknownBackend")) {
    return true
  }
  if (isComfyRequestError(error)) {
    return ComfyHttp.isTransient(error) || Predicate.isTagged(error.reason, "InvalidAnswer")
  }
  return hasUnknownNodeClass(error)
}

/**
 * True when a prompt-owning write failed definitely BEFORE queueing on ComfyUI
 * and may safely release its reservation and fail over to the next candidate.
 *
 * Explicitly returns `false` for `ComfyRequestError` (`ComfyUnreachable`,
 * `ErrorStatus`, `InvalidAnswer`) to guarantee at-most-once prompt queueing.
 */
export const canFailoverWrite = (error: unknown): boolean => {
  if (isCircuitRejection(error)) {
    return true
  }
  if (Predicate.isTagged(error, "NoAvailableBackend") || Predicate.isTagged(error, "UnknownBackend")) {
    return true
  }
  if (isPromptValidationError(error)) {
    return error.errorType === "missing_node_type"
  }
  return hasUnknownNodeClass(error)
}

/** Wire-safe, URL-free reason tag for `HostHooks.onFailover`. */
export const failoverReasonLabel = (error: unknown): string => {
  if (isCircuitBreakerError(error)) {
    return Match.valueTags(error.reason, {
      CircuitOpen: () => "CircuitOpen",
      CircuitHalfOpen: () => "CircuitHalfOpen",
      CircuitBreakerStoreError: () => "CircuitBreakerStoreError"
    })
  }
  if (isComfyRequestError(error)) {
    return Match.valueTags(error.reason, {
      ComfyUnreachable: () => "ComfyUnreachable",
      ErrorStatus: ({ status }) => `ErrorStatus(${status})`,
      InvalidAnswer: () => "InvalidAnswer"
    })
  }
  if (isPromptValidationError(error)) {
    return `PromptValidationError(${error.errorType})`
  }
  if (hasUnknownNodeClass(error)) {
    return "UnknownNodeClass"
  }
  if (Predicate.isTagged(error, "NoAvailableBackend")) {
    return "NoAvailableBackend"
  }
  if (Predicate.isTagged(error, "UnknownBackend")) {
    return "UnknownBackend"
  }
  return "Unknown"
}

/**
 * Builds an `ExecutionPlan` with one step per candidate backend. Step `0` runs
 * unconditionally; every subsequent step `i >= 1` checks `shouldFailover`
 * against step `i - 1`'s failure before attempting `candidates[i]`.
 */
export const makePlan = (
  candidates: Array.NonEmptyReadonlyArray<BackendId>,
  shouldFailover: (error: unknown) => boolean
): ExecutionPlan.ExecutionPlan<{
  provides: SelectedBackend
  input: unknown
  error: never
  requirements: never
}> =>
  ExecutionPlan.make(
    ...Array.map(candidates, (id) => ({
      provide: Context.make(SelectedBackend, id),
      while: (error: unknown) => shouldFailover(unwrapError(error))
    }))
  )

const makeFailoverObserver = (
  candidates: Array.NonEmptyReadonlyArray<BackendId>,
  hooks: Option.Option<HostHooks["Service"]>
) =>
  Option.isNone(hooks) || hooks.value.onFailover === undefined
    ? Effect.succeed<((event: ExecutionPlan.Event<unknown>) => Effect.Effect<void>) | undefined>(undefined)
    : Effect.map(Ref.make<Option.Option<readonly [BackendId, string]>>(Option.none()), (lastFailure) => {
        const onEvent = (event: ExecutionPlan.Event<unknown>): Effect.Effect<void> =>
          Match.valueTags(event, {
            AttemptFailure: ({ cause, stepIndex }) => {
              const failedId = Array.get(candidates, stepIndex)
              if (Option.isNone(failedId)) {
                return Effect.void
              }
              const err = Cause.findErrorOption(cause)
              const reason = Option.match(err, {
                onNone: () => "Failure",
                onSome: (value) => failoverReasonLabel(unwrapError(value))
              })
              return Ref.set(lastFailure, Option.some([failedId.value, reason] as const))
            },
            AttemptStart: ({ stepIndex }) => {
              if (stepIndex === 0) {
                return Effect.void
              }
              const nextId = Array.get(candidates, stepIndex)
              if (Option.isNone(nextId)) {
                return Effect.void
              }
              return Effect.flatMap(Ref.get(lastFailure), (prev) =>
                Option.match(prev, {
                  onNone: () => Effect.void,
                  onSome: ([from, reason]) =>
                    runHook(hooks, (service) => service.onFailover?.(from, nextId.value, reason))
                })
              )
            },
            AttemptSuccess: () => Effect.void
          })
        return onEvent
      })

/**
 * Runs a candidate-dependent `Effect` across `candidates` using `ExecutionPlan`
 * and optional `CircuitBreaker`, failing over only when `shouldFailover(error)`
 * is true, firing `HostHooks.onFailover` on transitions, and mapping any
 * terminal `CircuitBreakerError` into `NoAvailableBackend`.
 */
export const runEffectWithFailover = <A, E>(
  candidates: Array.NonEmptyReadonlyArray<BackendId>,
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  circuitKeyFor: (id: BackendId) => Effect.Effect<string>,
  shouldFailover: (error: unknown) => boolean,
  hooks: Option.Option<HostHooks["Service"]>,
  run: (id: BackendId, stepIndex: number) => Effect.Effect<A, E>,
  onAttemptFailure?: (id: BackendId, stepIndex: number, error: unknown) => Effect.Effect<void>
): Effect.Effect<A, E | NoAvailableBackend> =>
  Effect.gen(function* () {
    const plan = makePlan(candidates, shouldFailover)
    const onEvent = yield* makeFailoverObserver(candidates, hooks)
    const stepEffect = Effect.gen(function* () {
      const id = yield* SelectedBackend
      const meta = yield* ExecutionPlan.CurrentMetadata
      const key = yield* circuitKeyFor(id)
      const guarded = executeWithCircuitStep(breaker, key, run(id, meta.stepIndex))
      return yield* onAttemptFailure === undefined
        ? guarded
        : guarded.pipe(Effect.tapError((failure) => onAttemptFailure(id, meta.stepIndex, unwrapError(failure))))
    })
    return yield* Effect.withExecutionPlan(stepEffect, plan, onEvent === undefined ? undefined : { onEvent })
  }).pipe(Effect.mapError((failure) => unwrapCircuitFailure(failure)))

/**
 * Runs a candidate-dependent `Stream` across `candidates` using
 * `Stream.withExecutionPlan` with `preventFallbackOnPartialStream: true` and
 * optional `CircuitBreaker`, so failover never happens once any element has
 * been emitted.
 */
export const runStreamWithFailover = <A, E>(
  candidates: Array.NonEmptyReadonlyArray<BackendId>,
  breaker: Option.Option<CircuitBreaker.CircuitBreaker>,
  circuitKeyFor: (id: BackendId) => Effect.Effect<string>,
  shouldFailover: (error: unknown) => boolean,
  hooks: Option.Option<HostHooks["Service"]>,
  run: (id: BackendId, stepIndex: number) => Stream.Stream<A, E>,
  onAttemptFailure?: (id: BackendId, stepIndex: number, error: unknown) => Effect.Effect<void>
): Stream.Stream<A, E | NoAvailableBackend> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const plan = makePlan(candidates, shouldFailover)
      const onEvent = yield* makeFailoverObserver(candidates, hooks)
      const stepStream = Stream.unwrap(
        Effect.gen(function* () {
          const id = yield* SelectedBackend
          const meta = yield* ExecutionPlan.CurrentMetadata
          const key = yield* circuitKeyFor(id)
          const guarded = guardStreamOpenStep(breaker, key, run(id, meta.stepIndex))
          return onAttemptFailure === undefined
            ? guarded
            : guarded.pipe(Stream.tapError((failure) => onAttemptFailure(id, meta.stepIndex, unwrapError(failure))))
        })
      )
      return Stream.withExecutionPlan(stepStream, plan, {
        preventFallbackOnPartialStream: true,
        ...(onEvent === undefined ? {} : { onEvent })
      })
    })
  ).pipe(Stream.mapError((failure) => unwrapCircuitFailure(failure)))
