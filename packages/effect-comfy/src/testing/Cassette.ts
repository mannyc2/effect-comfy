/**
 * Cassettes: the calls a program made of a `ComfyClient` and what each
 * answered, kept as data, so that the program can run again with no ComfyUI.
 *
 * `layerRecord` wraps a real client and records every call: the procedure,
 * its payload, and how it ended (its value, its error, or the defect it died
 * with), with each element of a stream, in the order the calls started.
 * `layerReplay` is a client that answers from a cassette: each call takes the
 * first call of the cassette not played yet with the same procedure and the
 * same payload, and gives back what that call gave. A call the cassette has
 * no answer for dies with `NoRecording`, which names it.
 *
 * A cassette is a `Schema` of JSON values: each value as the procedure's own
 * schema encodes it to JSON (bytes as base64), so `write` and `read` keep it
 * in a file, and what a replay gives back is what the client gave, images
 * included, but for what is left out below. Times are milliseconds from the start of the call; a replay
 * waits them out only where `RecordedDelays` says so.
 *
 * A cassette holds no headers, no `api_key_comfy_org` or
 * `auth_token_comfy_org`, from a payload's `extraData` or from an answer, and
 * no Python traceback, whose lines hold the server's file paths: all are left
 * out as the call is recorded, and the keys as a replay matches it. Everything else is there as it was
 * sent and answered: the workflows and their prompt text, the rest of their
 * `extraData`, uploaded and generated images, the server's model and file
 * names, the messages and bodies of its errors, and its log
 * (`SubscribeLogs`). Commit a cassette only when that is data you may share.
 *
 * @since 0.0.4
 */
import {
  Array,
  Cause,
  Clock,
  Context,
  Data,
  Duration,
  Effect,
  Equal,
  Exit,
  FileSystem,
  Formatter,
  Layer,
  Option,
  type PlatformError,
  Predicate,
  Record,
  Ref,
  Result,
  Schema,
  Stream
} from "effect"
import { Rpc, type RpcGroup } from "effect/rpc"
import { ComfyClient } from "../ComfyClient.ts"
import { ComfyRpcs } from "../ComfyRpcs.ts"
import * as ErasedRpc from "../internal/erasedRpc.ts"

// -----------------------------------------------------------------------------
// The cassette
// -----------------------------------------------------------------------------

// Milliseconds since the call started.
const Millis = Schema.Finite.check(Schema.isGreaterThanOrEqualTo(0))

/**
 * One element of a stream, and when it came.
 *
 * @since 0.0.4
 * @category models
 */
export const Element = Schema.Struct({ value: Schema.Json, at: Millis })

/**
 * @since 0.0.4
 * @category models
 */
export type Element = typeof Element.Type

/**
 * How a call ended, and when:
 *
 * - `Succeeded`: with `value`, for a procedure that does not stream (`null`
 *   for one that answers nothing, left out when the call discarded its
 *   answer); a stream ends after its last element.
 * - `Failed`: with `error`, one of the procedure's declared errors.
 * - `Died`: with `defect`, as `Schema.Defect` writes it.
 * - `Stopped`: it had not ended when the caller interrupted it or stopped
 *   reading its stream, or when the cassette was taken. A replay of it never
 *   ends.
 *
 * @since 0.0.4
 * @category models
 */
export const End = Schema.TaggedUnion({
  Succeeded: { value: Schema.optionalKey(Schema.Json), at: Millis },
  Failed: { error: Schema.Json, at: Millis },
  Died: { defect: Schema.Json, at: Millis },
  Stopped: {}
})

/**
 * @since 0.0.4
 * @category models
 */
export type End = typeof End.Type

/**
 * One call: the procedure, its payload (left out when it takes none), the
 * elements of a stream, and how it ended.
 *
 * @since 0.0.4
 * @category models
 */
export const Call = Schema.Struct({
  procedure: Schema.String,
  payload: Schema.optionalKey(Schema.Json),
  elements: Schema.optionalKey(Schema.Array(Element)),
  end: End
})

/**
 * @since 0.0.4
 * @category models
 */
export type Call = typeof Call.Type

/**
 * The calls, in the order they started.
 *
 * @since 0.0.4
 * @category models
 */
export const Cassette = Schema.Struct({ calls: Schema.Array(Call) })

/**
 * @since 0.0.4
 * @category models
 */
export type Cassette = typeof Cassette.Type

// -----------------------------------------------------------------------------
// Errors
// -----------------------------------------------------------------------------

/**
 * A cassette a replay cannot play, for each of its `problems`: it is not
 * JSON of a `Cassette`, or a call is of a procedure `ComfyRpcs` does not
 * have, or a recorded value is not one its procedure's schema takes.
 *
 * @since 0.0.4
 * @category errors
 */
export class InvalidCassette extends Schema.TaggedError<InvalidCassette, { readonly brand: unique symbol }>()(
  "InvalidCassette",
  { problems: Schema.Array(Schema.String) }
) {
  override get message(): string {
    return Array.join(this.problems, "\n")
  }
}

/**
 * A call a replay has no recording for: no call of the cassette not played
 * yet has its procedure and its payload (as JSON, `payload`). `unplayed`
 * counts the calls of that procedure still to play, with other payloads. A
 * replay dies with it, since a procedure fails only with the errors ComfyUI
 * gives.
 *
 * @since 0.0.4
 * @category errors
 */
export class NoRecording extends Schema.TaggedError<NoRecording, { readonly brand: unique symbol }>()("NoRecording", {
  procedure: Schema.String,
  payload: Schema.optionalKey(Schema.Json),
  unplayed: Schema.Int
}) {
  override get message(): string {
    return `The cassette has no ${this.procedure} call to play with the payload ${Formatter.formatJson(
      this.payload ?? null
    )}; ${this.unplayed} ${this.unplayed === 1 ? "call" : "calls"} of ${this.procedure} with other payloads ${
      this.unplayed === 1 ? "is" : "are"
    } unplayed.`
  }
}

// -----------------------------------------------------------------------------
// Files
// -----------------------------------------------------------------------------

const decodeCassetteText = Schema.decodeEffect(Schema.fromJsonString(Cassette))

const writeWith = (fs: FileSystem.FileSystem, path: string, cassette: Cassette) =>
  fs.writeFileString(path, `${Formatter.formatJson(cassette, { space: 2 })}\n`)

/**
 * Reads a cassette from the JSON file at `path`, failing with
 * `InvalidCassette` when it holds none.
 *
 * @since 0.0.4
 * @category files
 */
export const read: (
  path: string
) => Effect.Effect<Cassette, InvalidCassette | PlatformError.PlatformError, FileSystem.FileSystem> = Effect.fnUntraced(
  function* (path: string) {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(path)
    return yield* Effect.mapError(
      decodeCassetteText(text),
      (error) => new InvalidCassette({ problems: [`${path}: ${error.message}`] })
    )
  }
)

/**
 * Writes `cassette` to the file at `path`, as JSON with two spaces to a level.
 *
 * @since 0.0.4
 * @category files
 */
export const write: (
  path: string,
  cassette: Cassette
) => Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem> = Effect.fnUntraced(function* (
  path: string,
  cassette: Cassette
) {
  const fs = yield* FileSystem.FileSystem
  return yield* writeWith(fs, path, cassette)
})

// -----------------------------------------------------------------------------
// Values as JSON
// -----------------------------------------------------------------------------

interface Codecs {
  readonly stream: boolean
  /** A payload as JSON, without the keys a cassette never holds. */
  readonly payload: (value: unknown) => Effect.Effect<Option.Option<Schema.Json>>
  readonly success: (value: unknown) => Effect.Effect<Option.Option<Schema.Json>>
  readonly error: (value: unknown) => Effect.Effect<Option.Option<Schema.Json>>
  readonly decodeSuccess: (json: Schema.Json | undefined) => Effect.Effect<unknown, Schema.SchemaError>
  readonly decodeError: (json: Schema.Json) => Effect.Effect<Failure, Schema.SchemaError>
}

type ComfyProcedures = RpcGroup.Rpcs<typeof ComfyRpcs>

// Every error a call of the client can fail with.
const Failure = Schema.Union(
  Array.map(Array.fromIterable(ComfyRpcs.requests.values()), (rpc) => Rpc.exitSchema(rpc).error)
)
type Failure = typeof Failure.Type
const asFailure = Schema.decodeUnknownEffect(Schema.toType(Failure))

const decodeJsonText = Schema.decodeEffect(Schema.fromJsonString(Schema.Json))

// The keys of a payload's `extraData` a cassette never holds: ComfyUI's own
// `SENSITIVE_EXTRA_DATA_KEYS`, the partner nodes' API key and token.
const secretKeys: ReadonlyArray<string> = ["api_key_comfy_org", "auth_token_comfy_org"]

const decodeWithExtraData = Schema.decodeUnknownOption(
  Schema.StructWithRest(Schema.Struct({ extraData: Schema.Record(Schema.String, Schema.Json) }), [
    Schema.Record(Schema.String, Schema.Json)
  ])
)

// An `extraData` with nothing left is left out, so that a call that never had
// the key and token plays one that sent only those.
const withoutSecrets = (payload: Schema.Json): Schema.Json =>
  Option.match(decodeWithExtraData(payload), {
    onNone: () => payload,
    onSome: ({ extraData, ...fields }) => {
      const kept = Record.filter(extraData, (_, key) => !Array.contains(secretKeys, key))
      return Record.isEmptyReadonlyRecord(kept) ? fields : { ...fields, extraData: kept }
    }
  })

const isJsonArray = (json: Schema.Json): json is Schema.JsonArray => Array.isArray(json)

// The keys an answer is recorded without, at any depth: the secret ones (a
// custom server may keep them in a job's `extra_data`), and Python's
// tracebacks, whose lines hold the server's file paths, as a `ComfyHost`
// leaves them out.
const unrecordedKeys: ReadonlyArray<string> = [...secretKeys, "traceback"]

const scrubbed = (json: Schema.Json): Schema.Json => {
  if (isJsonArray(json)) {
    return Array.map(json, (item) => scrubbed(item))
  }
  if (json === null || Predicate.isString(json) || Predicate.isNumber(json) || Predicate.isBoolean(json)) {
    return json
  }
  return Record.map(
    Record.filter(json, (_, key) => !Array.contains(unrecordedKeys, key)),
    (value) => scrubbed(value)
  )
}

// A value as a JSON file holds it: encoded by `codec` for JSON, then written
// and read back. A value that encodes to nothing, as a void payload does, is
// `None`. A value its own procedure's schema cannot encode is a defect: the
// client could not have sent or decoded it.
const toJson = (codec: ErasedRpc.Codec) => {
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(codec))
  return (value: unknown): Effect.Effect<Option.Option<Schema.Json>> =>
    Effect.orDie(
      Effect.flatMap(encode(value), (encoded) =>
        encoded === undefined ? Effect.succeedNone : Effect.asSome(decodeJsonText(Formatter.formatJson(encoded)))
      )
    )
}

const codecsOf = (procedure: ErasedRpc.Procedure): Codecs => {
  const payload = toJson(procedure.payload)
  const success = toJson(procedure.success)
  const error = toJson(procedure.error)
  const decodeSuccess = Schema.decodeUnknownEffect(Schema.toCodecJson(procedure.success))
  const decodeError = Schema.decodeUnknownEffect(Schema.toCodecJson(procedure.error))
  return {
    stream: procedure.stream,
    // A procedure without a payload is called with `undefined`, which its
    // `Schema.Void` would write as `null`: a cassette leaves it out.
    payload: (value) =>
      value === undefined
        ? Effect.succeedNone
        : Effect.map(payload(value), (json) => Option.map(json, (each) => withoutSecrets(each))),
    success: (value) => Effect.map(success(value), (json) => Option.map(json, (each) => scrubbed(each))),
    error: (value) => Effect.map(error(value), (json) => Option.map(json, (each) => scrubbed(each))),
    decodeSuccess: (json) => decodeSuccess(json),
    decodeError: (json) => Effect.flatMap(decodeError(json), (decoded) => asFailure(decoded))
  }
}

const allCodecs: ReadonlyMap<string, Codecs> = new Map(
  Array.map(ErasedRpc.procedures(ComfyRpcs), (procedure) => [procedure.tag, codecsOf(procedure)] as const)
)

// A call of a tag `ComfyRpcs` lacks, which the client's type allows none of.
const unknownProcedure = (procedure: string) =>
  Effect.die(new InvalidCassette({ problems: [`${procedure} is not a procedure of ComfyRpcs`] }))

const payloadField = (payload: Option.Option<Schema.Json>) =>
  Option.match(payload, { onNone: () => ({}), onSome: (json) => ({ payload: json }) })

// -----------------------------------------------------------------------------
// Recording
// -----------------------------------------------------------------------------

/**
 * What `layerRecord` has recorded: every call made so far, a call that has
 * not ended as `Stopped`.
 *
 * @since 0.0.4
 * @category services
 */
export class Recorder extends Context.Service<Recorder, { readonly cassette: Effect.Effect<Cassette> }>()(
  "effect-comfy/testing/Cassette/Recorder"
) {}

const endOf = (codecs: Codecs, exit: Exit.Exit<unknown, unknown>, at: number, discard: boolean): Effect.Effect<End> =>
  Exit.match(exit, {
    onSuccess: (value) =>
      codecs.stream || discard
        ? Effect.succeed(End.cases.Succeeded.make({ at }))
        : Effect.map(codecs.success(value), (json) =>
            End.cases.Succeeded.make({
              ...Option.match(json, { onNone: () => ({}), onSome: (each) => ({ value: each }) }),
              at
            })
          ),
    onFailure: (cause) =>
      Result.match(Cause.findError(cause), {
        onSuccess: (error) =>
          Effect.map(codecs.error(error), (json) => End.cases.Failed.make({ error: Option.getOrNull(json), at })),
        onFailure: () =>
          Result.match(Cause.findDefect(cause), {
            onSuccess: (defect) =>
              Effect.map(Effect.orDie(Schema.encodeUnknownEffect(Schema.Defect())(defect)), (json) =>
                End.cases.Died.make({ defect: json, at })
              ),
            // Interrupted.
            onFailure: () => Effect.succeed(End.cases.Stopped.make({}))
          })
      })
  })

const makeRecorder = Effect.gen(function* () {
  const call = ErasedRpc.erase<RpcGroup.Rpcs<typeof ComfyRpcs>, never>(yield* ComfyClient)
  const calls = yield* Ref.make<ReadonlyArray<Call>>([])
  const update = (index: number, f: (recorded: Call) => Call) =>
    Ref.update(calls, (all) => Option.getOrElse(Array.modify(all, index, f), () => all))
  // A call starts: it takes the next place in the cassette, and measures
  // its times from now.
  const start = (procedure: string, payload: Option.Option<Schema.Json>, stream: boolean) =>
    Effect.zipWith(
      Clock.monotonicTimeNanos,
      Ref.modify(calls, (all): readonly [number, ReadonlyArray<Call>] => [
        all.length,
        [
          ...all,
          {
            procedure,
            ...payloadField(payload),
            ...(stream ? { elements: [] } : {}),
            end: End.cases.Stopped.make({})
          }
        ]
      ]),
      (started, index) => ({
        index,
        since: Effect.map(Clock.monotonicTimeNanos, (now) => Number((now - started) / 1_000_000n))
      })
    )
  const record = (tag: string, payload: unknown, options?: ErasedRpc.CallOptions) => {
    const codecs = allCodecs.get(tag)
    if (codecs === undefined) {
      return unknownProcedure(tag)
    }
    const result = call(tag, payload, options)
    const opened = Effect.flatMap(codecs.payload(payload), (json) => start(tag, json, codecs.stream))
    const finish = (index: number, since: Effect.Effect<number>, exit: Exit.Exit<unknown, unknown>) =>
      Effect.flatMap(since, (at) =>
        Effect.flatMap(endOf(codecs, exit, at, options?.discard === true), (end) =>
          update(index, (recorded) => ({ ...recorded, end }))
        )
      )
    if (!Stream.isStream(result)) {
      return Effect.flatMap(opened, ({ index, since }) => Effect.onExit(result, (exit) => finish(index, since, exit)))
    }
    return Stream.unwrap(
      Effect.map(opened, ({ index, since }) =>
        result.pipe(
          Stream.tap((element) =>
            Effect.flatMap(Effect.all([codecs.success(element), since]), ([json, at]) =>
              update(index, (recorded) => ({
                ...recorded,
                elements: [...(recorded.elements ?? []), { value: Option.getOrNull(json), at }]
              }))
            )
          ),
          // Not `Stream.onExit`: a stream the caller stops reading exits
          // with success too. Such a call stays `Stopped`.
          Stream.onEnd(finish(index, since, Exit.void)),
          Stream.onError((cause) => finish(index, since, Exit.failCause(cause)))
        )
      )
    )
  }
  return {
    client: ErasedRpc.flatClient<ComfyProcedures>((tag, payload, options) => record(tag, payload, options)),
    recorder: Recorder.of({ cassette: Effect.map(Ref.get(calls), (all) => ({ calls: all })) })
  }
})

/**
 * A client that calls the `ComfyClient` it is given and records each call
 * and its answer, which `Recorder` gives as a cassette. Each use of this layer
 * is a recording of its own, so take the client and its `Recorder` from one.
 *
 * **Example** (Recording calls to a ComfyUI, here the fake one, and replaying them with none)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { Cassette, FakeComfy } from "effect-comfy/testing"
 *
 * const models = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return yield* comfy("ListModels", { folder: "checkpoints" })
 * })
 *
 * const recording = Effect.gen(function* () {
 *   yield* models
 *   const recorder = yield* Cassette.Recorder
 *   return yield* recorder.cassette
 * })
 * const cassette = await Effect.runPromise(
 *   Effect.provide(recording, Cassette.layerRecord.pipe(Layer.provide(FakeComfy.layerClient)))
 * )
 *
 * await Effect.runPromise(Effect.provide(models, Cassette.layerReplay(cassette))) // => ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layerRecord: Layer.Layer<ComfyClient | Recorder, never, ComfyClient> =
  // Fresh, or a recording of a second client would call the first one.
  Layer.fresh(
    Layer.effectContext(
      Effect.map(makeRecorder, ({ client, recorder }) =>
        Context.make(ComfyClient, client).pipe(Context.add(Recorder, recorder))
      )
    )
  )

/**
 * `layerRecord`, writing the cassette to `path` as the layer is released,
 * so after every call it served. The file is opened as the layer is built, so
 * a path that cannot be written, as in a folder that does not exist, is a
 * defect before the first call. What the file held stays until then.
 *
 * @since 0.0.4
 * @category layers
 */
export const layerRecordFile = (
  path: string
): Layer.Layer<ComfyClient | Recorder, never, ComfyClient | FileSystem.FileSystem> =>
  Layer.effectContext(
    Effect.gen(function* () {
      const { client, recorder } = yield* makeRecorder
      const fs = yield* FileSystem.FileSystem
      yield* Effect.orDie(fs.writeFileString(path, "", { flag: "a" }))
      yield* Effect.addFinalizer(() =>
        Effect.orDie(Effect.flatMap(recorder.cassette, (cassette) => writeWith(fs, path, cassette)))
      )
      return Context.make(ComfyClient, client).pipe(Context.add(Recorder, recorder))
    })
  )

// -----------------------------------------------------------------------------
// Replaying
// -----------------------------------------------------------------------------

/**
 * Whether a replay waits out the times a cassette recorded, before each
 * element and each end, on the `Clock`, so that a test moves them on with
 * `TestClock`. `false` unless the program calling the client provides
 * `true`: every answer then comes at once.
 *
 * @since 0.0.4
 * @category references
 */
export class RecordedDelays extends Context.Reference<boolean>("effect-comfy/testing/Cassette/RecordedDelays", {
  defaultValue: () => false
}) {}

/**
 * What `layerReplay` has not played yet: the calls of the cassette no call
 * has taken, in its order.
 *
 * @since 0.0.4
 * @category services
 */
export class Player extends Context.Service<Player, { readonly unplayed: Effect.Effect<ReadonlyArray<Call>> }>()(
  "effect-comfy/testing/Cassette/Player"
) {}

// How a recorded call ends, its value decoded by its procedure's schema:
// with its exit, or not at all. A call that discarded its answer was
// recorded with no value: only a call that discards it too can play it.
type Ending = Data.TaggedEnum<{
  Ends: { readonly exit: Exit.Exit<unknown, Failure>; readonly at: number }
  Discarded: { readonly at: number }
  Stopped: {}
}>

const Ending = Data.taggedEnum<Ending>()

// A recorded call, its values decoded by its procedure's schemas.
interface Playable {
  readonly recorded: Call
  readonly elements: ReadonlyArray<{ readonly value: unknown; readonly at: number }>
  readonly ending: Ending
}

const decodeDefect = Schema.decodeUnknownEffect(Schema.Defect())

const endingOf = (codecs: Codecs, end: End): Effect.Effect<Ending, Schema.SchemaError> =>
  End.match(end, {
    Succeeded: ({ at, value }): Effect.Effect<Ending, Schema.SchemaError> =>
      codecs.stream
        ? Effect.succeed(Ending.Ends({ exit: Exit.void, at }))
        : Effect.matchEffect(codecs.decodeSuccess(value), {
            onSuccess: (decoded) => Effect.succeed(Ending.Ends({ exit: Exit.succeed(decoded), at })),
            // A procedure that answers something, recorded without its answer.
            onFailure: (error) => (value === undefined ? Effect.succeed(Ending.Discarded({ at })) : Effect.fail(error))
          }),
    Failed: ({ at, error }) =>
      Effect.map(codecs.decodeError(error), (decoded) => Ending.Ends({ exit: Exit.fail(decoded), at })),
    Died: ({ at, defect }) =>
      Effect.map(decodeDefect(defect), (decoded) => Ending.Ends({ exit: Exit.die(decoded), at })),
    Stopped: () => Effect.succeed(Ending.Stopped())
  })

const playable = (recorded: Call, index: number): Effect.Effect<Playable, string> => {
  const where = `calls[${index}] (${recorded.procedure})`
  const codecs = allCodecs.get(recorded.procedure)
  if (codecs === undefined) {
    return Effect.fail(`${where}: ComfyRpcs has no such procedure`)
  }
  return Effect.mapBoth(
    Effect.all([
      Effect.forEach(recorded.elements ?? [], (element) =>
        Effect.map(codecs.decodeSuccess(element.value), (value) => ({ value, at: element.at }))
      ),
      endingOf(codecs, recorded.end)
    ]),
    {
      onSuccess: ([elements, ending]) => ({ recorded, elements, ending }),
      onFailure: (error) => `${where}: ${error.message}`
    }
  )
}

const pause = (delays: boolean, from: number, to: number) =>
  delays && to > from ? Effect.sleep(Duration.millis(to - from)) : Effect.void

// How a replayed call ends: as it was recorded to, after the time it took
// when delays count.
const play = (ending: Ending, from: number, delays: boolean, discard: boolean): Effect.Effect<unknown, Failure> =>
  Ending.$match(ending, {
    Stopped: () => Effect.never,
    Discarded: ({ at }) =>
      discard
        ? pause(delays, from, at)
        : Effect.die(
            new InvalidCassette({ problems: ["The call was recorded without its answer, as a call that discards it"] })
          ),
    Ends: ({ at, exit }) => Effect.andThen(pause(delays, from, at), discard ? Effect.asVoid(exit) : exit)
  })

const makePlayer = Effect.fnUntraced(function* (cassette: Cassette) {
  const results = yield* Effect.forEach(cassette.calls, (recorded, index) => Effect.result(playable(recorded, index)))
  const [playables, problems] = Array.partition(results, (result) => result)
  if (Array.isReadonlyArrayNonEmpty(problems)) {
    return yield* new InvalidCassette({ problems })
  }
  const unplayed = yield* Ref.make<ReadonlyArray<Playable>>(playables)
  // The first unplayed call of the procedure with the same payload, which no
  // later call can take.
  const take = (procedure: string, payload: Option.Option<Schema.Json>) =>
    Effect.flatMap(
      Ref.modify(unplayed, (all): readonly [Result.Result<Playable, number>, ReadonlyArray<Playable>] =>
        Option.match(
          Array.findFirst(all, (each, index) =>
            each.recorded.procedure === procedure &&
            Equal.equals(Option.fromUndefinedOr(each.recorded.payload), payload)
              ? Option.some([each, index] as const)
              : Option.none()
          ),
          {
            onNone: () => [
              Result.fail(Array.length(Array.filter(all, (each) => each.recorded.procedure === procedure))),
              all
            ],
            onSome: ([each, index]) => [Result.succeed(each), Array.remove(all, index)]
          }
        )
      ),
      (found) =>
        Result.match(found, {
          onSuccess: (each) => Effect.succeed(each),
          onFailure: (count) => Effect.die(new NoRecording({ procedure, ...payloadField(payload), unplayed: count }))
        })
    )
  const replay = (tag: string, payload: unknown, options?: ErasedRpc.CallOptions) => {
    const codecs = allCodecs.get(tag)
    if (codecs === undefined) {
      return unknownProcedure(tag)
    }
    const taken = Effect.all([
      Effect.flatMap(codecs.payload(payload), (json) => take(tag, json)),
      Effect.service(RecordedDelays)
    ])
    if (!codecs.stream) {
      return Effect.flatMap(taken, ([played, delays]) => play(played.ending, 0, delays, options?.discard === true))
    }
    return Stream.unwrap(
      Effect.map(taken, ([played, delays]) => {
        const last = Option.match(Array.last(played.elements), { onNone: () => 0, onSome: (element) => element.at })
        return Stream.concat(
          Stream.mapEffect(
            Stream.fromIterable(Array.zip(played.elements, [{ at: 0 }, ...played.elements])),
            ([element, before]) => Effect.as(pause(delays, before.at, element.at), element.value)
          ),
          Stream.fromEffectDrain(play(played.ending, last, delays, false))
        )
      })
    )
  }
  return {
    client: ErasedRpc.flatClient<ComfyProcedures>((tag, payload, options) => replay(tag, payload, options)),
    player: Player.of({ unplayed: Effect.map(Ref.get(unplayed), (all) => Array.map(all, (each) => each.recorded)) })
  }
})

/**
 * A client that answers from `cassette`, with no ComfyUI: each call plays
 * the first call of the cassette not played yet with its procedure and
 * payload (as JSON, without the keys a cassette never holds), and gives
 * back its value, its error or the defect it died with, or its stream's
 * elements and how it ended. A call it has none for dies with `NoRecording`;
 * a call recorded as `Stopped` never ends. Building it fails with
 * `InvalidCassette` when a recorded value is not one its procedure's schema
 * takes.
 *
 * @since 0.0.4
 * @category layers
 */
export const layerReplay = (cassette: Cassette): Layer.Layer<ComfyClient | Player, InvalidCassette> =>
  Layer.effectContext(
    Effect.map(makePlayer(cassette), ({ client, player }) =>
      Context.make(ComfyClient, client).pipe(Context.add(Player, player))
    )
  )

/**
 * `layerReplay` of the cassette in the file at `path`, as `read` reads it.
 *
 * @since 0.0.4
 * @category layers
 */
export const layerReplayFile = (
  path: string
): Layer.Layer<ComfyClient | Player, InvalidCassette | PlatformError.PlatformError, FileSystem.FileSystem> =>
  Layer.unwrap(Effect.map(read(path), (cassette) => layerReplay(cassette)))
