/**
 * Option validation, record types, health derivation, and snapshot ordering
 * helpers for `ComfyBackends`.
 */
import { Array, Duration, Effect, Equal, HashMap, Number as EffectNumber, Option, Order, Schema, String } from "effect"
import { Headers } from "effect/http"
import * as ComfyConnection from "../../ComfyConnection.ts"
import * as CheckOption from "../../internal/checkOption.ts"
import { BackendHealth, BackendId, type BackendSnapshot, BackendTag, type CircuitState } from "../PoolSchema.ts"
import { effectiveLoad, healthRank } from "./eligibility.ts"

/** Configuration fields read when validating one backend entry. */
export interface BackendSpecInput {
  readonly connection: ComfyConnection.Options
  readonly weight?: number | undefined
  readonly tags?: ReadonlyArray<string> | undefined
  readonly maxQueueDepth?: number | undefined
  readonly eagerConnect?: boolean | undefined
}

/**
 * The pooled calls that hold a slot of a backend, by the number of the call:
 * `Queued` once its prompt is in ComfyUI's queue, which counts it from then on.
 */
export type Calls = HashMap.HashMap<number, "Sent" | "Queued">

/** Internal per-backend record stored in `ComfyBackends`'s `TxSubscriptionRef`. */
export interface BackendRecord {
  readonly snapshot: BackendSnapshot
  /** Which `register` put the backend in the pool. Each has a number of its own. */
  readonly registration: number
  /** Which server the id names. It changes with the connection's options. */
  readonly server: number
  readonly calls: Calls
  readonly draining: boolean
  /** Whether the WebSocket gave up, and has not connected since. */
  readonly gaveUp: boolean
  readonly probeFailures: number
  readonly lastProbeSucceeded: boolean
  readonly circuit: CircuitState | undefined
  readonly circuitEpoch: number
}

/** Validated backend entry ready for pool insertion or dynamic updates. */
export interface ValidatedEntry<Spec extends BackendSpecInput = BackendSpecInput> {
  readonly id: BackendId
  readonly spec: Spec
  readonly weight: number
  readonly tags: ReadonlyArray<BackendTag>
  readonly maxQueueDepth: number | undefined
  readonly eagerConnect: boolean
  readonly record: BackendRecord
}

export const decodeBackendId = Schema.decodeUnknownOption(BackendId)
const decodeBackendTag = Schema.decodeUnknownOption(BackendTag)
const sameHealth = Schema.toEquivalence(BackendHealth)

const validateWeight = (id: string, weight = 1): Effect.Effect<number> =>
  globalThis.Number.isFinite(weight) && weight > 0
    ? Effect.succeed(weight)
    : CheckOption.invalid(`backends["${id}"].weight`, weight, "a finite number greater than zero")

const validateMaxQueueDepth = (id: string, depth: number | undefined): Effect.Effect<number | undefined> =>
  depth === undefined ? Effect.undefined : CheckOption.positiveInteger(`backends["${id}"].maxQueueDepth`, depth)

const validateTags = (id: string, tags: ReadonlyArray<string> = []): Effect.Effect<ReadonlyArray<BackendTag>> =>
  Effect.map(
    Effect.forEach(tags, (tag) =>
      Option.match(decodeBackendTag(tag), {
        onNone: () => CheckOption.invalid(`backends["${id}"].tags`, tag, "a valid BackendTag"),
        onSome: (valid) => Effect.succeed(valid)
      })
    ),
    (valid) => Array.dedupe(valid)
  )

export const validateIdleTtl = (input: Duration.Input = Duration.infinity): Effect.Effect<Duration.Duration> =>
  Option.match(
    Option.filter(Duration.fromInput(input), (idle) => Duration.isPositive(idle) || Duration.isZero(idle)),
    {
      onNone: () => CheckOption.invalid("idleTimeToLive", input, "a non-negative duration"),
      onSome: (idle) => Effect.succeed(idle)
    }
  )

/** `false` for a pool that does not check its backends. `input` left out, one checks them when `byDefault`. */
export const validateHealthCheckInterval = (
  input: Duration.Input | false | undefined,
  byDefault: boolean
): Effect.Effect<Duration.Duration | false> => {
  const interval = input ?? (byDefault ? Duration.seconds(15) : false)
  return interval === false
    ? Effect.succeed(false)
    : CheckOption.positiveDuration("healthCheckInterval", interval, ", or false")
}

const sameDurationInput = (a: Duration.Input | undefined, b: Duration.Input | undefined): boolean => {
  if (a === b) {
    return true
  }
  if (a === undefined || b === undefined) {
    return false
  }
  const da = Duration.fromInput(a)
  const db = Duration.fromInput(b)
  return Option.isSome(da) && Option.isSome(db) && Equal.equals(da.value, db.value)
}

export const sameConnection = (a: ComfyConnection.Options, b: ComfyConnection.Options): boolean =>
  a.baseUrl.href === b.baseUrl.href &&
  a.clientId === b.clientId &&
  a.user === b.user &&
  a.reconnect === b.reconnect &&
  sameDurationInput(a.connectTimeout, b.connectTimeout) &&
  sameDurationInput(a.checkAfter, b.checkAfter) &&
  sameDurationInput(a.unreachableAfter, b.unreachableAfter) &&
  (a.probeAfter === false || b.probeAfter === false
    ? a.probeAfter === b.probeAfter
    : sameDurationInput(a.probeAfter, b.probeAfter)) &&
  Headers.Equivalence(Headers.fromInput(a.headers), Headers.fromInput(b.headers))

export const initialSnapshot = (
  id: BackendId,
  weight: number,
  tags: ReadonlyArray<BackendTag>,
  maxQueueDepth: number | undefined
): BackendSnapshot => ({
  id,
  health: BackendHealth.cases.Unknown.make({}),
  connection: ComfyConnection.ConnectionState.cases.Idle.make({}),
  weight,
  tags,
  ...(maxQueueDepth === undefined ? {} : { maxQueueDepth }),
  queueRunning: 0,
  queuePending: 0,
  inFlight: 0,
  inFlightQueued: 0
})

/** `record` with `calls` in progress, and its snapshot with how many those are. */
export const withCalls = (record: BackendRecord, calls: Calls): BackendRecord => ({
  ...record,
  calls,
  snapshot: {
    ...record.snapshot,
    inFlight: HashMap.size(calls),
    inFlightQueued: HashMap.size(HashMap.filter(calls, (state) => state === "Queued"))
  }
})

export const makeInitialRecord = (
  id: BackendId,
  weight: number,
  tags: ReadonlyArray<BackendTag>,
  maxQueueDepth: number | undefined
): BackendRecord => ({
  snapshot: initialSnapshot(id, weight, tags, maxQueueDepth),
  registration: 0,
  server: 0,
  calls: HashMap.empty(),
  draining: false,
  gaveUp: false,
  probeFailures: 0,
  lastProbeSucceeded: false,
  circuit: undefined,
  circuitEpoch: 0
})

export const validateEntry = Effect.fnUntraced(function* <Spec extends BackendSpecInput>(
  rawId: string,
  spec: Spec
): Effect.fn.Return<ValidatedEntry<Spec>> {
  const decoded = decodeBackendId(rawId)
  if (Option.isNone(decoded)) {
    return yield* CheckOption.invalid(`backends["${rawId}"]`, rawId, "a valid BackendId")
  }
  const weight = yield* validateWeight(rawId, spec.weight)
  const maxQueueDepth = yield* validateMaxQueueDepth(rawId, spec.maxQueueDepth)
  const tags = yield* validateTags(rawId, spec.tags)
  return {
    id: decoded.value,
    spec,
    weight,
    tags,
    maxQueueDepth,
    eagerConnect: spec.eagerConnect ?? false,
    record: makeInitialRecord(decoded.value, weight, tags, maxQueueDepth)
  }
})

/** What the options of a pool say of the health of its backends. */
export interface HealthRules {
  readonly unhealthyThreshold: number
  /** Whether its health checks open a WebSocket again that gave up. Without them only a call does. */
  readonly isChecked: boolean
}

const computeHealth = (record: BackendRecord, { isChecked, unhealthyThreshold }: HealthRules): BackendHealth => {
  if (record.draining) {
    return BackendHealth.cases.Draining.make({})
  }
  if (record.circuit === "Open") {
    return BackendHealth.cases.Unhealthy.make({ reason: "Circuit open" })
  }
  if (record.gaveUp && isChecked) {
    return BackendHealth.cases.Unhealthy.make({ reason: "WebSocket gave up reconnecting" })
  }
  if (record.probeFailures >= unhealthyThreshold) {
    return BackendHealth.cases.Unhealthy.make({ reason: "Health probe failed" })
  }
  if (record.circuit === "HalfOpen") {
    return BackendHealth.cases.Degraded.make({ reason: "Circuit half-open" })
  }
  if (record.gaveUp) {
    return BackendHealth.cases.Degraded.make({ reason: "WebSocket gave up reconnecting" })
  }
  if (ComfyConnection.ConnectionState.guards.Reconnecting(record.snapshot.connection)) {
    return BackendHealth.cases.Degraded.make({ reason: "WebSocket reconnecting" })
  }
  if (record.probeFailures > 0) {
    return BackendHealth.cases.Degraded.make({ reason: "Health probe failed" })
  }
  if (ComfyConnection.ConnectionState.guards.Connected(record.snapshot.connection) || record.lastProbeSucceeded) {
    return BackendHealth.cases.Healthy.make({})
  }
  return BackendHealth.cases.Unknown.make({})
}

export const finalizeRecord = (nextRaw: BackendRecord, rules: HealthRules): BackendRecord => {
  const nextHealth = computeHealth(nextRaw, rules)
  const { circuit: _prevCircuit, ...restSnapshot } = nextRaw.snapshot
  return {
    ...nextRaw,
    snapshot: {
      ...restSnapshot,
      health: nextHealth,
      ...(nextRaw.circuit === undefined ? {} : { circuit: nextRaw.circuit })
    }
  }
}

export const healthTransition = (
  prev: BackendHealth,
  next: BackendHealth
): Option.Option<readonly [BackendHealth, BackendHealth]> =>
  sameHealth(prev, next) ? Option.none() : Option.some([prev, next] as const)

export interface RankedSnapshot {
  readonly snapshot: BackendSnapshot
  readonly rotated: number
}

export const byRankLoadAndRotated: Order.Order<RankedSnapshot> = Order.combineAll([
  Order.mapInput(EffectNumber.Order, (item: RankedSnapshot) => healthRank(item.snapshot)),
  Order.mapInput(EffectNumber.Order, (item: RankedSnapshot) => effectiveLoad(item.snapshot)),
  Order.mapInput(EffectNumber.Order, (item: RankedSnapshot) => item.rotated)
])

const byIdOrder: Order.Order<BackendSnapshot> = Order.mapInput(String.Order, (snapshot) => snapshot.id)

export const sortedSnapshots = (map: HashMap.HashMap<BackendId, BackendRecord>): ReadonlyArray<BackendSnapshot> =>
  Array.sort(
    Array.map(Array.fromIterable(HashMap.values(map)), (record) => record.snapshot),
    byIdOrder
  )
