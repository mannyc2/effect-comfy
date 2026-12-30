/** When `RunRecorder.record` writes, whose run it writes down, and what it does when it cannot. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Clock,
  Context,
  DateTime,
  Deferred,
  type Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  MutableRef,
  Option,
  Path,
  Queue,
  Ref,
  Stream,
  String
} from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, ComfyRouter } from "../../src/pool/index.ts"
import { RunRecord, RunRecorder, RunRecords } from "../../src/records/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"
import { answering } from "../network.ts"
import { promptId } from "../reported.ts"
import {
  asTimePasses,
  buildNew,
  endOf,
  files,
  Folder,
  full,
  layerIn,
  newest,
  provideNew,
  recordOf,
  recordWhen
} from "./recording.ts"

const { RunEvent } = ComfySchema

const queued = RunEvent.cases.Queued.make({ promptId, queueNumber: 7 })
const started = RunEvent.cases.Started.make({ promptId })
const inSampler = [
  RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
  RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 4, max: 20 })
]
const succeeded = RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
const failing = new ComfyError.RunFailed({ promptId, message: "a node failed" })
const unanswered = new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })

/** These events, and then nothing more for as long as anyone waits. */
const thenNothing = (events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Stream.concat(Stream.fromIterable(events), Stream.never)

/** What `run` gives once the test opens the `gate`. */
const behind = <A, E>(gate: Deferred.Deferred<void>, run: Stream.Stream<A, E>) =>
  Stream.concat(Stream.drain(Stream.fromEffect(Deferred.await(gate))), run)

/** Records `run` for as long as `test` takes. */
const whileRecorded = <A, E, R>(
  run: Stream.Stream<ComfySchema.RunEvent>,
  test: Effect.Effect<A, E, R>,
  options: RunRecorder.Options = {}
) =>
  Effect.gen(function* () {
    const following = yield* Effect.forkChild(Stream.runDrain(RunRecorder.record(run, options)))
    const result = yield* test
    yield* Fiber.interrupt(following)
    return result
  })

/** The records of the test's folder, and in `written` each that was written, once the disk is done with it. */
const watched = Effect.gen(function* () {
  const records = yield* RunRecords.RunRecords
  const written = yield* Queue.unbounded<RunRecord.RunRecord>()
  const Watched = Layer.succeed(RunRecords.RunRecords, {
    ...records,
    save: (record) => Effect.andThen(records.save(record), Queue.offer(written, record))
  })
  return { Watched, written }
})

const isQueued = (record: RunRecord.RunRecord) => record.promptId !== undefined
const isSampling = ({ nodes }: RunRecord.RunRecord) => nodes["3"] !== undefined
const isOver = ({ outcome }: RunRecord.RunRecord) => outcome !== undefined

/** How long after the start of its run a record was written. */
const sinceStart = ({ startedAt, writtenAt }: RunRecord.RunRecord) =>
  DateTime.toEpochMillis(writtenAt) - DateTime.toEpochMillis(startedAt)

layer(Folder, { buildPerTest: true })("a record", (it) => {
  it.effect("is written before anything is known of the prompt", () =>
    Effect.gen(function* () {
      const record = yield* whileRecorded(
        Stream.never,
        recordWhen(() => true)
      )
      assert.deepStrictEqual([record.promptId, record.queued, record.outcome], [undefined, undefined, undefined])
    })
  )

  it.effect("has the id that the program chose, though ComfyUI never answers", () =>
    Effect.gen(function* () {
      const options = { promptId }
      const waiting = yield* whileRecorded(
        Stream.never,
        recordWhen(() => true),
        options
      )
      const record = yield* recordOf(Stream.fail(unanswered), options)
      assert.deepStrictEqual([waiting.promptId, record.promptId, record.queued], [promptId, promptId, undefined])
      assert.deepStrictEqual(record.outcome, { _tag: "Broken", error: "ComfyUnreachable" })
    })
  )

  it.effect("is named by when its run started, and told apart from another of that moment", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.makeUnsafe("2026-03-14T15:09:26.535Z")))
      const run = Stream.runDrain(RunRecorder.record(Stream.empty, {}))
      yield* Effect.all([run, run], { concurrency: 2 })
      const listed = yield* (yield* RunRecords.RunRecords).recent(10)
      assert.lengthOf(listed, 2)
      for (const { id } of listed) {
        assert.match(id, /^20260314-150926535-[0-9a-f]{6}$/)
      }
    })
  )

  // For a program that is killed right after.
  it.effect.each<
    readonly [what: string, event: ComfySchema.RunEvent, isWritten: (record: RunRecord.RunRecord) => boolean]
  >([
    ["is queued", queued, isQueued],
    ["has succeeded", succeeded, isOver]
  ])("is written at once when the prompt %s", ([, event, isWritten]) =>
    Effect.gen(function* () {
      const gate = yield* Deferred.make<void>()
      const run = behind(gate, thenNothing([event]))
      const written = Effect.gen(function* () {
        assert.isFalse(isWritten(yield* recordWhen(() => true)))
        yield* Deferred.succeed(gate, undefined)
        // The test's clock stands still.
        return yield* recordWhen((record) => isWritten(record))
      })
      assert.strictEqual((yield* whileRecorded(run, written)).promptId, promptId)
    })
  )

  it.effect("shows within about a second how far the run got", () =>
    Effect.gen(function* () {
      const { Watched, written } = yield* watched
      const writtenWhen = (isReady: (record: RunRecord.RunRecord) => boolean) =>
        asTimePasses(Effect.repeat(Queue.take(written), { until: (record) => isReady(record) }))
      const gate = yield* Deferred.make<void>()
      const run = Stream.concat(Stream.make(queued, started), behind(gate, thenNothing(inSampler)))
      const later = Effect.gen(function* () {
        // Nothing has happened for some time.
        yield* writtenWhen((record) => sinceStart(record) >= RunRecord.heartbeatMs)
        yield* Deferred.succeed(gate, undefined)
        return yield* writtenWhen((record) => isSampling(record))
      })
      const record = yield* provideNew(whileRecorded(run, later), Watched)
      assert.deepInclude(record.nodes["3"], { ms: 0, turns: 1, steps: 4, bar: { value: 4, max: 20 } })
      // By the times in the record: the test's clock runs on while the disk works.
      assert.isAtMost(sinceStart(record) - (record.lastEvent ?? 0), 1_500)
    })
  )

  it.effect("is written every few seconds while nothing happens, and tells that the run is lost once it is not", () =>
    Effect.gen(function* () {
      const { Watched, written } = yield* watched
      const later = Effect.gen(function* () {
        // One as the run starts and one as it is queued, for which the test's clock stands still.
        yield* Queue.takeN(written, 2)
        return yield* asTimePasses(Queue.take(written))
      })
      const silent = yield* provideNew(whileRecorded(thenNothing([queued]), later), Watched)
      assert.isAtLeast(sinceStart(silent), RunRecord.heartbeatMs)
      assert.isAtMost(sinceStart(silent), 2 * RunRecord.heartbeatMs)
      assert.strictEqual(silent.lastEvent, 0)
      const statusAfter = (seconds: number) => RunRecord.statusOf(silent, DateTime.add(silent.writtenAt, { seconds }))
      // What a killed program leaves is the same record.
      assert.deepStrictEqual([statusAfter(10), statusAfter(60)], ["running", "lost"])
    })
  )

  it.effect("has its workflow hidden once, however often it is written", () =>
    Effect.gen(function* () {
      const records = yield* RunRecords.RunRecords
      const marks = yield* Ref.make(0)
      const Counting = Layer.succeed(RunRecords.RunRecords, {
        ...records,
        marker: Effect.map(records.marker, ({ id, mark }) => ({
          id,
          mark: (text: string) =>
            Effect.andThen(
              Ref.update(marks, (count) => count + 1),
              mark(text)
            )
        }))
      })
      const test = whileRecorded(
        thenNothing([queued]),
        asTimePasses(recordWhen((record) => sinceStart(record) >= RunRecord.heartbeatMs)),
        { workflow: { "6": { class_type: "CLIPTextEncode", inputs: { text: "a cat" } } } }
      )
      assert.isTrue(RunRecord.isHidden((yield* provideNew(test, Counting)).workflow?.["6"]?.inputs.text))
      assert.strictEqual(yield* Ref.get(marks), 1)
    })
  )

  it.effect("ends the node that ran when whoever followed the run stopped", () =>
    Effect.gen(function* () {
      yield* whileRecorded(thenNothing([queued, started, ...inSampler]), TestClock.adjust("3 seconds"))
      const { ended, lastEvent, nodes, outcome, turns } = yield* newest
      assert.deepStrictEqual(outcome, { _tag: "Stopped" })
      assert.deepStrictEqual([ended, lastEvent], [3_000, 0])
      assert.deepStrictEqual(turns, [{ node: "3", start: 0, end: 3_000 }])
      assert.isUndefined(nodes["3"]?.since)
    })
  )

  it.effect.each<readonly [status: RunRecord.Status, seen: number]>([
    ["stopped", 2],
    ["succeeded", 3]
  ])("is of a run that %s when only the first %i events are read", ([status, seen]) =>
    Effect.gen(function* () {
      const events = Stream.make(queued, started, succeeded)
      yield* Stream.runDrain(Stream.take(RunRecorder.record(events, {}), seen))
      assert.strictEqual(endOf(yield* newest), status)
    })
  )

  it.effect("is of a run that succeeded, though who read its events then failed", () =>
    Effect.gen(function* () {
      const events = RunRecorder.record(Stream.make(queued, started, succeeded), {})
      const reading = Stream.runForEach(events, (event) =>
        RunEvent.guards.Succeeded(event) ? Effect.fail("cannot save the files") : Effect.void
      )
      assert.strictEqual(yield* Effect.flip(reading), "cannot save the files")
      assert.strictEqual(endOf(yield* newest), "succeeded")
    })
  )
})

const Fake = FakeComfy.layerClientWith({ features: { ...FakeComfy.serverFeatures, server_boot_id: "b007" } })
const workflow = Samples.txt2img

layer(Layer.merge(Folder, Fake), { buildPerTest: true })("a run through a client", (it) => {
  it.effect("is recorded with the ComfyUI that ran it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { devices, system } = yield* comfy("GetSystemStats")
      const url = "http://127.0.0.1:8188"
      const record = yield* recordOf(comfy("Run", { workflow }), { workflow, comfy, url, backend: "gpu-1" })
      assert.strictEqual(endOf(record), "succeeded")
      assert.isNotEmpty(devices)
      assert.deepStrictEqual(record.server, {
        url,
        backend: "gpu-1",
        comfyui: system.comfyui_version,
        pytorch: system.pytorch_version,
        python: system.python_version,
        os: system.os,
        devices: Array.map(devices, ({ name, vram_total: vramTotal }) => ({ name, vramTotal })),
        bootId: "b007"
      })
    }).pipe(Effect.scoped)
  )

  it.effect("is not recorded unless it is passed through `record`", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* Stream.runDrain(comfy("Run", { workflow }))
      assert.deepStrictEqual(yield* files, [])
    }).pipe(Effect.scoped)
  )

  it.effect.each<readonly [name: string, answers: Duration.Input, waits: Duration.Input, isKnown: boolean]>([
    ["waits a moment for a ComfyUI that is slow to say what it is", "200 millis", "200 millis", true],
    ["does not wait longer for one that does not", "1 hour", "250 millis", false]
  ])("%s", ([, answers, waits, isKnown]) =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const http = HttpClient.transform(connection.http, (answer) => Effect.delay(answer, answers))
      const Slow = ComfyClient.layerFromConnection.pipe(
        Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, { ...connection, http }))
      )
      const comfy = Context.get(yield* buildNew(Slow), ComfyClient.ComfyClient)
      const gate = yield* Deferred.make<void>()
      const following = yield* Effect.forkChild(recordOf(behind(gate, Stream.fail(failing)), { comfy }))
      yield* recordWhen(() => true)
      yield* Deferred.succeed(gate, undefined)
      // How it ended is written before that.
      const early = yield* recordWhen((record) => isOver(record))
      assert.deepStrictEqual(early.server, {})
      yield* TestClock.adjust(waits)
      const record = yield* Fiber.join(following)
      assert.strictEqual(endOf(record), "failed")
      assert.deepStrictEqual(
        [record.server?.comfyui !== undefined, record.server?.bootId !== undefined],
        [isKnown, isKnown]
      )
    }).pipe(Effect.scoped)
  )
})

const NumberedBoots = FakeComfy.layerClientWith({ features: { ...FakeComfy.serverFeatures, server_boot_id: 7 } })

layer(Layer.merge(Folder, NumberedBoots))("a ComfyUI that says when it was started in another form", (it) => {
  it.effect("is recorded without that", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const { server } = yield* recordOf(comfy("Run", { workflow }), { comfy })
      assert.isDefined(server?.comfyui)
      assert.isUndefined(server?.bootId)
    }).pipe(Effect.scoped)
  )
})

const Network = Layer.merge(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

// Nothing answers there.
const nowhere = { baseUrl: new URL("http://127.0.0.1:9") }

const Several = ComfyPool.layerComfyClient({ router: ComfyRouter.roundRobin }).pipe(
  Layer.provide(
    ComfyBackends.layer(
      { "gpu-0": { connection: nowhere }, "gpu-1": { connection: nowhere } },
      { healthCheckInterval: false }
    )
  )
)

layer(Layer.merge(Folder, Network), { buildPerTest: true })("a run through what doesn't say what it is", (it) => {
  it.effect.each<readonly [name: string, client: typeof Several, server: RunRecord.Server]>([
    ["is recorded with that a pool of several ComfyUIs answered", Several, { answered: true }],
    ["is recorded with that nothing did", ComfyClient.layer(nowhere), { answered: false }]
  ])("%s", ([, client, server]) =>
    Effect.gen(function* () {
      const comfy = Context.get(yield* buildNew(client), ComfyClient.ComfyClient)
      const record = yield* recordOf(Stream.fail(unanswered), { comfy })
      assert.deepStrictEqual(record.server, server)
    }).pipe(Effect.scoped)
  )
})

/** What stands in front of a ComfyUI that is off says so for every path. */
const always = (answer: () => Response) => ({ stats: answer, features: answer })

layer(Folder, { buildPerTest: true })("a run that something answered", (it) => {
  it.effect.each<
    readonly [
      name: string,
      answers: { readonly stats: () => Response; readonly features: () => Response },
      server: RunRecord.Server
    ]
  >([
    [
      "is recorded with a ComfyUI that can't say what it is, and doesn't tell its starts",
      {
        stats: () => new Response("CUDA unknown error", { status: 500 }),
        features: () => Response.json({ supports_preview_metadata: true })
      },
      { answered: true }
    ],
    ...Array.map(
      [
        ["a proxy", () => new Response("", { status: 502 })],
        ["a tunnel", () => new Response("", { status: 404 })],
        ["a page to sign in", () => new Response("<html>Sign in</html>")]
      ] as const,
      ([name, answer]) =>
        [`is recorded with that no ComfyUI did when it was ${name}`, always(answer), { answered: false }] as const
    )
  ])("%s", ([, { features, stats }, server]) =>
    Effect.gen(function* () {
      const comfy = yield* answering(({ url }) => (String.endsWith(url, "/system_stats") ? stats() : features()))
      const record = yield* recordOf(Stream.fail(unanswered), { comfy })
      assert.deepStrictEqual(record.server, server)
    }).pipe(Effect.scoped)
  )
})

const inStart = (bootId: string) => Response.json({ server_boot_id: bootId })
const nothing = () => new Response("", { status: 502 })
const [finished, lost] = [Stream.make(queued, started, succeeded), Stream.fail(unanswered)]

layer(Folder, { buildPerTest: true })("a ComfyUI that is started during a run", (it) => {
  it.effect.each<
    readonly [
      name: string,
      events: Stream.Stream<ComfySchema.RunEvent, typeof unanswered>,
      answers: ReadonlyArray<Response>,
      before: RunRecord.Server,
      after: RunRecord.Server
    ]
  >([
    [
      "is recorded with the start in which the prompt was queued",
      finished,
      [inStart("boot-1"), inStart("boot-2")],
      { bootId: "boot-1" },
      { bootId: "boot-2" }
    ],
    [
      "is recorded with the last start that is known",
      finished,
      [inStart("boot-1"), nothing()],
      { bootId: "boot-1" },
      { bootId: "boot-1" }
    ],
    [
      "may have got a prompt that it gave no answer to",
      lost,
      [nothing(), inStart("boot-1")],
      { answered: false },
      { bootId: "boot-1" }
    ],
    ["got none when it never answers", lost, [nothing(), nothing()], { answered: false }, { answered: false }]
  ])("%s", ([, events, answers, before, after]) =>
    Effect.gen(function* () {
      const next = MutableRef.make(answers)
      const comfy = yield* answering(({ url }) => {
        const [answer = nothing(), ...rest] = String.endsWith(url, "/features") ? MutableRef.get(next) : []
        if (rest.length > 0) {
          MutableRef.set(next, rest)
        }
        return answer
      })
      const gate = yield* Deferred.make<void>()
      const following = yield* Effect.forkChild(recordOf(behind(gate, events), { comfy }))
      // The first answer is there before ComfyUI has the prompt.
      const first = yield* asTimePasses(
        recordWhen(({ server }) => server?.bootId !== undefined || server?.answered !== undefined)
      )
      yield* Deferred.succeed(gate, undefined)
      const last = yield* Fiber.join(following)
      assert.deepStrictEqual([first.server, last.server], [before, after])
    }).pipe(Effect.scoped)
  )
})

// The host has the records at hand here, which it is given nowhere else.
layer(Layer.provideMerge(FakeComfyNode, Folder))("a host", (it) => {
  it.effect("records nothing of what it runs for others", () =>
    Effect.gen(function* () {
      const remote = ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })
      const run = Effect.flatMap(ComfyClient.ComfyClient, (comfy) => Stream.runCollect(comfy("Run", { workflow })))
      assert.isNotEmpty(yield* provideNew(run, remote))
      assert.deepStrictEqual(yield* files, [])
    })
  )
})

/** Records a run that fails, and checks that its events and its error come out as they went in. */
const passedOn = Effect.gen(function* () {
  const run = Stream.concat(Stream.make(queued, started), Stream.fail(failing))
  const seen = yield* Ref.make<ReadonlyArray<ComfySchema.RunEvent>>([])
  const exit = yield* Effect.exit(
    Stream.runForEach(RunRecorder.record(run, {}), (event) => Ref.update(seen, (before) => [...before, event]))
  )
  assert.deepStrictEqual(yield* Ref.get(seen), [queued, started])
  assert.deepStrictEqual(
    Option.flatMap(Exit.getCause(exit), (cause) => Cause.findErrorOption(cause)),
    Option.some(failing)
  )
})

const inFolderOf = (fileSystem: Partial<FileSystem.FileSystem>) =>
  RunRecords.layerWith({ directory: "/records" }).pipe(
    Layer.provide(Layer.merge(FileSystem.layerNoop(fileSystem), Path.layer))
  )

layer(NodeServices.layer)("a run whose record cannot be written", (it) => {
  it.effect.each<readonly [name: string, records: Layer.Layer<RunRecords.RunRecords>]>([
    [
      "the disk is full",
      inFolderOf({
        makeDirectory: () => Effect.void,
        readDirectory: () => Effect.succeed([]),
        writeFileString: () => Effect.fail(full),
        remove: () => Effect.void
      })
    ],
    [
      "the file system breaks",
      inFolderOf({ makeDirectory: () => Effect.die("broken"), readFileString: () => Effect.die("broken") })
    ],
    ["no home folder is known", layerIn({})]
  ])("goes on when %s", ([, records]) => provideNew(passedOn, records))

  it.effect("goes on when a file is where the folder should be, and leaves the file", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* fs.makeTempFileScoped()
      yield* provideNew(passedOn, RunRecords.layerWith({ directory: file }))
      assert.strictEqual(yield* fs.readFileString(file), "")
    })
  )

  it.effect("ends within about a second when the disk does not answer", () =>
    Effect.gen(function* () {
      const isToldToStop = yield* Ref.make(false)
      const stuck = Effect.onInterrupt(Effect.never, () => Ref.set(isToldToStop, true))
      const Stuck = inFolderOf({ makeDirectory: () => stuck, readFileString: () => stuck })
      yield* asTimePasses(provideNew(passedOn, Stuck))
      assert.isAtMost(yield* Clock.currentTimeMillis, 1_500)
      assert.isTrue(yield* Ref.get(isToldToStop))
    })
  )

  it.effect("is written once the disk has room again", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      // The key, and the records of when the run started and was queued.
      const failures = yield* Ref.make(3)
      const filling: FileSystem.FileSystem = {
        ...fs,
        writeFileString: (...write) =>
          Effect.flatMap(
            Ref.getAndUpdate(failures, (left) => Math.max(0, left - 1)),
            (left) => (left > 0 ? Effect.fail(full) : fs.writeFileString(...write))
          )
      }
      const records = RunRecords.layerWith({ directory: yield* fs.makeTempDirectoryScoped() }).pipe(
        Layer.provide(Layer.merge(Layer.succeed(FileSystem.FileSystem, filling), Path.layer))
      )
      const test = whileRecorded(
        thenNothing([queued, started, ...inSampler]),
        asTimePasses(recordWhen((record) => isSampling(record)))
      )
      assert.strictEqual((yield* provideNew(test, records)).promptId, promptId)
      assert.strictEqual(yield* Ref.get(failures), 0)
    })
  )
})
