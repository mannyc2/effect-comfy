/** What `comfy trace` says of the records that `comfy run` leaves. */
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Exit, FileSystem, Predicate, Schema, String } from "effect"
import { TestClock, TestConsole } from "effect/testing"
import { RunDiff, RunRecord, RunRecords } from "effect-comfy/records"
import { comfyIn, Env, provideNew, setUp } from "./recording.ts"

const lines = Effect.map(TestConsole.logLines, (logged) => Array.filter(logged, (line) => Predicate.isString(line)))

// What `comfy trace` prints with `args`. `comfyIn` moves the clock on a second.
const traced = (directory: string, ...args: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const before = yield* lines
    yield* comfyIn(directory, ["trace", ...args])
    return Array.join(Array.drop(yield* lines, before.length), "\n")
  })

// What a program reads of each answer.
const json = <S extends Schema.Constraint>(schema: S) => Schema.decodeUnknownEffect(Schema.fromJsonString(schema))
const listed = json(Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String })))
const shown = json(Schema.Struct({ status: Schema.String, record: Schema.Struct({ id: Schema.String }) }))
const compared = json(RunDiff.RunDiff)
const exported = json(Schema.Struct({ traceEvents: Schema.Array(Schema.Struct({ name: Schema.String })) }))

const save = (directory: string, record: RunRecord.RunRecord) =>
  provideNew(
    Effect.flatMap(RunRecords.RunRecords, (records) => records.save(record)),
    RunRecords.layerWith({ directory })
  )

// The local time a run started at, which is another where the tests run.
const withoutTimes = (text: string) => String.replaceAll(text, /\d{4}-\d\d-\d\d \d\d:\d\d:\d\d/g, "<started>")

const startedAt = DateTime.makeUnsafe("2026-03-14T15:09:26.535Z")

const sample: RunRecord.RunRecord = {
  version: 1,
  id: RunRecord.RunId.make("20260314-150926535-5f0c1a"),
  startedAt,
  writtenAt: DateTime.add(startedAt, { seconds: 15 }),
  key: "1c0ffee5",
  source: { kind: "file", name: "~3f2a9c01b2c3" },
  server: {
    url: "http://127.0.0.1:8188",
    comfyui: "0.48.0",
    pytorch: "2.9.0+cu128",
    devices: [{ name: "cuda:0 NVIDIA GeForce RTX 4090", vramTotal: 25_757_220_864 }],
    bootId: "b007"
  },
  promptId: "00000000-0000-4000-8000-000000000001",
  workflow: {
    "3": { class_type: "KSampler", inputs: { steps: 20, model: ["4", 0], positive: ["6", 0] } },
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "made-up-xl.safetensors" } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: "~0d15ea5e0001", clip: ["4", 1] } },
    "8": { class_type: "VAEDecode", inputs: { samples: ["3", 0], vae: ["4", 2] } }
  },
  queued: 41,
  running: 3_120,
  lastEvent: 14_550,
  ended: 14_550,
  outcome: {
    _tag: "Failed",
    node: "8",
    classType: "VAEDecode",
    exceptionType: "ValueError",
    outOfMemory: false,
    message: "~5a5a5a5a5a5a"
  },
  cached: ["4"],
  nodes: {
    "3": { ms: 10_900, turns: 1, steps: 20, firstStepMs: 4_100, timedSteps: 19, timedMs: 6_300 },
    "6": { ms: 210, turns: 1 },
    "8": { ms: 300, turns: 1 }
  },
  turns: [
    { node: "6", start: 3_120, end: 3_330 },
    { node: "3", start: 3_340, end: 14_240 },
    { node: "8", start: 14_250, end: 14_550 }
  ]
}

// The same run while its sampler was at step 12.
const sampling: RunRecord.RunRecord = {
  ...sample,
  ended: undefined,
  outcome: undefined,
  lastEvent: 8_500,
  nodes: {
    "3": {
      ms: 0,
      turns: 1,
      steps: 12,
      firstStepMs: 4_100,
      timedSteps: 11,
      timedMs: 2_750,
      since: 3_340,
      bar: { value: 12, max: 20 }
    },
    "6": { ms: 210, turns: 1 }
  },
  turns: [{ node: "6", start: 3_120, end: 3_330 }]
}

// Another run, of the same workflow with more steps and another prompt.
const later: RunRecord.RunRecord = {
  ...sample,
  id: RunRecord.RunId.make("20260314-151202118-77aa01"),
  workflow: {
    ...sample.workflow,
    "3": { class_type: "KSampler", inputs: { steps: 30, model: ["4", 0], positive: ["6", 0] } },
    "6": { class_type: "CLIPTextEncode", inputs: { text: "~0d15ea5e0002", clip: ["4", 1] } }
  },
  running: 60,
  ended: 9_700,
  outcome: { _tag: "Succeeded", files: 1 },
  nodes: {
    "3": { ms: 9_000, turns: 1, steps: 30, firstStepMs: 300, timedSteps: 29, timedMs: 8_600 },
    "6": { ms: 220, turns: 1 },
    "8": { ms: 310, turns: 1 }
  },
  turns: [
    { node: "6", start: 60, end: 280 },
    { node: "3", start: 285, end: 9_285 },
    { node: "8", start: 9_288, end: 9_598 }
  ]
}

layer(Env, { buildPerTest: true })("comfy trace", (it) => {
  it.effect("reads the runs that comfy run recorded", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      const run = (steps: number) =>
        comfyIn(directory, ["run", file("editor.json"), "--set", `3.steps=${steps}`, "--set", "3.seed=1"])
      yield* run(20)
      yield* run(30)
      const list = yield* traced(directory, "list")
      assert.lengthOf(String.split(list, "\n"), 3)
      assert.match(list, /^RUN +STARTED +STATUS +TOOK +QUEUED +WORKFLOW +MODELS\n[0-9a-f]{6} .* succeeded .* v1-5/)
      assert.include(yield* traced(directory, "show"), "KSampler (3)")
      const diff = yield* traced(directory, "diff")
      assert.include(diff, "KSampler (3): steps 20 -> 30")
      assert.include(diff, "KSampler (3): probably because of changed inputs")
      const [id] = String.split(String.split(list, "\n")[2] ?? "", " ")
      assert.include(yield* traced(directory, "show", id), `${id} succeeded`)
    }).pipe(Effect.scoped)
  )

  it.effect("prints one JSON document with --json", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      yield* comfyIn(directory, ["run", file("api.json")])
      yield* comfyIn(directory, ["run", file("api.json")])
      assert.lengthOf(yield* listed(yield* traced(directory, "list", "--json")), 2)
      const { record, status } = yield* shown(yield* traced(directory, "show", "--json"))
      assert.strictEqual(status, "succeeded")
      const diff = yield* compared(yield* traced(directory, "diff", "--json"))
      assert.strictEqual(diff.after, record.id)
      assert.deepStrictEqual(diff.workflow?.changed, [])
      assert.strictEqual(yield* traced(directory, "now", "--json"), "[]")
    }).pipe(Effect.scoped)
  )

  it.effect("exports a run as a trace, printed or in a file", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      yield* comfyIn(directory, ["run", file("api.json")])
      const { traceEvents } = yield* exported(yield* traced(directory, "export"))
      assert.isTrue(Array.some(traceEvents, ({ name }) => name === "KSampler (3)"))
      assert.strictEqual(yield* traced(directory, "export", "last", "--out", file("made/trace.json")), "")
      const fs = yield* FileSystem.FileSystem
      const written = yield* exported(yield* fs.readFileString(file("made/trace.json")))
      assert.deepStrictEqual(written, { traceEvents })
    }).pipe(Effect.scoped)
  )

  it.effect("sums up a run on a screen", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      yield* save(directory, sample)
      assert.strictEqual(
        `\n${withoutTimes(yield* traced(directory, "show"))}\n`,
        `
Run 20260314-150926535-5f0c1a failed after 14.6 s
  started   <started>
  workflow  a file
  models    made-up-xl.safetensors
  ComfyUI   0.48.0 at http://127.0.0.1:8188, PyTorch 2.9.0+cu128, cuda:0 NVIDIA GeForce RTX 4090 (24 GB)
  prompt    00000000-0000-4000-8000-000000000001

Why
  VAEDecode (8) raised ValueError
  What the error said is hidden, since it may quote your prompt. ComfyUI has it, unless it was restarted: comfy get-job --prompt-id 00000000-0000-4000-8000-000000000001

Time
  before the queue   41 ms
  in the queue       3.1 s
  running           11.4 s  20 ms of it in no node

Nodes
  KSampler (3)        10.9 s  95%  20 steps, 3.0 steps/s, first after 4.1 s
  VAEDecode (8)       300 ms   3%
  CLIPTextEncode (6)  210 ms   2%

From the cache: 1 node
  CheckpointLoaderSimple (4)
`
      )
    }).pipe(Effect.scoped)
  )

  it.effect("says of a lost run how far it got, and where to look for its end", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      yield* save(directory, { ...sampling, startedAt, writtenAt: DateTime.add(startedAt, { seconds: 9 }) })
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.add(startedAt, { hours: 1 })))
      assert.strictEqual(
        `\n${withoutTimes(yield* traced(directory, "show", "5f0c1a"))}\n`,
        `
Run 20260314-150926535-5f0c1a was lost: its record ends after 9.0 s
  started   <started>
  workflow  a file
  models    made-up-xl.safetensors
  ComfyUI   0.48.0 at http://127.0.0.1:8188, PyTorch 2.9.0+cu128, cuda:0 NVIDIA GeForce RTX 4090 (24 GB)
  prompt    00000000-0000-4000-8000-000000000001

Why
  Nothing follows this run any more: its comfy was killed, most likely.
  ComfyUI may still have finished it: comfy get-job --prompt-id 00000000-0000-4000-8000-000000000001

How far it got
  KSampler (3), for 5.7 s, 12 of 20, 4.0 steps/s
  ComfyUI was last heard from 500 ms before the record ends

Time
  before the queue  41 ms
  in the queue      3.1 s
  running           5.9 s  10 ms of it in no node

Nodes
  KSampler (3)         5.7 s  96%  12 steps, 4.0 steps/s, first after 4.1 s
  CLIPTextEncode (6)  210 ms   4%

From the cache: 1 node
  CheckpointLoaderSimple (4)
`
      )
    }).pipe(Effect.scoped)
  )

  it.effect("says of a stopped run that its prompt may have gone on", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      yield* save(directory, { ...sample, outcome: { _tag: "Stopped" } })
      assert.include(yield* traced(directory, "show"), "That usually takes the prompt off ComfyUI too.")
    })
  )

  it.effect("compares two runs, and calls a guess a guess", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      yield* save(directory, sample)
      yield* save(directory, later)
      assert.strictEqual(
        `\n${withoutTimes(yield* traced(directory, "diff"))}\n`,
        `
before  5f0c1a  <started>  failed     14.6 s
after   77aa01  <started>  succeeded  9.7 s

Workflow
  KSampler (3): steps 20 -> 30
  CLIPTextEncode (6): text changed (hidden)

Time
                    BEFORE   AFTER
  all of it         14.6 s   9.7 s  -4.8 s
  before the queue   41 ms   41 ms    same
  in the queue       3.1 s   19 ms  -3.1 s
  running           11.4 s   9.6 s  -1.8 s
  in no node         20 ms  110 ms  +90 ms
  KSampler (3)      10.9 s   9.0 s  -1.9 s  3.0 steps/s -> 3.4 steps/s, first step after 4.1 s -> 300 ms
  2 other nodes differ little: +20 ms together

Ran again (ComfyUI does not say why, so these are guesses)
  KSampler (3), CLIPTextEncode (6): probably because of changed inputs
`
      )
    }).pipe(Effect.scoped)
  )

  it.effect("says what a run in progress does now", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      // `inProgress` goes by the time of the file, which is the computer's.
      const now = yield* TestClock.withLive(DateTime.now)
      yield* TestClock.setTime(DateTime.toEpochMillis(now))
      yield* save(directory, { ...sampling, startedAt: DateTime.subtract(now, { seconds: 9 }), writtenAt: now })
      assert.strictEqual(
        `\n${withoutTimes(yield* traced(directory, "now"))}\n`,
        `
Run 20260314-150926535-5f0c1a has been going for 10.0 s
  KSampler (3), for 6.7 s, 12 of 20, 4.0 steps/s
  1 node done, 1 from the cache
  ComfyUI was last heard from 1.5 s ago
`
      )
    }).pipe(Effect.scoped)
  )

  it.effect("says so when there is nothing to show", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      assert.strictEqual(yield* traced(directory, "list"), `No runs are recorded in ${directory}`)
      assert.strictEqual(yield* traced(directory, "list", "--json"), "[]")
      assert.include(yield* traced(directory, "now"), "No comfy run on this computer is in progress.")
      const exit = yield* Effect.exit(comfyIn(directory, ["trace", "show", "nope"]))
      assert.isTrue(Exit.isFailure(exit))
    }).pipe(Effect.scoped)
  )
})
