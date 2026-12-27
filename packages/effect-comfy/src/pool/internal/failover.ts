/**
 * Safe failover across ranked ComfyUI backends.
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
import { Array, Effect, Match, Option, Predicate, Schema, Stream } from "effect"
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
import { isCircuitBreakerError, isCircuitRejection, openStream, withoutCircuitError } from "./circuit.ts"
import type { Scatter } from "./scatter.ts"

const isComfyRequestError = Schema.is(ComfyRequestError)
const isPromptValidationError = Schema.is(PromptValidationError)
const isTemplateInvalid = Schema.is(Template.TemplateInvalid)
const isConversionFailed = Schema.is(EditorWorkflow.ConversionFailed)
const isUploadNotCopied = Schema.is(UploadNotCopied)
const isAssetsDisabled = Schema.is(AssetsDisabled)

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
  if (isUploadNotCopied(error)) {
    return `UploadNotCopied(${error.step})`
  }
  if (isAssetsDisabled(error)) {
    return `AssetsDisabled(${error.feature})`
  }
  return Option.getOrElse(
    Array.findFirst(["NoAvailableBackend", "UnknownBackend", "AssetBlobNotFound"], (tag) =>
      Predicate.isTagged(error, tag)
    ),
    () => "Unknown"
  )
}

/** A call to try on each of `candidates` in turn. */
interface Failover<Attempt> {
  /** The call, as `PoolHooks.onFailover` names it. */
  readonly call: Pick<FailoverEvent, "procedure" | "promptId">
  /** Whether the caller named the backend; not, when left out. */
  readonly pinned?: boolean | undefined
  readonly candidates: Array.NonEmptyReadonlyArray<BackendId>
  /** Which errors hand the call to the next candidate. */
  readonly shouldFailover: (error: unknown) => boolean
  /** Tries the call on `id`, whose circuit had `key` before. */
  readonly run: (id: BackendId, key: string) => Attempt
  /** Runs after each attempt that failed, also one that the circuit refused, before the next is made. */
  readonly onAttemptFailure?: (id: BackendId, error: unknown) => Effect.Effect<void>
}

/** Makes the two ways to try a call on several backends, which report it to `hooks`. */
export const makeFailover = ({ throughCircuit }: Scatter, hooks: Option.Option<PoolHooks["Service"]>) => {
  /**
   * Tries the call on the first of `candidates`, each through its circuit, and
   * on the next one only when `shouldFailover` says so of the error. Fires
   * `PoolHooks.onRouteDecision` first, `onFailover` on each move and
   * `onRouteSettled` last.
   */
  const failover = <A, E>({
    call,
    candidates,
    onAttemptFailure = () => Effect.void,
    pinned = false,
    run,
    shouldFailover
  }: Failover<Effect.Effect<A, E>>): Effect.Effect<A, E | NoAvailableBackend> =>
    Effect.gen(function* () {
      const { procedure } = call
      const route = yield* startRoute(hooks, { procedure, backendId: candidates[0], candidates, pinned })
      const tryFrom = ([id, ...later]: Array.NonEmptyReadonlyArray<BackendId>): Effect.Effect<
        A,
        E | CircuitBreaker.CircuitBreakerError
      > => {
        const attempt = Effect.andThen(
          route.trying(id),
          throughCircuit(id, (key) => run(id, key))
        ).pipe(Effect.tapError((error) => onAttemptFailure(id, error)))
        return Array.isReadonlyArrayNonEmpty(later)
          ? Effect.catchIf(
              attempt,
              (error) => shouldFailover(error),
              (error) =>
                Effect.andThen(
                  runHook(hooks, (service) =>
                    service.onFailover?.({ ...call, from: id, to: later[0], reason: failoverReasonLabel(error) })
                  ).pipe(Effect.ignoreCause, Effect.uninterruptible),
                  tryFrom(later)
                )
            )
          : attempt
      }
      return yield* tryFrom(candidates).pipe(Effect.ensuring(route.settled))
    }).pipe(Effect.mapError((error) => withoutCircuitError(error)))

  /**
   * `failover` for a stream. An attempt lasts until the stream's first element,
   * so one that breaks off later never starts anew on another backend.
   */
  const failoverStream = <A, E>(config: Failover<Stream.Stream<A, E>>): Stream.Stream<A, E | NoAvailableBackend> =>
    Stream.unwrap(
      Effect.gen(function* () {
        const scope = yield* Effect.scope
        return yield* failover({
          ...config,
          run: (id, key) =>
            Effect.map(openStream(scope, config.run(id, key)), ({ stream }) =>
              Stream.tapError(stream, (error) => config.onAttemptFailure?.(id, error) ?? Effect.void)
            )
        })
      })
    )

  return { failover, failoverStream }
}
