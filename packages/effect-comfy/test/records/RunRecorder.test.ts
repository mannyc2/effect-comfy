/** What `RunRecorder.record` writes of hand-made runs, timed with `TestClock`, and what it does when it cannot. */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import {
  Array,
  Cause,
  Clock,
  ConfigProvider,
  DateTime,
  type Duration,
  Effect,
  Exit,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  PlatformError,
  Stream
} from "effect"
import { HttpClient } from "effect/http"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyConnection, ComfyError, ComfySchema } from "../../src/index.ts"
import { RunRecord, RunRecorder, RunRecords } from "../../src/records/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import { Template } from "../../src/workflow/index.ts"
import { FakeComfyNode } from "../FakeComfyNode.ts"
import { promptId, reported, turn } from "../reported.ts"
import {
  asTimePasses,
  directory,
  endOf,
  environment,
  Folder,
  provideNew,
  recordOf,
  recordWhen,
  texts
} from "./recording.ts"

const { RunEvent } = ComfySchema

const queued = RunEvent.cases.Queued.make({ promptId, queueNumber: 7 })
const started = RunEvent.cases.Started.make({ promptId })
const succeeded = RunEvent.cases.Succeeded.make({
  promptId,
  outputs: {
    "9": {
      images: [
        { filename: "a.png", subfolder: "", type: "output" },
        { filename: "b.png", subfolder: "", type: "temp" }
      ]
    }
  }
})
const executing = (nodeId: string) => RunEvent.cases.Executing.make({ promptId, nodeId })
const progress = (nodeId: string, value: number, max: number) =>
  RunEvent.cases.Progress.make({ promptId, nodeId, value, max })

// Each event after the time before it has passed.
const timed = (events: ReadonlyArray<readonly [after: Duration.Input, event: ComfySchema.RunEvent]>) =>
  Stream.mapEffect(Stream.fromIterable(events), ([after, event]) => Effect.as(TestClock.adjust(after), event))

layer(Folder, { buildPerTest: true })("record", (it) => {
  it.effect("times the queue, each node and its steps", () =>
    Effect.gen(function* () {
      const record = yield* recordOf(
        timed([
          ["100 millis", queued],
          ["2 seconds", started],
          [0, RunEvent.cases.Cached.make({ promptId, nodes: ["4", "6"] })],
          [0, executing("3")],
          // The sampler loads its model before its first step.
          ["5 seconds", progress("3", 1, 20)],
          ["1 second", progress("3", 5, 20)],
          ["1 second", progress("3", 20, 20)],
          ["100 millis", executing("9")],
          ["50 millis", succeeded]
        ])
      )
      const { cached, ended, lastEvent, nodes, outcome, queued: at, queueNumber, running, turns } = record
      assert.deepStrictEqual(
        { cached, ended, lastEvent, outcome, queued: at, queueNumber, running },
        {
          cached: ["4", "6"],
          ended: 9250,
          lastEvent: 9250,
          outcome: { _tag: "Succeeded", files: 1 },
          queued: 100,
          queueNumber: 7,
          running: 2100
        }
      )
      assert.deepStrictEqual(nodes, {
        "3": { ms: 7100, turns: 1, steps: 20, firstStepMs: 5000, timedSteps: 19, timedMs: 2000 },
        "9": { ms: 50, turns: 1 }
      })
      assert.strictEqual(RunRecord.stepsPerSecond(nodes["3"] ?? { ms: 0, turns: 0 }), 9.5)
      assert.deepStrictEqual(turns, [
        { node: "3", start: 2100, end: 9200 },
        { node: "9", start: 9200, end: 9250 }
      ])
    })
  )

  it.effect("adds up the turns of a node in a loop, and keeps nodes that run at once apart", () =>
    Effect.gen(function* () {
      const { nodes, turns } = yield* recordOf(
        timed([
          [0, queued],
          [0, reported({ "8": "running", [turn(1)]: ["running", "3"] })],
          ["1 second", progress(turn(1), 1, 2)],
          ["1 second", progress(turn(1), 2, 2)],
          [0, reported({ "8": "running", [turn(1)]: ["finished", "3"] })],
          ["1 second", reported({ "8": "running", [turn(2)]: ["running", "3"] })],
          ["1 second", progress(turn(2), 1, 2)],
          ["2 seconds", progress(turn(2), 2, 2)],
          [0, reported({ "8": "finished", [turn(2)]: ["finished", "3"] })],
          [0, succeeded]
        ])
      )
      assert.deepStrictEqual(nodes, {
        "3": { ms: 5000, turns: 2, steps: 4, firstStepMs: 1000, timedSteps: 2, timedMs: 3000 },
        "8": { ms: 6000, turns: 1 }
      })
      assert.deepStrictEqual(turns, [
        { node: "3", start: 0, end: 2000 },
        { node: "3", start: 3000, end: 6000 },
        { node: "8", start: 0, end: 6000 }
      ])
    })
  )

  it.effect("counts the turns of a very long loop that it does not list", () =>
    Effect.gen(function* () {
      const loop = Array.flatMap(Array.range(1, 1_100), () => [executing("1"), executing("2")])
      const { nodes, turns, turnsLeftOut } = yield* recordOf(Stream.fromIterable([queued, ...loop, succeeded]))
      assert.lengthOf(turns, 2_000)
      assert.strictEqual(turnsLeftOut, 200)
      assert.strictEqual(nodes["1"]?.turns, 1_100)
    })
  )

  it.effect("shows how far a run got while it runs, and that it was lost once nothing writes any more", () =>
    Effect.gen(function* () {
      const events = Stream.fromIterable([queued, started, executing("3"), progress("3", 4, 20)])
      const running = yield* Effect.forkChild(
        Stream.runDrain(RunRecorder.record(Stream.concat(events, Stream.never), {}))
      )
      // Written at once, so that a run killed right after it was queued can be found.
      const early = yield* recordWhen((record) => record.promptId !== undefined)
      assert.isUndefined(early.outcome)

      const record = yield* asTimePasses(recordWhen((later) => later.nodes["3"] !== undefined))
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

      // Nothing happens, and the record still says that the run is followed.
      const { writtenAt } = yield* asTimePasses(
        recordWhen((later) => DateTime.isGreaterThan(later.writtenAt, DateTime.add(record.writtenAt, { seconds: 4 })))
      )
      const after = (seconds: number) =>
        RunRecord.statusOf({ ...record, writtenAt }, DateTime.add(writtenAt, { seconds }))
      assert.strictEqual(after(10), "running")
      // What a killed program leaves is the same record.
      assert.strictEqual(after(60), "lost")

      yield* Fiber.interrupt(running)
      const last = yield* recordWhen(({ outcome }) => outcome !== undefined)
      assert.deepStrictEqual(last.outcome, { _tag: "Stopped" })
      assert.strictEqual(last.lastEvent, 0)
      assert.strictEqual(last.turns[0]?.end, last.ended)
    })
  )

  it.effect("writes a record before anything is known of the prompt", () =>
    Effect.gen(function* () {
      const running = yield* Effect.forkChild(Stream.runDrain(RunRecorder.record(Stream.never, {})))
      const record = yield* recordWhen(() => true)
      assert.isUndefined(record.promptId)
      assert.isUndefined(record.queued)
      yield* Fiber.interrupt(running)
    })
  )

  it.effect("writes under the id it is given, but not over the record of another run", () =>
    Effect.gen(function* () {
      const id = yield* RunRecorder.newId
      const first = yield* recordOf(Stream.make(queued, started), { id })
      assert.strictEqual(first.id, id)
      const before = yield* texts
      assert.lengthOf(before, 1)

      const events = [queued, started, succeeded]
      const seen = yield* Stream.runCollect(RunRecorder.record(Stream.fromIterable(events), { id }))
      assert.deepStrictEqual(seen, events)
      assert.deepStrictEqual(yield* texts, before)
    })
  )

  it.effect("says that whoever followed a run stopped, unless it had succeeded", () =>
    Effect.gen(function* () {
      const events = Stream.make(queued, started, succeeded)
      const { find } = yield* RunRecords.RunRecords
      for (const [seen, end] of [
        [2, "stopped"],
        [3, "succeeded"]
      ] as const) {
        yield* TestClock.adjust("1 second")
        yield* Stream.runDrain(Stream.take(RunRecorder.record(events, {}), seen))
        assert.strictEqual(endOf(yield* find("last")), end)
      }
      // The one who reads the events fails after the last: the run itself did not.
      yield* TestClock.adjust("1 second")
      yield* Effect.exit(
        Stream.runForEach(RunRecorder.record(events, {}), (event) =>
          RunEvent.guards.Succeeded(event) ? Effect.fail("cannot save the files") : Effect.void
        )
      )
      assert.strictEqual(endOf(yield* find("last")), "succeeded")
    })
  )

  it.effect("says why a run was refused, and where", () =>
    Effect.gen(function* () {
      const invalid = new Template.TemplateInvalid({
        problems: [
          Template.Problem.cases.UnknownChoice.make({
            name: "Sampler.sampler_name",
            address: "3.sampler_name",
            value: "eular",
            choices: Template.Choices.cases.Closest.make({ choices: ["euler"] })
          }),
          Template.Problem.cases.MissingInput.make({ nodeId: "5", classType: "EmptyLatentImage", input: "width" })
        ]
      })
      const { outcome, queued: at } = yield* recordOf(Stream.fail(invalid))
      assert.isUndefined(at)
      assert.deepStrictEqual(outcome, {
        _tag: "Refused",
        error: "TemplateInvalid",
        problems: [
          { code: "UnknownChoice", node: "3", input: "sampler_name" },
          { code: "MissingInput", node: "5", classType: "EmptyLatentImage", input: "width" }
        ]
      })
    })
  )

  it.effect("tells losing ComfyUI from a run that failed", () =>
    Effect.gen(function* () {
      const answered = new ComfyError.ErrorStatus({ status: 502, message: "Bad gateway" })
      const lost = yield* recordOf(
        Stream.concat(Stream.make(queued, started), Stream.fail(new ComfyError.ComfyRequestError({ reason: answered })))
      )
      assert.deepStrictEqual(lost.outcome, { _tag: "Broken", error: "ErrorStatus", status: 502 })
      const gone = yield* recordOf(
        Stream.concat(Stream.make(queued), Stream.fail(new ComfyError.PromptNotFound({ promptId })))
      )
      assert.deepStrictEqual(gone.outcome, { _tag: "Broken", error: "PromptNotFound" })
      const memory = yield* recordOf(
        Stream.fail(
          new ComfyError.RunFailed({
            promptId,
            nodeId: "3",
            classType: "KSampler",
            exceptionType: "torch.OutOfMemoryError",
            message: "CUDA out of memory. Tried to allocate 2.50 GiB. GPU 0 has a total capacity of 23.99 GiB"
          })
        )
      )
      assert.deepStrictEqual(memory.outcome, {
        _tag: "Failed",
        node: "3",
        classType: "KSampler",
        exceptionType: "torch.OutOfMemoryError",
        outOfMemory: true,
        message: "CUDA out of memory. Tried to allocate 2.50 GiB"
      })
    })
  )
})

const Fake = FakeComfy.layerClientWith({ features: { ...FakeComfy.serverFeatures, server_boot_id: "b007" } })

layer(Layer.merge(Folder, Fake), { buildPerTest: true })("record, of a client's run", (it) => {
  it.effect("says which ComfyUI ran it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const workflow = Samples.txt2img
      const record = yield* recordOf(comfy("Run", { workflow }), {
        workflow,
        comfy,
        url: "http://127.0.0.1:8188",
        backend: "gpu-1"
      })
      assert.strictEqual(endOf(record), "succeeded")
      const { server } = record
      assert.deepStrictEqual(server, {
        url: "http://127.0.0.1:8188",
        backend: "gpu-1",
        comfyui: "0.3.40",
        pytorch: server?.pytorch,
        python: server?.python,
        os: server?.os,
        devices: server?.devices,
        bootId: "b007"
      })
      assert.isNotEmpty(server?.devices)
    }).pipe(Effect.scoped)
  )

  it.effect("records nothing of a run that is not passed through it", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      yield* Stream.runDrain(comfy("Run", { workflow: Samples.txt2img }))
      const records = yield* RunRecords.RunRecords
      const fs = yield* FileSystem.FileSystem
      assert.deepStrictEqual(yield* records.recent(10), [])
      assert.deepStrictEqual(yield* fs.readDirectory(Option.getOrThrow(records.directory)), [])
    }).pipe(Effect.scoped)
  )
})

// The host has the records at hand here, which it is given nowhere else.
layer(Layer.provideMerge(FakeComfyNode, Folder))("a host", (it) => {
  it.effect("records nothing of what it runs for others", () =>
    Effect.gen(function* () {
      const remote = ComfyClient.layerRemote({ url: yield* FakeComfy.hostUrl, token: FakeComfy.token })
      const run = Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
        Stream.runCollect(comfy("Run", { workflow: Samples.txt2img }))
      )
      assert.isNotEmpty(yield* provideNew(run, remote))
      const fs = yield* FileSystem.FileSystem
      assert.deepStrictEqual(yield* fs.readDirectory(yield* directory), [])
    })
  )
})

const failing = new ComfyError.RunFailed({ promptId, message: "a node failed" })
const run = Stream.concat(Stream.make(queued, started), Stream.fail(failing))

// The events and the error that come out of `run` when it is recorded in `Records`.
const recordedRun = <E>(Records: Layer.Layer<RunRecords.RunRecords, E>) =>
  Effect.gen(function* () {
    const seen: Array<ComfySchema.RunEvent> = []
    const exit = yield* Effect.exit(
      Stream.runForEach(RunRecorder.record(run, {}), (event) => Effect.sync(() => void seen.push(event)))
    )
    assert.deepStrictEqual(seen, [queued, started])
    assert.deepStrictEqual(
      Option.flatMap(Exit.getCause(exit), (cause) => Cause.findErrorOption(cause)),
      Option.some(failing)
    )
  }).pipe((test) => provideNew(test, Records))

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

layer(Layer.empty)("a run whose record cannot be written", (it) => {
  it.effect("goes on when the disk is full", () =>
    recordedRun(
      inFolderOf({
        makeDirectory: () => Effect.void,
        readDirectory: () => Effect.succeed([]),
        writeFileString: () => Effect.fail(full),
        remove: () => Effect.void
      })
    )
  )

  it.effect("goes on when a file is where the folder should be", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const file = yield* fs.makeTempFileScoped()
      yield* recordedRun(RunRecords.layerWith({ directory: file }).pipe(Layer.provide(NodeServices.layer)))
      assert.strictEqual(yield* fs.readFileString(file), "")
    }).pipe((test) => provideNew(test, NodeServices.layer))
  )

  it.effect("goes on when no home folder is known", () =>
    recordedRun(RunRecords.layer.pipe(Layer.provide([NodeServices.layer, ConfigProvider.layer(environment({}))])))
  )

  it.effect("goes on when the file system breaks", () =>
    recordedRun(inFolderOf({ makeDirectory: () => Effect.die("broken"), readFileString: () => Effect.die("broken") }))
  )

  it.effect("ends within about a second when the disk does not answer", () =>
    Effect.gen(function* () {
      const stuck = inFolderOf({ makeDirectory: () => Effect.never, readFileString: () => Effect.never })
      yield* asTimePasses(recordedRun(stuck))
      assert.isAtMost(yield* Clock.currentTimeMillis, 1_500)
    })
  )
})

layer(Layer.merge(Folder, Fake), { buildPerTest: true })("a run of a ComfyUI that does not say what it is", (it) => {
  it.effect("does not wait for it", () =>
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
      // How it ended is written before the wait for ComfyUI's answer, which is a quarter of a second.
      yield* recordWhen(({ outcome }) => outcome !== undefined)
      yield* TestClock.adjust("250 millis")
      const record = yield* Fiber.join(following)
      assert.strictEqual(endOf(record), "succeeded")
      assert.deepStrictEqual(record.server, {})
    }).pipe(Effect.scoped)
  )
})
