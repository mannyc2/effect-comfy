/**
 * Per-backend health & load monitor backed by `FiberMap<BackendId>`.
 *
 * Combines:
 * 1. Periodic jittered HTTP reconciliation (`GET /queue` + `GET /system_stats`)
 *    bounded by `healthCheckTimeout`, running through any attached
 *    `CircuitBreaker` so open circuits skip probes until `openDuration` elapses
 *    and then recover automatically via `HalfOpen` probes.
 * 2. Eager connection warm-up for backends with `eagerConnect: true`.
 * 3. `CircuitBreaker.transitions` subscription keeping `BackendSnapshot.circuit`
 *    and effective `BackendHealth` synchronized in real time.
 */
import {
  Array,
  DateTime,
  Duration,
  Effect,
  FiberMap,
  HashSet,
  Match,
  Option,
  Predicate,
  Result,
  Schedule,
  type Scope,
  Stream
} from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { Queue, SystemStats } from "../../ComfySchema.ts"
import * as ComfyHttp from "../../internal/http.ts"
import type { UnknownBackend } from "../HostError.ts"
import type { BackendId, CircuitState } from "../HostSchema.ts"
import type { BackendHandle } from "./backendHandle.ts"
import { backendIdFromCircuitKey, circuitKey, executeWithCircuit, isCircuitBreakerError } from "./circuit.ts"

/** Summarized stats extracted from one successful health probe. */
export interface ProbeSuccess {
  readonly queueRunning: number
  readonly queuePending: number
  readonly vramTotal: number | undefined
  readonly vramFree: number | undefined
  readonly comfyuiVersion: string | undefined
  readonly observedAt: DateTime.Utc
}

/** Configuration for `BackendMonitor`. */
export interface MonitorConfig {
  readonly healthCheckInterval: Duration.Duration | false
  readonly healthCheckTimeout: Duration.Duration
  readonly jitter: boolean
  readonly initialProbe: boolean
  readonly eagerIds: HashSet.HashSet<BackendId>
}

/** Callbacks through which `BackendMonitor` reads backends and updates pool state. */
export interface MonitorHost {
  readonly get: (id: BackendId) => Effect.Effect<BackendHandle, UnknownBackend, Scope.Scope>
  readonly getBreaker: Effect.Effect<Option.Option<CircuitBreaker.CircuitBreaker>>
  readonly onProbeSuccess: (id: BackendId, result: ProbeSuccess) => Effect.Effect<void>
  readonly onProbeFailure: (id: BackendId) => Effect.Effect<void>
  readonly onCircuitState: (id: BackendId, state: CircuitState, onlyIfOpen?: boolean) => Effect.Effect<void>
}

const summarizeStats = (queue: Queue, stats: SystemStats, observedAt: DateTime.Utc): ProbeSuccess => {
  let vramTotal: number | undefined
  let vramFree: number | undefined
  if (Array.isReadonlyArrayNonEmpty(stats.devices)) {
    let total = 0
    let free = 0
    for (const device of stats.devices) {
      total += device.vram_total
      free += device.vram_free
    }
    vramTotal = total
    vramFree = free
  }
  return {
    queueRunning: queue.running.length,
    queuePending: queue.pending.length,
    vramTotal,
    vramFree,
    comfyuiVersion: stats.system.comfyui_version,
    observedAt
  }
}

/**
 * Runs one immediate bounded health + queue + VRAM probe against `id`,
 * executing through the attached `CircuitBreaker` when present.
 */
export const probeBackend = (host: MonitorHost, timeout: Duration.Duration, id: BackendId): Effect.Effect<void> =>
  Effect.gen(function* () {
    const breaker = yield* host.getBreaker
    const call = Effect.scoped(
      Effect.flatMap(host.get(id), (handle) =>
        Effect.all([handle.procedures.GetQueue(undefined), handle.procedures.GetSystemStats(undefined)], {
          concurrency: 2
        })
      )
    ).pipe(
      // Timeout runs INSIDE the breaker so a hung backend counts as a Failure.
      Effect.timeoutOrElse({
        duration: timeout,
        orElse: () => Effect.fail(ComfyHttp.unreachable())
      })
    )

    const result = yield* executeWithCircuit(breaker, id, call).pipe(Effect.result)
    if (Result.isSuccess(result)) {
      const [queue, stats] = result.success
      const now = yield* DateTime.now
      yield* host.onProbeSuccess(id, summarizeStats(queue, stats, now))
      return
    }
    // Circuit errors (Open/HalfOpen rejections or breaker store glitches) do
    // not represent a fresh backend failure; do not double-count probeFailures.
    if (isCircuitBreakerError(result.failure) || Predicate.isTagged(result.failure, "UnknownBackend")) {
      return
    }
    yield* host.onProbeFailure(id)
  })

/**
 * Starts one scoped `FiberMap<BackendId>` running background periodic probes
 * and eager WebSocket warm-ups for every backend in `ids`.
 */
export const startMonitor = Effect.fnUntraced(function* (
  ids: ReadonlyArray<BackendId>,
  config: MonitorConfig,
  host: MonitorHost
) {
  const probeFibers = yield* FiberMap.make<BackendId>()

  if (config.healthCheckInterval !== false) {
    const baseSchedule = Schedule.spaced(config.healthCheckInterval)
    const schedule = config.jitter ? Schedule.jittered(baseSchedule) : baseSchedule
    for (const id of ids) {
      const runNow = config.initialProbe || HashSet.has(config.eagerIds, id)
      const one = probeBackend(host, config.healthCheckTimeout, id)
      const loop = runNow ? Effect.repeat(one, schedule) : Effect.schedule(one, schedule)
      yield* FiberMap.run(probeFibers, id, Effect.asVoid(loop))
    }
  } else {
    // Still warm eager connections even when periodic HTTP polling is disabled.
    for (const id of config.eagerIds) {
      yield* FiberMap.run(
        probeFibers,
        id,
        Effect.scoped(host.get(id)).pipe(Effect.catchTag("UnknownBackend", () => Effect.void))
      )
    }
  }

  return probeFibers
})

/**
 * Subscribes to `breaker.transitions` first (eliminating startup races) and
 * syncs existing circuit states for the lifetime of the enclosing `Scope`,
 * forwarding transitions to `onCircuitState`.
 *
 * When a circuit opens for `retryAfter`, schedules a keyed timer in `FiberMap`
 * to reflect `"HalfOpen"` once `retryAfter` elapses (only if still `"Open"`).
 */
export const watchCircuitBreaker = Effect.fnUntraced(function* (
  ids: ReadonlyArray<BackendId>,
  breaker: CircuitBreaker.CircuitBreaker,
  onCircuitState: (id: BackendId, state: CircuitState, onlyIfOpen?: boolean) => Effect.Effect<void>
) {
  const reopenTimers = yield* FiberMap.make<BackendId>()

  const scheduleHalfOpen = (id: BackendId, retryAfter: Duration.Duration): Effect.Effect<void> =>
    Duration.isZero(retryAfter)
      ? onCircuitState(id, "HalfOpen", true)
      : FiberMap.run(
          reopenTimers,
          id,
          Effect.sleep(retryAfter).pipe(Effect.andThen(onCircuitState(id, "HalfOpen", true)))
        ).pipe(Effect.asVoid)

  // Subscribe BEFORE querying initial state so no transition can slip through
  // between the snapshot read and stream subscription.
  yield* breaker.transitions.pipe(
    Stream.runForEach((transition) =>
      Option.match(backendIdFromCircuitKey(transition.key), {
        onNone: () => Effect.void,
        onSome: (id) =>
          Effect.andThen(
            onCircuitState(id, transition.to),
            transition.to === "Open" ? scheduleHalfOpen(id, transition.retryAfter) : FiberMap.remove(reopenTimers, id)
          )
      })
    ),
    Effect.forkScoped({ startImmediately: true })
  )

  yield* Effect.forEach(
    ids,
    (id) =>
      breaker.state(circuitKey(id)).pipe(
        Effect.flatMap((state) =>
          Match.valueTags(state, {
            Closed: () => onCircuitState(id, "Closed"),
            HalfOpen: () => onCircuitState(id, "HalfOpen"),
            Open: ({ retryAfter }) =>
              Duration.isZero(retryAfter)
                ? onCircuitState(id, "HalfOpen")
                : Effect.andThen(onCircuitState(id, "Open"), scheduleHalfOpen(id, retryAfter))
          })
        ),
        Effect.catchTag("CircuitBreakerError", () => Effect.void)
      ),
    { discard: true }
  )
})
