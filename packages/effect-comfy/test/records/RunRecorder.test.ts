/** When `RunRecorder.record` writes, whose run it writes down, and what it does when it cannot. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Clock,
  DateTime,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  PlatformError,
  Ref,
  Stream
} from "effect"
import { HttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { RunRecord, RunRecorder, RunRecords } from "../../src/records/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"
import { promptId } from "../reported.ts"
import { asTimePasses, endOf, files, Folder, layerIn, newest, provideNew, recordOf, recordWhen } from "./recording.ts"

const { RunEvent } = ComfySchema

const queued = RunEvent.cases.Queued.make({ promptId, queueNumber: 7 })
const started = RunEvent.cases.Started.make({ promptId })
const inSampler = [
  RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
  RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 4, max: 20 })
]
const succeeded = RunEvent.cases.Succeeded.make({ promptId, outputs: {} })

/** Follows a run that does nothing more after `events`, for as long as `test` takes. */
const whileFollowed = <A, E, R>(events: ReadonlyArray<ComfySchema.RunEvent>, test: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const run = Stream.concat(Stream.fromIterable(events), Stream.never)
    const following = yield* Effect.forkChild(Stream.runDrain(RunRecorder.record(run, {})))
    const result = yield* test
    yield* Fiber.interrupt(following)
    return result
  })

/** How long after the start of its run a record was written. */
const sinceStart = ({ startedAt, writtenAt }: RunRecord.RunRecord) =>
  DateTime.toEpochMillis(writtenAt) - DateTime.toEpochMillis(startedAt)

layer(Folder, { buildPerTest: true })("a record", (it) => {
  it.effect("is written before anything is known of the prompt", () =>
    Effect.gen(function* () {
      const record = yield* whileFollowed(
        [],
        recordWhen(() => true)
      )
      assert.deepStrictEqual([record.promptId, record.queued, record.outcome], [undefined, undefined, undefined])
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

  it.effect("is written at once when the prompt is queued, for a program that is killed right after", () =>
    whileFollowed(
      [queued],
      Effect.gen(function* () {
        // The test's clock stands still.
        const record = yield* recordWhen((later) => later.promptId !== undefined)
        assert.deepStrictEqual([record.queueNumber, record.outcome], [7, undefined])
      })
    )
  )

  it.effect("shows within about a second how far the run got", () =>
    whileFollowed(
      [queued, started, ...inSampler],
      Effect.gen(function* () {
        const record = yield* asTimePasses(recordWhen(({ nodes }) => nodes["3"] !== undefined))
        assert.deepStrictEqual(record.nodes["3"], {
          ms: 0,
          turns: 1,
          steps: 4,
          firstStepMs: 0,
          timedSteps: 0,
          timedMs: 0,
          since: 0,
          bar: { value: 4, max: 20 }
        })
        assert.isAtMost(yield* Clock.currentTimeMillis, 1_500)
      })
    )
  )

  it.effect("says while nothing happens that the run is followed, and that it is lost once nobody writes", () =>
    Effect.gen(function* () {
      const silent = yield* whileFollowed(
        [queued, started, ...inSampler],
        asTimePasses(recordWhen((record) => sinceStart(record) >= RunRecord.heartbeatMs))
      )
      assert.isAtMost(sinceStart(silent), 2 * RunRecord.heartbeatMs)
      assert.strictEqual(silent.lastEvent, 0)
      const statusAfter = (seconds: number) => RunRecord.statusOf(silent, DateTime.add(silent.writtenAt, { seconds }))
      // What a killed program leaves is the same record.
      assert.deepStrictEqual([statusAfter(10), statusAfter(60)], ["running", "lost"])
    })
  )

  it.effect("ends the node that ran when whoever followed the run stopped", () =>
    Effect.gen(function* () {
      yield* whileFollowed([queued, started, ...inSampler], TestClock.adjust("3 seconds"))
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

  it.effect("does not wait long for a ComfyUI that does not say what it is", () =>
    Effect.gen(function* () {
      const connection = yield* ComfyConnection.ComfyConnection
      const http = HttpClient.make(() => Effect.never)
      const silent = yield* provideNew(
        ComfyClient.ComfyClient,
        ComfyClient.layerFromConnection.pipe(
          Layer.provide(Layer.succeed(ComfyConnection.ComfyConnection, { ...connection, http }))
        )
      )
      const following = yield* Effect.forkChild(recordOf(Stream.make(queued, succeeded), { comfy: silent }))
      // How it ended is written before the wait, which is a quarter of a second.
      yield* recordWhen(({ outcome }) => outcome !== undefined)
      yield* TestClock.adjust("250 millis")
      const record = yield* Fiber.join(following)
      assert.deepStrictEqual([endOf(record), record.server], ["succeeded", {}])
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

const failing = new ComfyError.RunFailed({ promptId, message: "a node failed" })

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

const full = PlatformError.systemError({
  _tag: "Unknown",
  module: "FileSystem",
  method: "writeFileString",
  description: "ENOSPC: no space left on device, write"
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
      const stuck = inFolderOf({ makeDirectory: () => Effect.never, readFileString: () => Effect.never })
      yield* asTimePasses(provideNew(passedOn, stuck))
      assert.isAtMost(yield* Clock.currentTimeMillis, 1_500)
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
      const test = whileFollowed(
        [queued, started, ...inSampler],
        asTimePasses(recordWhen(({ nodes }) => nodes["3"] !== undefined))
      )
      assert.strictEqual((yield* provideNew(test, records)).promptId, promptId)
      assert.strictEqual(yield* Ref.get(failures), 0)
    })
  )
})
