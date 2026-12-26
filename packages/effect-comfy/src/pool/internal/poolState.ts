/**
 * Option validation, record types, health derivation, and snapshot ordering
 * helpers for `ComfyBackends`.
 */
import {
  Array,
  Duration,
  Effect,
  Equal,
  Formatter,
  HashMap,
  Number as EffectNumber,
  Option,
  Order,
  Schema,
  String
} from "effect"
import { Headers } from "effect/http"
import * as ComfyConnection from "../../ComfyConnection.ts"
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

export const invalidOption = (option: string, input: unknown, expected: string) =>
  Effect.die(new ComfyConnection.InvalidOption({ option, value: Formatter.format(input), expected }))

const validateWeight = (id: string, weight: number | undefined): Effect.Effect<number> => {
  const value = weight ?? 1
  return globalThis.Number.isFinite(value) && value > 0
    ? Effect.succeed(value)
    : invalidOption(`backends["${id}"].weight`, value, "a finite number greater than zero")
}

const validateMaxQueueDepth = (id: string, depth: number | undefined): Effect.Effect<number | undefined> => {
  if (depth === undefined) {
    return Effect.undefined
  }
  return globalThis.Number.isInteger(depth) && depth > 0
    ? Effect.succeed(depth)
    : invalidOption(`backends["${id}"].maxQueueDepth`, depth, "a positive integer")
}

const validateTags = (
  id: string,
  tags: ReadonlyArray<string> | undefined
): Effect.Effect<ReadonlyArray<BackendTag>> => {
  if (tags === undefined) {
    return Effect.succeed([])
  }
  return Effect.forEach(tags, (tag) =>
    Option.match(decodeBackendTag(tag), {
      onNone: () => invalidOption(`backends["${id}"].tags`, tag, "a valid BackendTag"),
      onSome: (valid) => Effect.succeed(valid)
    })
  ).pipe(Effect.map((valid) => Array.dedupe(valid)))
}

export const validateIdleTtl = (input: Duration.Input | undefined): Effect.Effect<Duration.Duration> => {
  if (input === undefined) {
    return Effect.succeed(Duration.infinity)
  }
  return Option.match(Duration.fromInput(input), {
    onNone: () => invalidOption("idleTimeToLive", input, "a duration"),
    onSome: (duration) =>
      Duration.isPositive(duration) || Duration.isZero(duration)
        ? Effect.succeed(duration)
        : invalidOption("idleTimeToLive", input, "a non-negative duration")
  })
}

export const validatePositiveFiniteDuration = (
  option: string,
  input: Duration.Input
): Effect.Effect<Duration.Duration> =>
  Option.match(Duration.fromInput(input), {
    onNone: () => invalidOption(option, input, "a positive finite duration"),
    onSome: (duration) =>
      Duration.isFinite(duration) && Duration.isPositive(duration)
        ? Effect.succeed(duration)
        : invalidOption(option, input, "a positive finite duration")
  })

export const validateHealthCheckInterval = (
  input: Duration.Input | false | undefined,
  defaultEnabled: boolean
): Effect.Effect<Duration.Duration | false> => {
  if (input === false) {
    return Effect.succeed(false as const)
  }
  if (input === undefined) {
    return Effect.succeed(defaultEnabled ? Duration.seconds(15) : (false as const))
  }
  return validatePositiveFiniteDuration("healthCheckInterval", input)
}

export const validateUnhealthyThreshold = (input: number | undefined): Effect.Effect<number> => {
  const value = input ?? 2
  return globalThis.Number.isInteger(value) && value >= 1
    ? Effect.succeed(value)
    : invalidOption("unhealthyThreshold", value, "a positive integer")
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
    return yield* invalidOption(`backends["${rawId}"]`, rawId, "a valid BackendId")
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

const computeHealth = (record: BackendRecord, unhealthyThreshold: number): BackendHealth => {
  if (record.draining) {
    return BackendHealth.cases.Draining.make({})
  }
  if (record.circuit === "Open") {
    return BackendHealth.cases.Unhealthy.make({ reason: "Circuit open" })
  }
  if (record.gaveUp) {
    return BackendHealth.cases.Unhealthy.make({ reason: "WebSocket gave up reconnecting" })
  }
  if (record.probeFailures >= unhealthyThreshold) {
    return BackendHealth.cases.Unhealthy.make({ reason: "Health probe failed" })
  }
  if (record.circuit === "HalfOpen") {
    return BackendHealth.cases.Degraded.make({ reason: "Circuit half-open" })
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

export const finalizeRecord = (nextRaw: BackendRecord, unhealthyThreshold: number): BackendRecord => {
  const nextHealth = computeHealth(nextRaw, unhealthyThreshold)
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
