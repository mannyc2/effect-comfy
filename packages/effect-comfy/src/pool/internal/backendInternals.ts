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
import { type Effect, type HashMap, type Layer, Option, type Stream } from "effect"
import type { CircuitBreaker } from "effect/persistence"
import { InvalidOption } from "../../ComfyConnection.ts"
import type { ComfyRequestError, PromptValidationError, WorkflowNotFound } from "../../ComfyError.ts"
import type { PromptId, TemplateSource } from "../../ComfySchema.ts"
import type { Gate } from "../../internal/gate.ts"
import type { Workflow } from "../../workflow/Workflow.ts"
import type { ComfyBackends } from "../ComfyBackends.ts"
import type { UnknownBackend } from "../PoolError.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import type { PooledCall } from "./calls.ts"
import type { AttachedHooks } from "./hooks.ts"

export interface BackendInternals {
  /** The `PoolHooks` that hear of what the pool and its clients do. */
  readonly hooks: AttachedHooks
  /** Has each layer that watches the pool once (`oncePerPool.ts`). */
  readonly observers: Layer.MemoMap
  /** Starts a pooled call, which then takes slots of the backends that run it. */
  readonly startCall: Effect.Effect<PooledCall>
  /**
   * Counts the prompt that `QueuePrompt` left in the queue of `id`. ComfyUI says
   * how long its queue is over the WebSocket alone, so this opens it, and until
   * then holds a slot in the background.
   */
  readonly countQueued: (id: BackendId) => Effect.Effect<void>
  /**
   * The backends in the pool, each with the number of the server its id names:
   * at once, and whenever one joins, leaves, or comes to name another server.
   */
  readonly servers: Stream.Stream<HashMap.HashMap<BackendId, number>>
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
  /** The `CircuitBreaker` of a pool whose options ask for one. */
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  /** Current epoch-qualified `CircuitBreaker` key for `id`. */
  readonly circuitKeyFor: (id: BackendId) => Effect.Effect<string>
  /**
   * The pool's `PromptDirectory`, which its probes and every client of it
   * (`ComfyPool`, `MultiHost`, `ClusterControl.layer`) go by, so they agree on
   * where each prompt and upload went.
   */
  readonly directory: PromptDirectory
  /**
   * Waits until the queue of the server that `id` names was read once, for the
   * prompts sent to it before this pool started.
   */
  readonly queueRead: (id: BackendId) => Effect.Effect<void>
  /** The workflow of a template as `id` has it, in the format it is in: `GetWorkflow` gives the editor's alone. */
  readonly readTemplate: (
    id: BackendId,
    source: TemplateSource
  ) => Effect.Effect<Workflow, PromptValidationError | WorkflowNotFound | ComfyRequestError | UnknownBackend>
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
   * upload holds it too, for the backend it goes to and for its name, and so
   * does a call that compares the files several backends have under one name.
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
