/**
 * What a pool's own clients share beyond the public `ComfyBackends`: how they
 * place a write and report what they learn, and the gates that keep two of
 * them from queueing one prompt, or copying one upload, twice.
 *
 * It is a member of the service, not a service of its own: with one, a program
 * that passes `ComfyBackends` on (`Layer.succeed(ComfyBackends, backends)`)
 * would leave the gates behind, and two clients would each queue the prompt.
 *
 * Its key is a string, as Effect's own are (`"~effect/Effect"`): a symbol that
 * is not exported stops a caller's declaration files from naming the service.
 */
import { type Array, type Effect, Option, type Scope } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import { InvalidOption } from "../../ComfyConnection.ts"
import type { PromptId } from "../../ComfySchema.ts"
import type { Gate } from "../../internal/gate.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import type { NoAvailableBackend } from "../PoolError.ts"
import type { BackendId, BackendSnapshot } from "../PoolSchema.ts"
import type * as PromptDirectory from "../PromptDirectory.ts"

export interface BackendInternals {
  /**
   * Runs `run` inside one atomic `Effect.tx` with a `plan` helper that feeds
   * the live `BackendSnapshot` list to an arbitrary `ComfyRouter.route`-style
   * ranker, atomically increments `inFlight` on the primary candidate
   * (`ranked[0]`), and returns the full ranked list for `ExecutionPlan`
   * failover. Releases the primary `inFlight` slot when the enclosing `Scope`
   * closes.
   */
  readonly reserveWithPlan: <A, E, R>(
    run: (
      plan: (
        rank: (
          snapshots: ReadonlyArray<BackendSnapshot>
        ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
      ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>, NoAvailableBackend>
    ) => Effect.Effect<A, E, R>
  ) => Effect.Effect<A, E, R | Scope.Scope>
  /** Updates a backend's cached `queueRunning` and `queuePending` counts from a fresh `/queue` read. */
  readonly reportQueue: (id: BackendId, running: number, pending: number) => Effect.Effect<void>
  /**
   * Records the node classes advertised by `id` from a full `/object_info`
   * response. With `askedUnder`, the `circuitKeyFor(id)` read before asking,
   * the answer is dropped when `id` has come to name another server since.
   */
  readonly reportCapabilities: (
    id: BackendId,
    nodeClasses: ReadonlyArray<string>,
    askedUnder?: string
  ) => Effect.Effect<void>
  /** Optional `CircuitBreaker` provided when building this pool. */
  readonly circuitBreaker: Effect.Effect<Option.Option<CircuitBreaker.CircuitBreaker>>
  /** Current epoch-qualified `CircuitBreaker` key for `id`. */
  readonly circuitKeyFor: (id: BackendId) => Effect.Effect<string>
  /**
   * The pool's own in-memory `PromptDirectory`. Its clients
   * (`ComfyPool`, `MultiHost`, `ClusterClient.layerControl`) use it when no
   * `PromptDirectory` is provided, so every client of this pool agrees on
   * where each prompt and upload went, and no two pools share one.
   */
  readonly directory: PromptDirectory.PromptDirectory["Service"]
  /**
   * Holds a call that queues `promptId` while another call through this
   * pool queues it, until `settled` says the prompt has a settled owner or
   * the other call lets go. Gives the effect that lets the next call
   * through; closing the scope does too. This is what keeps two clients of
   * one pool from queueing a prompt id twice.
   */
  readonly queueGate: Gate<PromptId>
  /**
   * Holds a call that copies an upload to a backend (keyed by both) while
   * another call through this pool copies it there, until `settled` says
   * the backend holds it or the other call lets go. This is what keeps
   * writes that need the same upload on the same backend from copying it
   * twice, which would rewrite the file under a run already reading it. An
   * upload holds it too, for the backend it goes to and for its name.
   */
  readonly copyGate: Gate<string>
}

/**
 * The internals of a pool. Dies for a hand-made `ComfyBackends` without them:
 * its clients would each queue a prompt that they are to queue once.
 */
export const internalsOf = (backends: ComfyBackends["Service"]): BackendInternals =>
  Option.getOrThrowWith(
    Option.fromUndefinedOr(backends["~effect-comfy/pool/ComfyBackends"]),
    () =>
      new InvalidOption({
        option: "ComfyBackends",
        value: "a service made by hand",
        expected: "one that a layer of ComfyBackends makes, or a copy of all its members"
      })
  )
