/**
 * `Cassette`: calls recorded against the fake ComfyUI, then replayed with no
 * server, their values, errors, stream elements and bytes the same; what a
 * replay does with a call it has no recording of, with times, and with a
 * cassette it cannot play; and cassettes kept in files.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, it, layer } from "@effect/vitest"
import {
  Array,
  Clock,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Formatter,
  Layer,
  Option,
  Path,
  PlatformError,
  Queue,
  Ref,
  Result,
  Schema,
  Stream,
  String
} from "effect"
import { Base64 } from "effect/encoding"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../src/index.ts"
import { Cassette, FakeComfy, Samples } from "../../src/testing/index.ts"

const photo = new Uint8Array([...FakeComfy.imageBytes, 0, 1, 2, 255])

// What a program sees of a ComfyUI: values, errors, a stream's elements, bytes.
const program = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const stats = yield* comfy("GetSystemStats")
  const models = yield* comfy("ListModels", { folder: "checkpoints" })
  const missing = yield* Effect.flip(comfy("ListModels", { folder: "nope" }))
  const refused = yield* Effect.flip(comfy("QueuePrompt", { workflow: { "1": { class_type: "BadNode", inputs: {} } } }))
  const events = yield* Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
  const uploaded = yield* comfy("UploadImage", { image: photo, filename: "photo.png" })
  const back = yield* comfy("GetImage", uploaded)
  return { stats, models, missing, refused, events, uploaded, back }
})

const recorder = Effect.gen(function* () {
  const recording = yield* Cassette.Recorder
  return yield* recording.cassette
})

// `effect` with what `services` builds, released once it ends.
const within = <A, E, R, ROut, E2, RIn>(effect: Effect.Effect<A, E, R>, services: Layer.Layer<ROut, E2, RIn>) =>
  Effect.scoped(Effect.flatMap(Layer.build(services), (context) => Effect.provideContext(effect, context)))

// `effect` run against the fake, and the cassette of its calls.
const recorded = <A, E>(effect: Effect.Effect<A, E, ComfyClient.ComfyClient>) =>
  within(Effect.all([effect, recorder]), Cassette.layerRecord.pipe(Layer.provide(FakeComfy.layerClient)))

const replayed = <A, E>(effect: Effect.Effect<A, E, ComfyClient.ComfyClient>, cassette: Cassette.Cassette) =>
  within(effect, Cassette.layerReplay(cassette))

const unplayed = Effect.gen(function* () {
  const player = yield* Cassette.Player
  return yield* player.unplayed
})

const isNoRecording = Schema.is(Cassette.NoRecording)
const isInvalidCassette = Schema.is(Cassette.InvalidCassette)

const noRecordingOf = <A, E>(exit: Exit.Exit<A, E>): Cassette.NoRecording | undefined =>
  Result.match(Exit.findDefect(exit), {
    onSuccess: (defect) => (isNoRecording(defect) ? defect : undefined),
    onFailure: () => undefined
  })

const endsOf = (cassette: Cassette.Cassette) =>
  Array.map(cassette.calls, ({ end: { _tag: tag }, procedure }) => [procedure, tag])

const valueOf = (call: Cassette.Call | undefined) =>
  call !== undefined && Cassette.End.guards.Succeeded(call.end) ? call.end.value : undefined

const models = (folder: string) => Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("ListModels", { folder }))

const queue = (payload: { readonly workflow: typeof Samples.txt2img; readonly front: boolean }) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("QueuePrompt", payload))

const run = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
  Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
)

it.effect("replays every answer it recorded, with no server", () =>
  Effect.gen(function* () {
    const [seen, cassette] = yield* recorded(program)
    assert.instanceOf(seen.missing, ComfyError.ComfyRequestError)
    assert.instanceOf(seen.refused, ComfyError.PromptValidationError)
    assert.deepStrictEqual(seen.back, photo)

    const [again, left] = yield* within(Effect.all([program, unplayed]), Cassette.layerReplay(cassette))
    assert.deepStrictEqual(again, seen)
    assert.deepStrictEqual(left, [])
  })
)

it.effect("records each call in the order it started, with its payload, elements and end", () =>
  Effect.gen(function* () {
    const [seen, cassette] = yield* recorded(program)
    assert.deepStrictEqual(endsOf(cassette), [
      ["GetSystemStats", "Succeeded"],
      ["ListModels", "Succeeded"],
      ["ListModels", "Failed"],
      ["QueuePrompt", "Failed"],
      ["Run", "Succeeded"],
      ["UploadImage", "Succeeded"],
      ["GetImage", "Succeeded"]
    ])
    const [stats, checkpoints, missing, , events, upload, image] = cassette.calls
    // A call with no payload records none.
    assert.isFalse(stats !== undefined && "payload" in stats)
    assert.deepStrictEqual(checkpoints?.payload, { folder: "checkpoints" })
    assert.deepStrictEqual(valueOf(checkpoints), ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"])
    assert.isTrue(
      missing !== undefined &&
        Cassette.End.guards.Failed(missing.end) &&
        String.includes(Formatter.formatJson(missing.end.error), '"ComfyRequestError"')
    )
    assert.strictEqual(events?.elements?.length, seen.events.length)
    // Bytes are base64 text in a cassette.
    assert.deepStrictEqual(upload?.payload, { image: Base64.encode(photo), filename: "photo.png" })
    assert.strictEqual(valueOf(image), Base64.encode(photo))
  })
)

it.effect("plays calls with the same payload in the order they were recorded", () =>
  Effect.gen(function* () {
    const queues = Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const before = yield* comfy("GetQueue")
      yield* comfy("QueuePrompt", { workflow: { "1": { class_type: "Waits", inputs: {} } } })
      const after = yield* comfy("GetQueue")
      return [before.pending.length, after.pending.length]
    })
    const [seen, cassette] = yield* recorded(queues)
    assert.deepStrictEqual(seen, [0, 1])
    assert.deepStrictEqual(yield* replayed(queues, cassette), [0, 1])
  })
)

it.effect("matches a payload as JSON, whatever the order of its keys", () =>
  Effect.gen(function* () {
    const [queued, cassette] = yield* recorded(queue({ workflow: Samples.txt2img, front: true }))
    assert.deepStrictEqual(yield* replayed(queue({ front: true, workflow: Samples.txt2img }), cassette), queued)
  })
)

it.effect("dies with NoRecording for a call it has no recording of", () =>
  Effect.gen(function* () {
    const [, cassette] = yield* recorded(models("checkpoints"))

    const other = noRecordingOf(yield* Effect.exit(replayed(models("loras"), cassette)))
    assert.deepStrictEqual(
      { procedure: other?.procedure, payload: other?.payload, unplayed: other?.unplayed },
      { procedure: "ListModels", payload: { folder: "loras" }, unplayed: 1 }
    )
    assert.strictEqual(
      other?.message,
      'The cassette has no ListModels call to play with the payload {"folder":"loras"}; 1 call of ListModels with other payloads is unplayed.'
    )

    // Each recorded call plays once.
    const twice = yield* Effect.exit(replayed(Effect.andThen(models("checkpoints"), models("checkpoints")), cassette))
    assert.strictEqual(noRecordingOf(twice)?.unplayed, 0)

    const stats = Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats"))
    const none = noRecordingOf(yield* Effect.exit(replayed(stats, { calls: [] })))
    assert.strictEqual(
      none?.message,
      "The cassette has no GetSystemStats call to play with the payload null; 0 calls of GetSystemStats with other payloads are unplayed."
    )
    assert.isFalse(none !== undefined && "payload" in none)
  })
)

it.effect("never writes the partner nodes' key and token, and plays a call that sends them", () =>
  Effect.gen(function* () {
    const withSecrets = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
      comfy("QueuePrompt", {
        workflow: Samples.txt2img,
        extraData: { api_key_comfy_org: "key-7f3a91", auth_token_comfy_org: "token-7f3a91", extra_pnginfo: { a: 1 } }
      })
    )
    const [queued, cassette] = yield* recorded(withSecrets)
    assert.isFalse(String.includes(Formatter.formatJson(cassette), "7f3a91"))
    assert.deepStrictEqual<unknown>(cassette.calls[0]?.payload, {
      workflow: Samples.txt2img,
      extraData: { extra_pnginfo: { a: 1 } }
    })
    assert.deepStrictEqual(yield* replayed(withSecrets, cassette), queued)
  })
)

const queued = (extraData?: Readonly<Record<string, string>>) =>
  Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
    comfy("QueuePrompt", { workflow: Samples.txt2img, ...(extraData === undefined ? {} : { extraData }) })
  )

it.effect("plays a call that sent only the key and token for one that sends neither", () =>
  Effect.gen(function* () {
    const [seen, cassette] = yield* recorded(queued({ api_key_comfy_org: "key-7f3a91" }))
    assert.deepStrictEqual<unknown>(cassette.calls[0]?.payload, { workflow: Samples.txt2img })
    assert.deepStrictEqual(yield* replayed(queued(), cassette), seen)
  })
)

it.effect("keeps no traceback lines and no key from an answer", () =>
  Effect.gen(function* () {
    const promptId = ComfySchema.PromptId.make("0b9f4a5e-6c1d-4e2f-8a3b-5c6d7e8f9a0b")
    const failing = Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const error = yield* Effect.flip(
        ComfySchema.outputsOf(comfy("Run", { workflow: { "1": { class_type: "Boom", inputs: {} } }, promptId }))
      )
      return { error, job: yield* comfy("GetJob", { promptId }) }
    })
    const [seen, cassette] = yield* within(
      Effect.all([failing, recorder]),
      Cassette.layerRecord.pipe(
        Layer.provide(
          FakeComfy.layerClientWith({
            onPrompt: () =>
              Effect.succeed(
                FakeComfy.Outcome.cases.Fail.make({
                  nodeId: "1",
                  exceptionType: "ValueError",
                  message: "boom",
                  traceback: ['  File "/home/me/ComfyUI/nodes.py", line 1\n'],
                  outputs: {}
                })
              )
          })
        )
      )
    )
    assert.isTrue(String.includes(Formatter.formatJson(seen), "/home/me"))
    assert.isFalse(String.includes(Formatter.formatJson(cassette), "/home/me"))
    const again = yield* replayed(failing, cassette)
    assert.instanceOf(again.error, ComfyError.RunFailed)
    assert.strictEqual(again.error.message, seen.error.message)
    assert.isFalse(String.includes(Formatter.formatJson(again), "traceback"))
  })
)

it.effect("measures a call's time on the monotonic clock, whatever the wall clock does", () =>
  Effect.gen(function* () {
    const clock = yield* Clock.Clock
    const ticks = yield* Ref.make(0n)
    // A wall clock that never moves, and a monotonic one 5 ms further each time it is read.
    const stepping: Clock.Clock = {
      currentTimeMillisUnsafe: () => 0,
      currentTimeMillis: Effect.succeed(0),
      currentTimeNanosUnsafe: () => 0n,
      currentTimeNanos: Effect.succeed(0n),
      monotonicTimeNanosUnsafe: () => clock.monotonicTimeNanosUnsafe(),
      monotonicTimeNanos: Ref.updateAndGet(ticks, (now) => now + 5_000_000n),
      sleep: (duration) => clock.sleep(duration)
    }
    const [, cassette] = yield* recorded(Effect.provideService(models("checkpoints"), Clock.Clock, stepping))
    const end = cassette.calls[0]?.end
    assert.isTrue(end !== undefined && Cassette.End.guards.Succeeded(end) && end.at >= 5)
  })
)

it.effect("hands a stream over as a queue when asked", () =>
  Effect.gen(function* () {
    const asQueue = Effect.scoped(
      Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        Effect.flatMap(comfy("Run", { workflow: Samples.txt2img }, { asQueue: true }), (events) =>
          Queue.collect(events)
        )
      )
    )
    const [events, cassette] = yield* recorded(asQueue)
    assert.isTrue(Option.exists(Array.last(events), (event) => ComfySchema.RunEvent.guards.Succeeded(event)))
    assert.deepStrictEqual(yield* replayed(asQueue, cassette), events)
  })
)

it.effect("replays a stream's failure after its elements", () =>
  Effect.gen(function* () {
    const failing = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
      Effect.flip(Stream.runCollect(comfy("Run", { workflow: { "1": { class_type: "Fails", inputs: {} } } })))
    )
    const [error, cassette] = yield* recorded(failing)
    assert.instanceOf(error, ComfyError.RunFailed)
    assert.deepStrictEqual(endsOf(cassette), [["Run", "Failed"]])
    assert.isAbove(cassette.calls[0]?.elements?.length ?? 0, 0)
    assert.deepStrictEqual(yield* replayed(failing, cassette), error)
  })
)

it.effect("records a stream the caller stopped reading as Stopped, which never ends on replay", () =>
  Effect.gen(function* () {
    const firstTwo = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
      Stream.runCollect(Stream.take(comfy("Run", { workflow: Samples.txt2img }), 2))
    )
    const [events, cassette] = yield* recorded(firstTwo)
    assert.strictEqual(events.length, 2)
    assert.deepStrictEqual(endsOf(cassette), [["Run", "Stopped"]])
    assert.deepStrictEqual(yield* replayed(firstTwo, cassette), events)

    const waiting = yield* Effect.forkChild(Effect.timeoutOption(replayed(run, cassette), "1 hour"))
    yield* TestClock.adjust("1 hour")
    assert.isTrue(Option.isNone(yield* Fiber.join(waiting)))
  })
)

it.effect("waits out the recorded times only when RecordedDelays is true", () =>
  Effect.gen(function* () {
    const [, recordedCassette] = yield* recorded(run)
    // The elements a second apart, and the end a second after the last.
    const cassette: Cassette.Cassette = {
      calls: Array.map(recordedCassette.calls, (call) => {
        const elements = Array.map(call.elements ?? [], (element, index) => ({ ...element, at: index * 1000 }))
        return { ...call, elements, end: Cassette.End.cases.Succeeded.make({ at: elements.length * 1000 }) }
      })
    }
    const count = cassette.calls[0]?.elements?.length ?? 0
    assert.isAbove(count, 3)

    assert.strictEqual((yield* replayed(run, cassette)).length, count)

    const seen = yield* Ref.make(0)
    const counting = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
      Stream.runForEach(comfy("Run", { workflow: Samples.txt2img }), () => Ref.update(seen, (n) => n + 1))
    )
    const timed = yield* Effect.forkChild(
      replayed(counting, cassette).pipe(Effect.provideService(Cassette.RecordedDelays, true))
    )
    yield* TestClock.adjust("1 second")
    assert.strictEqual(yield* Ref.get(seen), 2)
    yield* TestClock.adjust(`${count - 2} seconds`)
    assert.strictEqual(yield* Ref.get(seen), count)
    assert.isUndefined(timed.pollUnsafe())
    yield* TestClock.adjust("1 second")
    yield* Fiber.join(timed)
  })
)

it.effect("waits out a unary call's recorded time", () =>
  Effect.gen(function* () {
    const [, recordedCassette] = yield* recorded(models("checkpoints"))
    const cassette: Cassette.Cassette = {
      calls: Array.map(recordedCassette.calls, (call) => ({
        ...call,
        end: Cassette.End.cases.Succeeded.make({ value: valueOf(call) ?? null, at: 5000 })
      }))
    }
    const timed = yield* Effect.forkChild(
      replayed(models("checkpoints"), cassette).pipe(Effect.provideService(Cassette.RecordedDelays, true))
    )
    yield* TestClock.adjust("4 seconds")
    assert.isUndefined(timed.pollUnsafe())
    yield* TestClock.adjust("1 second")
    assert.deepStrictEqual(yield* Fiber.join(timed), ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"])
  })
)

it.effect("records a call that discards its answer without it, which only such a call plays", () =>
  Effect.gen(function* () {
    const discarding = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
      comfy("ListModels", { folder: "checkpoints" }, { discard: true })
    )
    const [, cassette] = yield* recorded(discarding)
    assert.isFalse(cassette.calls[0] !== undefined && "value" in cassette.calls[0].end)
    yield* replayed(discarding, cassette)

    const exit = yield* Effect.exit(replayed(models("checkpoints"), cassette))
    assert.isTrue(
      Result.match(Exit.findDefect(exit), {
        onSuccess: (defect) => isInvalidCassette(defect),
        onFailure: () => false
      })
    )
  })
)

it.effect("records a procedure that answers nothing with null, and replays it", () =>
  Effect.gen(function* () {
    const clear = Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("ClearQueue"))
    const [, cassette] = yield* recorded(clear)
    assert.deepStrictEqual(cassette.calls, [
      { procedure: "ClearQueue", end: Cassette.End.cases.Succeeded.make({ value: null, at: 0 }) }
    ])
    assert.isUndefined(yield* replayed(clear, cassette))
  })
)

it.effect("replays a defect a call died with", () =>
  Effect.gen(function* () {
    const exit = yield* Effect.exit(
      replayed(models("checkpoints"), {
        calls: [
          {
            procedure: "ListModels",
            payload: { folder: "checkpoints" },
            end: Cassette.End.cases.Died.make({ defect: { name: "Error", message: "boom" }, at: 0 })
          }
        ]
      })
    )
    const defect = Result.getOrUndefined(Exit.findDefect(exit))
    assert.instanceOf(defect, Error)
    assert.strictEqual(defect.message, "boom")
  })
)

it.effect("refuses a cassette with a procedure ComfyRpcs lacks or a value its schema does not take", () =>
  Effect.gen(function* () {
    const refused = yield* Effect.flip(
      Layer.build(
        Cassette.layerReplay({
          calls: [
            { procedure: "Nope", end: Cassette.End.cases.Stopped.make({}) },
            {
              procedure: "ListModels",
              payload: { folder: "x" },
              end: Cassette.End.cases.Succeeded.make({ value: 5, at: 0 })
            }
          ]
        })
      )
    )
    assert.instanceOf(refused, Cassette.InvalidCassette)
    assert.strictEqual(refused.problems.length, 2)
    assert.strictEqual(refused.problems[0], "calls[0] (Nope): ComfyRpcs has no such procedure")
    assert.isTrue(String.startsWith(refused.problems[1] ?? "", "calls[1] (ListModels): "))
  }).pipe(Effect.scoped)
)

layer(NodeServices.layer)("Cassette files", (platform) => {
  platform.effect("writes a cassette as JSON as its layer is released, reads it back and replays it", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const file = path.join(yield* fs.makeTempDirectoryScoped(), "calls.json")
      const [seen, cassette] = yield* within(
        Effect.all([program, recorder]),
        Cassette.layerRecordFile(file).pipe(Layer.provide(FakeComfy.layerClient))
      )
      assert.deepStrictEqual(yield* Cassette.read(file), cassette)
      assert.isTrue(String.startsWith(yield* fs.readFileString(file), '{\n  "calls": [\n'))
      assert.deepStrictEqual(yield* within(program, Cassette.layerReplayFile(file)), seen)

      const copy = path.join(path.dirname(file), "copy.json")
      yield* Cassette.write(copy, cassette)
      assert.deepStrictEqual(yield* Cassette.read(copy), cassette)
    }).pipe(Effect.scoped)
  )

  platform.effect("dies before the first call when the recording has nowhere to go", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const file = path.join(yield* fs.makeTempDirectoryScoped(), "missing", "calls.json")
      const recording = Cassette.layerRecordFile(file).pipe(Layer.provideMerge(FakeComfy.layerClient))
      const exit = yield* Effect.exit(Layer.build(recording))
      assert.isTrue(Exit.hasDies(exit))
    })
  )

  platform.effect("leaves an earlier recording as it is until the new one is over", () =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const fs = yield* FileSystem.FileSystem
      const file = path.join(yield* fs.makeTempDirectoryScoped(), "calls.json")
      yield* Cassette.write(file, { calls: [] })
      const before = yield* fs.readFileString(file)
      const during = yield* within(
        Effect.andThen(program, fs.readFileString(file)),
        Cassette.layerRecordFile(file).pipe(Layer.provide(FakeComfy.layerClient))
      )
      assert.strictEqual(during, before)
      assert.notStrictEqual(yield* fs.readFileString(file), before)
    })
  )

  platform.effect("fails with InvalidCassette for a file that holds none", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const directory = yield* fs.makeTempDirectoryScoped()
      const file = path.join(directory, "calls.json")
      yield* fs.writeFileString(file, '{ "calls": [{ "procedure": "ListModels" }] }')
      const error = yield* Effect.flip(Cassette.read(file))
      assert.instanceOf(error, Cassette.InvalidCassette)
      assert.isTrue(String.startsWith(error.message, `${file}: `))

      yield* fs.writeFileString(file, "not json")
      assert.instanceOf(yield* Effect.flip(Cassette.read(file)), Cassette.InvalidCassette)

      const missing = yield* Effect.flip(Cassette.read(path.join(directory, "missing.json")))
      assert.instanceOf(missing, PlatformError.PlatformError)
    }).pipe(Effect.scoped)
  )
})
