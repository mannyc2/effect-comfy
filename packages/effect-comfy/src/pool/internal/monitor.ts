/**
 * Per-backend health & load monitor backed by `FiberMap<BackendId>`.
 *
 * Combines:
 * 1. Periodic jittered HTTP reconciliation (`GET /api/queue` + `GET /api/system_stats`)
 *    bounded by `healthCheckTimeout`, running through any attached
 *    `CircuitBreaker` so open circuits skip probes until `openDuration` elapses
 *    and then recover automatically via `HalfOpen` probes.
 * 2. Optional out-of-band `/object_info` capability discovery after a healthy
 *    probe, kept outside the health `CircuitBreaker` so slow or large custom
 *    node catalogs never trip a healthy backend's circuit.
 * 3. Eager connection warm-up for backends with `eagerConnect: true`.
 * 4. `CircuitBreaker.transitions` subscription keeping `BackendSnapshot.circuit`
 *    and effective `BackendHealth` synchronized in real time, guarded atomically
 *    by circuit epoch so stale pre-reset transitions/timers can never clobber
 *    a reset circuit.
 */
import {
  Array,
  DateTime,
  Duration,
  Effect,
  FiberMap,
  HashSet,
  Match,
  Number as EffectNumber,
  Option,
  Predicate,
  Record,
  Result,
  Schedule,
  type Scope,
  Stream
} from "effect"
import type { CircuitBreaker } from "effect/persistence"
import type { PromptId, Queue, SystemStats } from "../../ComfySchema.ts"
import * as ComfyHttp from "../../internal/http.ts"
import type { UnknownBackend } from "../PoolError.ts"
import type { BackendId, CircuitState } from "../PoolSchema.ts"
import type { BackendHandle } from "./backendHandle.ts"
import { backendIdAndEpochFromCircuitKey, executeWithCircuit, isCircuitBreakerError } from "./circuit.ts"

/** Summarized stats extracted from one successful health probe. */
export interface ProbeSuccess {
  readonly queueRunning: number
  readonly queuePending: number
  /** The prompts in its queue. */
  readonly promptIds: ReadonlyArray<PromptId>
  /** The memory of its GPUs: 0 without one, `undefined` when ComfyUI reports no device. */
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
  readonly probeCapabilities: boolean
}

/** Options for `watchCircuitBreaker`'s `onCircuitState` callback. */
export interface CircuitStateOptions {
  readonly onlyIfOpen?: boolean | undefined
  readonly expectedEpoch: number
}

/** Callbacks through which `BackendMonitor` reads backends and updates pool state. */
export interface MonitorHost {
  readonly get: (id: BackendId) => Effect.Effect<BackendHandle, UnknownBackend, Scope.Scope>
  readonly breaker: Option.Option<CircuitBreaker.CircuitBreaker>
  readonly circuitKeyAndEpoch: (id: BackendId) => Effect.Effect<{ readonly key: string; readonly epoch: number }>
  readonly onProbeSuccess: (id: BackendId, result: ProbeSuccess, expectedEpoch: number) => Effect.Effect<void>
  readonly onProbeFailure: (id: BackendId, expectedEpoch: number) => Effect.Effect<void>
  readonly onCapabilities: (
    id: BackendId,
    nodeClasses: ReadonlyArray<string>,
    expectedEpoch: number
  ) => Effect.Effect<void>
  readonly hasCapabilities: (id: BackendId) => Effect.Effect<boolean>
}

// ComfyUI reports a `cpu` device only when it runs without a GPU, and gives the
// machine's RAM as its VRAM: that is no GPU memory, so such a backend has 0. An
// `mps` device reports the RAM as well, but Apple's GPU does work in it.
const gpuMemory = (devices: SystemStats["devices"]): Pick<ProbeSuccess, "vramTotal" | "vramFree"> => {
  if (!Array.isReadonlyArrayNonEmpty(devices)) {
    return { vramTotal: undefined, vramFree: undefined }
  }
  const gpus = Array.filter(devices, (device) => device.type !== "cpu")
  return {
    vramTotal: EffectNumber.sumAll(Array.map(gpus, (device) => device.vram_total)),
    vramFree: EffectNumber.sumAll(Array.map(gpus, (device) => device.vram_free))
  }
}

const summarizeStats = (queue: Queue, stats: SystemStats, observedAt: DateTime.Utc): ProbeSuccess => ({
  queueRunning: queue.running.length,
  queuePending: queue.pending.length,
  promptIds: Array.map([...queue.running, ...queue.pending], ({ promptId }) => promptId),
  ...gpuMemory(stats.devices),
  comfyuiVersion: stats.system.comfyui_version,
  observedAt
})

const minCapabilityTimeout = Duration.seconds(30)

/**
 * Runs one immediate bounded health + queue + VRAM probe against `id`,
 * executing through the attached `CircuitBreaker` when present.
 *
 * When `probeCapabilities` is enabled and `id`'s capabilities are not cached,
 * fetches `/object_info` afterwards OUTSIDE the health `CircuitBreaker` so a
 * slow or failing node-catalog request never trips the backend's health circuit.
 */
export const probeBackend = (
  host: MonitorHost,
  timeout: Duration.Duration,
  id: BackendId,
  probeCapabilities: boolean
): Effect.Effect<void> =>
  Effect.gen(function* () {
    const { epoch, key } = yield* host.circuitKeyAndEpoch(id)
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

    const result = yield* executeWithCircuit(host.breaker, key, call).pipe(Effect.result)
    if (Result.isSuccess(result)) {
      const [queue, stats] = result.success
      const now = yield* DateTime.now
      yield* host.onProbeSuccess(id, summarizeStats(queue, stats, now), epoch)
      if (probeCapabilities && !(yield* host.hasCapabilities(id))) {
        const capTimeout = Duration.max(timeout, minCapabilityTimeout)
        const info = yield* Effect.scoped(
          Effect.flatMap(host.get(id), (handle) => handle.procedures.GetObjectInfo({}))
        ).pipe(
          Effect.timeoutOption(capTimeout),
          Effect.catch((error) =>
            Effect.andThen(Effect.logDebug("Backend capability probe failed", error), Effect.succeedNone)
          )
        )
        if (Option.isSome(info)) {
          const keys = Record.keys(info.value)
          if (Array.isReadonlyArrayNonEmpty(keys)) {
            yield* host.onCapabilities(id, keys, epoch)
          }
        }
      }
      return
    }
    // Circuit errors (Open/HalfOpen rejections or breaker store glitches) do
    // not represent a fresh backend failure; do not double-count probeFailures.
    if (isCircuitBreakerError(result.failure) || Predicate.isTagged(result.failure, "UnknownBackend")) {
      return
    }
    yield* host.onProbeFailure(id, epoch)
  })

/** Starts or replaces the background monitor fiber for one backend `id`. */
export const startBackendMonitor = (
  probeFibers: FiberMap.FiberMap<BackendId>,
  id: BackendId,
  eager: boolean,
  config: MonitorConfig,
  host: MonitorHost
): Effect.Effect<void> => {
  // No span is made of it: it goes on after the call that added the backend, in whose trace it would be.
  const check = Effect.withTracerEnabled(
    probeBackend(host, config.healthCheckTimeout, id, config.probeCapabilities),
    false
  )
  if (config.healthCheckInterval !== false) {
    const baseSchedule = Schedule.spaced(config.healthCheckInterval)
    const schedule = config.jitter ? Schedule.jittered(baseSchedule) : baseSchedule
    const runNow = config.initialProbe || eager
    const loop = runNow ? Effect.repeat(check, schedule) : Effect.schedule(check, schedule)
    return FiberMap.run(probeFibers, id, Effect.asVoid(loop)).pipe(Effect.asVoid)
  }
  if (config.initialProbe) {
    return FiberMap.run(probeFibers, id, check).pipe(Effect.asVoid)
  }
  if (eager) {
    return FiberMap.run(
      probeFibers,
      id,
      Effect.scoped(host.get(id)).pipe(Effect.catchTag("UnknownBackend", () => Effect.void))
    ).pipe(Effect.asVoid)
  }
  return FiberMap.remove(probeFibers, id)
}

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
  for (const id of ids) {
    yield* startBackendMonitor(probeFibers, id, HashSet.has(config.eagerIds, id), config, host)
  }
  return probeFibers
})

/**
 * Subscribes to `breaker.transitions` first (eliminating startup races) and
 * syncs existing circuit states for the lifetime of the enclosing `Scope`,
 * forwarding transitions with their `expectedEpoch` so stale pre-reset events
 * and timers are rejected atomically inside `Effect.tx`.
 */
export const watchCircuitBreaker = Effect.fnUntraced(function* (
  ids: ReadonlyArray<BackendId>,
  breaker: CircuitBreaker.CircuitBreaker,
  circuitKeyAndEpoch: (id: BackendId) => Effect.Effect<{ readonly key: string; readonly epoch: number }>,
  onCircuitState: (id: BackendId, state: CircuitState, options: CircuitStateOptions) => Effect.Effect<void>
) {
  const reopenTimers = yield* FiberMap.make<BackendId>()

  const scheduleHalfOpen = (id: BackendId, epoch: number, retryAfter: Duration.Duration): Effect.Effect<void> =>
    Duration.isZero(retryAfter)
      ? onCircuitState(id, "HalfOpen", { onlyIfOpen: true, expectedEpoch: epoch })
      : FiberMap.run(
          reopenTimers,
          id,
          Effect.sleep(retryAfter).pipe(
            Effect.andThen(onCircuitState(id, "HalfOpen", { onlyIfOpen: true, expectedEpoch: epoch }))
          )
        ).pipe(Effect.asVoid)

  // Subscribe BEFORE querying initial state so no transition can slip through
  // between the snapshot read and stream subscription.
  yield* breaker.transitions.pipe(
    Stream.runForEach((transition) =>
      Option.match(backendIdAndEpochFromCircuitKey(transition.key), {
        onNone: () => Effect.void,
        onSome: ({ epoch, id }) =>
          Effect.andThen(
            onCircuitState(id, transition.to, { expectedEpoch: epoch }),
            transition.to === "Open"
              ? scheduleHalfOpen(id, epoch, transition.retryAfter)
              : FiberMap.remove(reopenTimers, id)
          )
      })
    ),
    Effect.forkScoped({ startImmediately: true })
  )

  yield* Effect.forEach(
    ids,
    (id) =>
      Effect.flatMap(circuitKeyAndEpoch(id), ({ epoch, key }) =>
        breaker.state(key).pipe(
          Effect.flatMap((state) =>
            Match.valueTags(state, {
              Closed: () => onCircuitState(id, "Closed", { expectedEpoch: epoch }),
              HalfOpen: () => onCircuitState(id, "HalfOpen", { expectedEpoch: epoch }),
              Open: ({ retryAfter }) =>
                Duration.isZero(retryAfter)
                  ? onCircuitState(id, "HalfOpen", { expectedEpoch: epoch })
                  : Effect.andThen(
                      onCircuitState(id, "Open", { expectedEpoch: epoch }),
                      scheduleHalfOpen(id, epoch, retryAfter)
                    )
            })
          ),
          Effect.catchTag("CircuitBreakerError", () => Effect.void)
        )
      ),
    { discard: true }
  )
})
