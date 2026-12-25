/**
 * `ExecutionPlan`-based safe failover across ranked ComfyUI backends.
 *
 * - Idempotent reads fail over on `CircuitOpen`, `CircuitHalfOpen`, transient
 *   `ComfyRequestError` (`ComfyUnreachable`, 408/429/5xx), `InvalidAnswer`,
 *   missing custom nodes (`UnknownNodeClass`), or transient pool admission
 *   races (`NoAvailableBackend`, `UnknownBackend`).
 * - Prompt-owning writes fail over ONLY on definitely pre-dispatch failures
 *   (`CircuitOpen`, `CircuitHalfOpen`, admission `NoAvailableBackend` /
 *   `UnknownBackend`, an upload not copied to the candidate
 *   (`UploadNotCopied`), a ComfyUI whose Assets API is off (`AssetsDisabled`),
 *   or pre-queue `missing_node_type` / `UnknownNodeClass` validation
 *   rejections) — NEVER after an outcome-unknown `POST /api/prompt`
 *   `ComfyUnreachable` transport failure!
 */
import { Array, Cause, Context, Effect, ExecutionPlan, Match, Option, Predicate, Ref, Schema, Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import {
  AssetsDisabled,
  ComfyRequestError,
  isMissingNodeClass,
  isTransient,
  PromptValidationError
} from "../../ComfyError.ts"
import * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import * as Template from "../../workflow/Template.ts"
import { type NoAvailableBackend, UploadNotCopied } from "../PoolError.ts"
import { type Failover as FailoverEvent, type PoolHooks, runHook } from "../PoolHooks.ts"
import type { BackendId } from "../PoolSchema.ts"
import { startRoute } from "./routeReport.ts"
import {
  type CircuitStepFailure,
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
const isUploadNotCopied = Schema.is(UploadNotCopied)
const isAssetsDisabled = Schema.is(AssetsDisabled)

class SelectedBackend extends Context.Service<SelectedBackend, BackendId>()(
  "effect-comfy/pool/internal/SelectedBackend"
) {}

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
    return isTransient(error) || Predicate.isTagged(error.reason, "InvalidAnswer")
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
  if (
    Predicate.isTagged(error, "NoAvailableBackend") ||
    Predicate.isTagged(error, "UnknownBackend") ||
    Predicate.isTagged(error, "UploadNotCopied") ||
    Predicate.isTagged(error, "AssetsDisabled")
  ) {
    return true
  }
  if (isPromptValidationError(error)) {
    return isMissingNodeClass(error)
  }
  return hasUnknownNodeClass(error)
}

const failoverReasonLabel = (error: unknown): string => {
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
  if (isUploadNotCopied(error)) {
    return `UploadNotCopied(${error.step})`
  }
  if (isAssetsDisabled(error)) {
    return `AssetsDisabled(${error.feature})`
  }
  if (Predicate.isTagged(error, "AssetBlobNotFound")) {
    return "AssetBlobNotFound"
  }
  return "Unknown"
}

const makePlan = (
  candidates: Array.NonEmptyReadonlyArray<BackendId>,
  shouldFailover: (error: unknown) => boolean
): ExecutionPlan.ExecutionPlan<{
  provides: SelectedBackend
  input: CircuitStepFailure<unknown>
  error: never
  requirements: never
}> =>
  ExecutionPlan.make(
    ...Array.map(candidates, (id) => ({
      provide: Context.make(SelectedBackend, id),
      while: (failure: CircuitStepFailure<unknown>) => shouldFailover(failure.error)
    }))
  )

/** The call that is tried on each backend, as `PoolHooks.onFailover` names it. */
type FailoverCall = Pick<FailoverEvent, "procedure" | "promptId">

const makeFailoverObserver = (
  call: FailoverCall,
  candidates: Array.NonEmptyReadonlyArray<BackendId>,
  hooks: Option.Option<PoolHooks["Service"]>
) =>
  Option.isNone(hooks) || hooks.value.onFailover === undefined
    ? Effect.succeed<((event: ExecutionPlan.Event<CircuitStepFailure<unknown>>) => Effect.Effect<void>) | undefined>(
        undefined
      )
    : Effect.map(Ref.make<Option.Option<readonly [BackendId, string]>>(Option.none()), (lastFailure) => {
        const onEvent = (event: ExecutionPlan.Event<CircuitStepFailure<unknown>>): Effect.Effect<void> =>
          Match.valueTags(event, {
            AttemptFailure: ({ cause, stepIndex }) => {
              const failedId = Array.get(candidates, stepIndex)
              if (Option.isNone(failedId)) {
                return Effect.void
              }
              const err = Cause.findErrorOption(cause)
              const reason = Option.match(err, {
                onNone: () => "Failure",
                onSome: (failure) => failoverReasonLabel(failure.error)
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
                    runHook(hooks, (service) => service.onFailover?.({ ...call, from, to: nextId.value, reason }))
                })
              )
            },
            AttemptSuccess: () => Effect.void
          })
        return onEvent
      })

/** A call to try on each of `candidates` in turn, and which errors hand it to the next. */
interface Failover<Attempt> {
  readonly call: FailoverCall
  /** Whether the caller named the backend; not, when left out. */
  readonly pinned?: boolean | undefined
  readonly candidates: Array.NonEmptyReadonlyArray<BackendId>
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly circuitKeyFor: (id: BackendId) => Effect.Effect<string>
  readonly shouldFailover: (error: unknown) => boolean
  readonly hooks: Option.Option<PoolHooks["Service"]>
  readonly run: (id: BackendId, stepIndex: number) => Attempt
}

type OnAttemptFailure = (id: BackendId, stepIndex: number, error: unknown) => Effect.Effect<void>

/**
 * Runs a candidate-dependent `Effect` across `candidates` using `ExecutionPlan`
 * and optional `CircuitBreaker`, failing over only when `shouldFailover(error)`
 * is true, firing `PoolHooks.onRouteDecision` first, `onFailover` on transitions
 * and `onRouteSettled` last, and mapping any terminal `CircuitBreakerError` into
 * `NoAvailableBackend`.
 */
export const runEffectWithFailover = <A, E>({
  breaker,
  call,
  candidates,
  circuitKeyFor,
  hooks,
  onAttemptFailure,
  pinned = false,
  run,
  shouldFailover
}: Failover<Effect.Effect<A, E>> & { readonly onAttemptFailure?: OnAttemptFailure }): Effect.Effect<
  A,
  E | NoAvailableBackend
> =>
  Effect.gen(function* () {
    const route = yield* startRoute(hooks, {
      procedure: call.procedure,
      backendId: candidates[0],
      candidates,
      pinned
    })
    const plan = makePlan(candidates, shouldFailover)
    const onEvent = yield* makeFailoverObserver(call, candidates, hooks)
    const stepEffect = Effect.gen(function* () {
      const id = yield* SelectedBackend
      yield* route.trying(id)
      const meta = yield* ExecutionPlan.CurrentMetadata
      const key = yield* circuitKeyFor(id)
      const guarded = executeWithCircuitStep(breaker, key, run(id, meta.stepIndex))
      return yield* onAttemptFailure === undefined
        ? guarded
        : guarded.pipe(Effect.tapError((failure) => onAttemptFailure(id, meta.stepIndex, failure.error)))
    })
    return yield* Effect.withExecutionPlan(stepEffect, plan, onEvent === undefined ? undefined : { onEvent }).pipe(
      Effect.ensuring(route.settled)
    )
  }).pipe(Effect.mapError((failure) => unwrapCircuitFailure(failure)))

/**
 * Runs a candidate-dependent `Stream` across `candidates` using
 * `Stream.withExecutionPlan` with `preventFallbackOnPartialStream: true` and
 * optional `CircuitBreaker`, so failover never happens once any element has
 * been emitted, which is when `PoolHooks.onRouteSettled` is fired.
 */
export const runStreamWithFailover = <A, E>({
  breaker,
  call,
  candidates,
  circuitKeyFor,
  hooks,
  onAttemptFailure,
  pinned = false,
  run,
  shouldFailover
}: Failover<Stream.Stream<A, E>> & { readonly onAttemptFailure: OnAttemptFailure }): Stream.Stream<
  A,
  E | NoAvailableBackend
> =>
  Stream.unwrap(
    Effect.gen(function* () {
      const route = yield* startRoute(hooks, {
        procedure: call.procedure,
        backendId: candidates[0],
        candidates,
        pinned
      })
      const plan = makePlan(candidates, shouldFailover)
      const onEvent = yield* makeFailoverObserver(call, candidates, hooks)
      const stepStream = Stream.unwrap(
        Effect.gen(function* () {
          const id = yield* SelectedBackend
          yield* route.trying(id)
          const meta = yield* ExecutionPlan.CurrentMetadata
          const key = yield* circuitKeyFor(id)
          return guardStreamOpenStep(breaker, key, run(id, meta.stepIndex)).pipe(
            Stream.tapError((failure) => onAttemptFailure(id, meta.stepIndex, failure.error))
          )
        })
      )
      return Stream.withExecutionPlan(stepStream, plan, {
        preventFallbackOnPartialStream: true,
        ...(onEvent === undefined ? {} : { onEvent })
      }).pipe(
        Stream.onFirst(() => route.settled),
        Stream.ensuring(route.settled)
      )
    })
  ).pipe(Stream.mapError((failure) => unwrapCircuitFailure(failure)))
