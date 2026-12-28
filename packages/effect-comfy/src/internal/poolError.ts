/**
 * The errors that `effect-comfy/pool` exports as `PoolError`. They are here, away
 * from the pool, because `ComfyClient.layerRemote` reads them too, and a page
 * that only calls a host has no use for the rest of the pool's code.
 */
import { Array, Match, Schema, String } from "effect"
import { ComfyRequestError } from "../ComfyError.ts"
import { filePath, ImageRef } from "../ComfySchema.ts"
import { BackendId } from "./backendId.ts"
import { errorStatus } from "./http.ts"

/**
 * The caller named a backend (via `x-comfy-backend` or a pinned route) that is
 * not registered in the pool.
 *
 * @since 0.0.3
 * @category errors
 */
export class UnknownBackend extends Schema.TaggedError<UnknownBackend, { readonly brand: unique symbol }>()(
  "UnknownBackend",
  { backendId: Schema.String }
) {
  /**
   * @since 0.0.3
   */
  override get message(): string {
    return `Unknown ComfyUI backend "${this.backendId}"`
  }
}

/**
 * Structured reason why no backend in the pool could serve a pooled request.
 *
 * @since 0.0.3
 * @category models
 */
export const NoBackendReason = Schema.TaggedUnion({
  EmptyPool: {},
  AllUnhealthy: {},
  AllDraining: {},
  AllBusy: { maxQueueDepth: Schema.optional(Schema.Int) },
  NoMatchingTags: { requiredTags: Schema.Array(Schema.String) },
  NoMatchingCapabilities: { missingNodeClasses: Schema.Array(Schema.String) }
})

/**
 * @since 0.0.3
 * @category models
 */
export type NoBackendReason = typeof NoBackendReason.Type

// A call can be meant for one backend, or for those that hold a file it needs,
// while others in the pool are free.
const describeNoBackend = (reason: NoBackendReason, asked: ReadonlyArray<BackendId>): string => {
  const [only, ...others] = asked
  const who =
    only === undefined || Array.isReadonlyArrayNonEmpty(others)
      ? "Every ComfyUI backend that can take this call"
      : `The ComfyUI backend ${only}, the only one that can take this call,`
  return NoBackendReason.match(reason, {
    EmptyPool: () => "No ComfyUI backends are registered in the pool",
    AllUnhealthy: () => `${who} is currently unhealthy`,
    AllDraining: () => `${who} is currently draining`,
    AllBusy: ({ maxQueueDepth }) =>
      maxQueueDepth === undefined ? `${who} is at capacity` : `${who} has reached its queue limit (${maxQueueDepth})`,
    NoMatchingTags: ({ requiredTags }) =>
      `No eligible ComfyUI backend carries all required tags: ${Array.join(requiredTags, ", ")}`,
    NoMatchingCapabilities: ({ missingNodeClasses }) =>
      `No eligible ComfyUI backend provides required node classes: ${Array.join(missingNodeClasses, ", ")}`
  })
}

/**
 * No backend is eligible to handle a pooled request right now. `backendIds`
 * (since 0.0.12) are those that could have been asked: one for a call meant for
 * a backend (`PoolRouting.withBackend`), those that hold a file it needs, or
 * every one in the pool.
 *
 * @since 0.0.3
 * @category errors
 */
export class NoAvailableBackend extends Schema.TaggedError<NoAvailableBackend, { readonly brand: unique symbol }>()(
  "NoAvailableBackend",
  {
    reason: NoBackendReason,
    retryAfterMs: Schema.optional(Schema.Int),
    backendIds: Schema.optional(Schema.Array(BackendId))
  }
) {
  /**
   * @since 0.0.3
   */
  override get message(): string {
    return describeNoBackend(this.reason, this.backendIds ?? [])
  }
}

/**
 * A procedure that targets one specific ComfyUI server (such as `ClearQueue`,
 * `ClearHistory`, `FreeMemory`, `Interrupt` with `any`,
 * `GetSystemStats`, or unscoped local `*Workflow*` calls) was called without
 * `x-comfy-backend` against a pool with more than one backend.
 *
 * Carries `availableBackends` (opaque `BackendId`s only) so callers can select
 * one without guessing.
 *
 * With `file`, a read or a run names an output that each of `availableBackends`
 * made one of, under `storage: "local"`, and nothing says whose is meant. A
 * run's outputs name their `backend`: read the file with it, or send a run that
 * loads the file to that backend (`PoolRouting.withBackend`). An input file is
 * named so when the pool has no record of it and the backends have different
 * ones, or can't give it to compare: upload it again, which gives it a name of
 * its own.
 *
 * @since 0.0.3
 * @category errors
 */
export class BackendRequired extends Schema.TaggedError<BackendRequired, { readonly brand: unique symbol }>()(
  "BackendRequired",
  {
    procedure: Schema.String,
    availableBackends: Schema.Array(BackendId),
    file: Schema.optional(ImageRef)
  }
) {
  /**
   * @since 0.0.3
   */
  override get message(): string {
    if (this.file !== undefined) {
      const hint =
        this.file.type === "input"
          ? "Upload yours again and load it by the name in the answer"
          : "Give the file the backend its run named"
      return `${this.procedure} names ${filePath(this.file)}, and several ComfyUI servers have a file of that name, which may differ (${Array.join(this.availableBackends, ", ")}). ${hint}, or say whose with x-comfy-backend`
    }
    const choices = Array.isReadonlyArrayNonEmpty(this.availableBackends)
      ? ` (available: ${Array.join(this.availableBackends, ", ")})`
      : ""
    return `${this.procedure} requires x-comfy-backend when serving multiple ComfyUI servers${choices}`
  }
}

/**
 * Under `storage: "local"`, a write loads a file uploaded through the pool
 * that the backend chosen to run it (`to`) lacks, and the pool could not copy
 * it there: reading it from `from`, a backend holding it (`step:
 * "download"`, `from` being the last one tried when several hold it), or
 * writing it to `to` (`step: "upload"`) failed with `cause`.
 *
 * The pool copies before it queues anything, so it moves on to the next
 * backend the router ranked, and fails with this only when the last one
 * failed too; sending the write again is safe.
 *
 * @since 0.0.4
 * @category errors
 */
export class UploadNotCopied extends Schema.TaggedError<UploadNotCopied, { readonly brand: unique symbol }>()(
  "UploadNotCopied",
  {
    file: ImageRef,
    from: BackendId,
    to: BackendId,
    step: Schema.Literals(["download", "upload"]),
    cause: Schema.Union([ComfyRequestError, UnknownBackend, NoAvailableBackend])
  }
) {
  /**
   * @since 0.0.4
   */
  override get message(): string {
    const path = Array.join(
      Array.filter([this.file.type, this.file.subfolder, this.file.filename], (part) => !String.isEmpty(part)),
      "/"
    )
    const failed = this.step === "download" ? `reading it from "${this.from}"` : `writing it to "${this.to}"`
    return `Could not copy ${path} from backend "${this.from}" to "${this.to}": ${failed} failed: ${this.cause.message}`
  }
}

/**
 * Union of every pool-level routing error carried by `PoolRouting.Routing`.
 *
 * @since 0.0.3
 * @category errors
 */
export const PoolError = Schema.Union([UnknownBackend, NoAvailableBackend, BackendRequired, UploadNotCopied])

/**
 * @since 0.0.3
 * @category errors
 */
export type PoolError = typeof PoolError.Type

/**
 * Translates a `PoolError` into a `ComfyRequestError` (`ErrorStatus` 400 / 404
 * / 502 / 503) at the location-transparent `ComfyClient` boundary. An upload
 * the pool could not copy is a 502: a backend behind the pool failed it. A 503
 * keeps `retryAfterMs` (since 0.0.13).
 *
 * @since 0.0.3
 * @category conversions
 */
export const toComfyRequestError = (error: PoolError): ComfyRequestError =>
  Match.valueTags(error, {
    UnknownBackend: (err) => errorStatus(404, err.message),
    BackendRequired: (err) => errorStatus(400, err.message),
    NoAvailableBackend: ({ message, retryAfterMs }) => errorStatus(503, message, { retryAfterMs }),
    UploadNotCopied: (err) => errorStatus(502, err.message)
  })
