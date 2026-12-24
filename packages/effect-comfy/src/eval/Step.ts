/**
 * Steps: functions whose results are kept, by a hash of what they were given.
 *
 * Calling a step again with an equal payload gives the kept result, in this
 * run or a later one. So an eval that was stopped goes on where it was, one
 * whose settings changed makes only what the change touches, and new scores
 * need no new pictures.
 *
 * @since 0.0.5
 */
import {
  Array,
  Context,
  DateTime,
  Duration,
  Effect,
  Equal,
  Exit,
  Hash,
  HashMap,
  Layer,
  Option,
  Predicate,
  PrimaryKey,
  Ref,
  Schema
} from "effect"
import { Digest } from "effect/crypto"
import { Persistable, PersistedCache, Persistence } from "effect/persistence"
import { Artifacts } from "./Artifact.ts"
import { StoreError } from "./EvalError.ts"
import { canonical } from "./internal/json.ts"
import { OnAnnotation, OnStepCall } from "./internal/records.ts"

/**
 * One call of a step, as a report lists it.
 *
 * - `key` is the hash its result is kept under.
 * - `kept` says that another call lists it as made, or an earlier run did: it
 *   was read back, or made for an equal call at the same time.
 * - `madeAt`, `millis` and `notes` are of when it was made: the time, how long
 *   it took, and what `Step.annotate` said.
 * - `within` is the key of the call that made this one, for a step called by
 *   another. It is listed only when that one was made or tried, since a result
 *   that is read back calls nothing.
 *
 * So what a run cost is what its calls that are not `kept` noted, except for
 * calls that failed or were interrupted, which are not listed.
 *
 * @since 0.0.5
 * @category models
 */
export const StepCall = Schema.Struct({
  step: Schema.String,
  key: Schema.String,
  kept: Schema.Boolean,
  madeAt: Schema.DateTimeUtcFromString,
  millis: Schema.Finite,
  notes: Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Finite])),
  within: Schema.optional(Schema.String)
})

/**
 * @since 0.0.5
 * @category models
 */
export type StepCall = typeof StepCall.Type

/**
 * Where steps keep their results. `layer` provides it.
 *
 * - `hash` names a JSON value: the SHA-256 of its text with the keys in order.
 * - `once` builds a layer the first time it is asked for it, and gives what it
 *   built from then on. Each step builds its own cache with it.
 *
 * @since 0.0.5
 * @category services
 */
export class StepCache extends Context.Service<
  StepCache,
  {
    readonly hash: (json: unknown) => Effect.Effect<string>
    readonly once: <A>(layer: Layer.Layer<A, never, Persistence.Persistence>) => Effect.Effect<Context.Context<A>>
  }
>()("effect-comfy/eval/StepCache") {}

const utf8 = new TextEncoder()

/**
 * Keeps results in the provided `Persistence`: `Persistence.layerKvs` over any
 * `KeyValueStore`, or `Persistence.layerSql`.
 *
 * @since 0.0.5
 * @category layers
 */
export const layer: Layer.Layer<StepCache, never, Persistence.Persistence> = Layer.effect(
  StepCache,
  Effect.gen(function* () {
    const { digestHex } = yield* Digest.Digest
    const persistence = yield* Persistence.Persistence
    const scope = yield* Effect.scope
    const memoMap = yield* Layer.makeMemoMap
    return StepCache.of({
      hash: (json) => digestHex(Digest.sha256, utf8.encode(canonical(json))),
      once: (built) =>
        Effect.provideService(Layer.buildWithMemoMap(built, memoMap, scope), Persistence.Persistence, persistence)
    })
  })
).pipe(Layer.provide(Digest.layerWebCrypto))

/**
 * A function whose results are kept (see `make`).
 *
 * @since 0.0.5
 * @category models
 */
export interface Step<in Payload, out A, out E, out R> {
  (payload: Payload): Effect.Effect<A, E | StoreError, R | StepCache>
}

/**
 * What `make` takes.
 *
 * @since 0.0.5
 * @category models
 */
export interface Options<Fields extends Schema.Struct.Fields, A extends Schema.Constraint, E, R> {
  /** Change it when `run` changes in a way that changes its results: the key cannot see code. */
  readonly version: string | number
  /** Everything the result depends on. An `Artifact` counts by its hash. */
  readonly payload: Fields
  /** The result, which is kept as JSON. */
  readonly success: A
  readonly run: (payload: Schema.Struct<Fields>["Type"]) => Effect.Effect<A["Type"], E, R>
}

// The step's own failure, apart from the cache's: both come out of one error channel.
class Failed<out E> {
  readonly error: E
  constructor(error: E) {
    this.error = error
  }
}

// Failures are never written, so this schema has nothing to encode.
const FailedOf = <E>() => Schema.declare((value: unknown): value is Failed<E> => value instanceof Failed)

// A result as it is kept, with how it was made.
const Made = <A, RD, RE>(value: Schema.Codec<A, Schema.Json, RD, RE>) =>
  Schema.Struct({
    value,
    madeAt: StepCall.fields.madeAt,
    millis: StepCall.fields.millis,
    notes: StepCall.fields.notes
  })

// A request for one result. Requests are equal when their keys are, whatever else they carry.
class Request<Payload, A extends Schema.Constraint, E extends Schema.Constraint>
  implements Persistable.Persistable<A, E>, Equal.Equal
{
  readonly [Persistable.symbol]: { readonly success: A; readonly error: E }
  readonly key: string
  readonly payload: Payload
  constructor(
    schemas: { readonly success: A; readonly error: E },
    request: { readonly key: string; readonly payload: Payload }
  ) {
    this[Persistable.symbol] = schemas
    this.key = request.key
    this.payload = request.payload
  }
  [PrimaryKey.symbol](): string {
    return this.key
  }
  [Equal.symbol](that: Equal.Equal): boolean {
    return that instanceof Request && that.key === this.key
  }
  [Hash.symbol](): number {
    return Hash.string(this.key)
  }
}

// What this program made and no call has listed yet: by key, the calls that were made inside it. The first call to end
// lists them, which is another one than started it when that was interrupted.
type Unlisted = Ref.Ref<HashMap.HashMap<string, ReadonlyArray<StepCall>>>

// A picture in a payload counts by its hash, so making a key reads none.
const byHash = Artifacts.of({
  put: () => Effect.die("A key keeps no file"),
  get: (artifact) => Effect.succeed(utf8.encode(artifact.hash))
})

/**
 * Makes a step of `run`: a function that keeps each result under its name,
 * `version` and payload, and gives it back when called with an equal one.
 *
 * What a result depends on goes in the payload, such as the name of a model,
 * its temperature and the whole `Prompt`. The key does not see a service: two
 * versions that provide different models around the same call share a result.
 *
 * A failure is not kept, so the next call tries again. Equal calls at the same
 * time share one run, and its failure. The name must be the step's own, since
 * two steps of one name read each other's results.
 *
 * **Example** (Asking once for equal questions)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer, Ref, Schema } from "effect"
 * import { KeyValueStore, Persistence } from "effect/persistence"
 * import { Step } from "effect-comfy/eval"
 *
 * const program = Effect.gen(function* () {
 *   const runs = yield* Ref.make(0)
 *   const shout = Step.make("shout", {
 *     version: 1,
 *     payload: { text: Schema.String },
 *     success: Schema.String,
 *     run: ({ text }) => Effect.as(Ref.update(runs, (n) => n + 1), text.toUpperCase())
 *   })
 *   return [yield* shout({ text: "a cat" }), yield* shout({ text: "a cat" }), yield* Ref.get(runs)]
 * })
 *
 * const Memory = Step.layer.pipe(Layer.provide(Persistence.layerKvs), Layer.provide(KeyValueStore.layerMemory))
 *
 * await Effect.runPromise(Effect.provide(program, Memory)) // => ["A CAT", "A CAT", 1]
 * ```
 *
 * @since 0.0.5
 * @category constructors
 */
export const make = <const Fields extends Schema.Struct.Fields, A extends Schema.Constraint, E = never, R = never>(
  name: string,
  options: Options<Fields, A, E, R>
): Step<
  Schema.Struct<Fields>["Type"],
  A["Type"],
  E,
  R | Exclude<Schema.Struct<Fields>["EncodingServices"], Artifacts> | A["EncodingServices"] | A["DecodingServices"]
> => {
  const encodePayload = Schema.encodeEffect(Schema.toCodecJson(Schema.Struct(options.payload)))
  const success: Schema.Codec<A["Type"], Schema.Json, A["DecodingServices"], A["EncodingServices"]> =
    Schema.toCodecJson(options.success)
  const schemas = { success: Made(success), error: FailedOf<E>() }
  type Call = Request<Schema.Struct<Fields>["Type"], typeof schemas.success, typeof schemas.error>

  const run = Effect.fnUntraced(function* (call: Call, unlisted: Unlisted) {
    const notes = yield* Ref.make<StepCall["notes"]>({})
    const inner = yield* Ref.make<ReadonlyArray<StepCall>>([])
    const madeAt = yield* DateTime.now
    const [took, value] = yield* options.run(call.payload).pipe(
      Effect.mapError((error) => new Failed(error)),
      Effect.provideService(OnAnnotation, (key, text) => Ref.update(notes, (all) => ({ ...all, [key]: text }))),
      Effect.provideService(OnStepCall, (each) =>
        Ref.update(inner, (all) => Array.append(all, { within: call.key, ...each }))
      ),
      Effect.timed,
      // Also when it failed: the calls it made before that ended well, and cost what they cost.
      Effect.onExit((exit) =>
        Exit.hasInterrupts(exit)
          ? Effect.void
          : Effect.flatMap(Ref.get(inner), (calls) => Ref.update(unlisted, (all) => HashMap.set(all, call.key, calls)))
      )
    )
    return { value, madeAt, millis: Duration.toMillis(took), notes: yield* Ref.get(notes) }
  })

  class Results extends Context.Service<
    Results,
    { readonly cache: PersistedCache.PersistedCache<Call, R>; readonly unlisted: Unlisted }
  >()(`effect-comfy/eval/Step/${name}`) {}
  const ResultsLive = Layer.effect(
    Results,
    Effect.gen(function* () {
      const unlisted: Unlisted = yield* Ref.make(HashMap.empty<string, ReadonlyArray<StepCall>>())
      const cache = yield* PersistedCache.make((call: Call) => run(call, unlisted), {
        storeId: name,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero),
        // Memory only holds the calls under way, for equal ones to join. The store holds the rest.
        inMemoryTTL: () => Duration.zero,
        requireServicesAt: "lookup"
      })
      return Results.of({ cache, unlisted })
    })
  )

  return Effect.fn(`Step.${name}`)(function* (payload) {
    const { hash, once } = yield* StepCache
    const json = yield* Effect.provideService(encodePayload(payload), Artifacts, byHash).pipe(
      Effect.mapError(
        (cause) => new StoreError({ message: `The payload of step ${name} does not fit its schema`, cause })
      )
    )
    const key = yield* hash([name, options.version, json])
    const { cache, unlisted } = Context.get(yield* once(ResultsLive), Results)
    const exit = yield* Effect.exit(cache.get(new Request(schemas, { key, payload })))
    const made = yield* Ref.modify(unlisted, (all) => [HashMap.get(all, key), HashMap.remove(all, key)])
    const onStepCall = yield* OnStepCall
    yield* Effect.forEach(
      Option.getOrElse(made, () => []),
      (each) => onStepCall(each),
      { discard: true }
    )
    const { value, ...making } = yield* Effect.mapError(exit, (error) =>
      error instanceof Failed
        ? error.error
        : new StoreError({ message: `The result of step ${name} could not be read or kept`, cause: error })
    )
    const kept = Option.isNone(made)
    yield* Effect.annotateCurrentSpan({ key, kept })
    yield* onStepCall({ step: name, key, kept, ...making })
    return value
  })
}

/**
 * Notes something about the result a step is making, for the report to show.
 * It is kept with the result and is not part of its key. Outside a step it
 * does nothing.
 *
 * A text says what made the result, such as a server's version, and a
 * comparison warns when it differs between the outputs of two arms. A number
 * is an amount, such as what the call cost, and may differ.
 *
 * @since 0.0.5
 * @category utils
 */
export const annotate = (name: string, value: string | number): Effect.Effect<void> =>
  Effect.flatMap(OnAnnotation, (onAnnotation) =>
    // `NaN` can't be kept as a number, and a note must not lose a result that was paid for.
    onAnnotation(name, Predicate.isNumber(value) && !Number.isFinite(value) ? `${value}` : value)
  )
