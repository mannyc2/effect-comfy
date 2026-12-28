/** What `comfy trace` says of the records that `comfy run` leaves. */
import { assert, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Exit, FileSystem, Layer, Option, Predicate, Schema, String } from "effect"
import { TestClock, TestConsole } from "effect/testing"
import { RunDiff, type RunInside, RunNotes, type RunProfile, RunRecord, RunRecords } from "effect-comfy/records"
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

const gigabyte = 1024 ** 3

// What ComfyUI's add-on noted of `sample`: the run with this prompt had pushed its model out.
const inside = (by: string): RunInside.Inside => ({
  addOn: "0.3.0",
  ms: 51_000,
  nodes: {
    "4": {
      at: 0,
      ms: 33_000,
      had: { why: "room", ago: 60_000, by },
      spent: { reads: 32_500 },
      read: 9.75e9,
      reading: 30_000
    },
    "6": { at: 33_000, ms: 2_000, spent: { moves: 1_500 } },
    "3": {
      at: 35_000,
      ms: 14_500,
      spent: { moves: 4_000 },
      steps: [
        [1, 39_500],
        [2, 40_000],
        [20, 49_000]
      ]
    },
    "8": { at: 49_500, ms: 1_400 }
  },
  loads: [],
  out: [],
  spans: [
    { node: "4", what: "reads", at: 0, ms: 32_500 },
    { node: "6", what: "moves", at: 33_100, ms: 1_500 },
    { node: "3", what: "moves", at: 35_000, ms: 4_000 }
  ],
  memory: {
    ram: { least: 1.5 * gigabyte, total: 64 * gigabyte, node: "4" },
    gpu: { least: 0.4 * gigabyte, total: 24 * gigabyte, node: "3" }
  },
  off: []
})

// A close look at two steps of a model that does not fit on the GPU, with the numbers of a real one.
const looked: RunProfile.Looked = {
  node: "3",
  steps: 2,
  at: 39_900,
  ms: 782,
  computes: 714,
  moves: 56,
  waits: 12,
  arrives: 356,
  stalls: 56,
  ops: [
    ["aten::mm", 420, 494],
    ["copy to the GPU", 960, 356],
    ["aten::mul", 800, 120],
    ["sageattention_sm89::qk_int8_sv_f8_accum_f16_fuse_v_scale_attn_inst_buf", 88, 44],
    ["aten::tanh", 88, 44],
    ["other", 40, 10],
    ["aten::copy_", 12, 2]
  ],
  names: [],
  each: [],
  more: 0
}

// The run with this prompt, which used another model than `sample`.
const between = (promptId: string): RunRecord.RunRecord => ({
  ...later,
  id: RunRecord.RunId.make("20260314-150700000-77aa01"),
  promptId,
  workflow: {
    ...later.workflow,
    "4": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "made-up-oil.safetensors" } }
  }
})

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

Timeline
                      0 s     2 s     4 s     6 s     8 s     10 s
  CLIPTextEncode (6)  █
  KSampler (3)         ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒█████████████████████████████
  VAEDecode (8)                                                    █
                      ▒ before its first step   █ at work

  With its add-on, ComfyUI also tells what it did before the first step, such as loading a model:
  https://github.com/mannyc2/effect-comfy/tree/main/comfyui/effect-comfy-bridge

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

  it.effect("says where the time went, when ComfyUI's add-on noted it", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const promptId = "00000000-0000-4000-8000-000000000002"
      yield* save(directory, between(promptId))
      yield* save(directory, { ...sample, outcome: later.outcome, inside: inside(promptId) })
      const text = yield* traced(directory, "show", "5f0c1a")
      const from = Option.getOrElse(String.indexOf(text, "Where the time went"), () => 0)
      const to = Option.getOrElse(String.indexOf(text, "\n\nTime\n"), () => text.length)
      assert.strictEqual(
        `\n${String.slice(text, from, to)}\n`,
        `
Where the time went, inside ComfyUI
  38 of 51 seconds went on loading a model that ComfyUI had just dropped from memory.
  ComfyUI had made-up-xl in memory until run 77aa01, 60 seconds before. 9.8 GB came from the disk, at 325 MB a second. Runs with the same models one after another load them once.

  38.0 s  75%  loading made-up-xl.safetensors  CheckpointLoaderSimple (4), CLIPTextEncode (6), KSampler (3), 9.8 GB from the disk
  10.5 s  21%  20 steps                        KSampler (3), 500 ms each
   1.4 s   3%  its own work                    VAEDecode (8)

  The computer had only 1.5 GB of 64 GB free during CheckpointLoaderSimple (4).

Timeline
                              0 s      10 s     20 s     30 s     40 s     50 s
  CheckpointLoaderSimple (4)  ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒█
  CLIPTextEncode (6)                                        ▒█
  KSampler (3)                                                ▒▒▒██████████
  VAEDecode (8)                                                            █
                              ▒ loading a model   █ at work
`
      )
    }).pipe(Effect.scoped)
  )

  it.effect("shows what the GPU did in a step that was looked at closely", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const noted = inside("00000000-0000-4000-8000-000000000002")
      const show = (profile: RunProfile.Profile) =>
        Effect.andThen(
          save(directory, { ...sample, outcome: later.outcome, inside: { ...noted, profile } }),
          traced(directory, "show", "5f0c1a")
        )
      const text = yield* show(looked)
      const from = Option.getOrElse(String.indexOf(text, "One step of"), () => 0)
      const to = Option.getOrElse(String.indexOf(text, "\n\nTimeline\n"), () => text.length)
      assert.strictEqual(
        `\n${String.slice(text, from, to)}\n`,
        `
One step of KSampler (3), on the GPU
  Data was copied to the GPU for 178 of 391 ms of a step, and for 28 ms of that the GPU computed nothing. Most likely not all of the model fits there: a lighter version of it, or more of the GPU's memory free, makes a step faster.

  391 ms       on average over 2 steps
  247 ms  63%  multiplying matrices                   210 x mm
   82 ms  21%  activations, scaling, adding           400 x mul, 44 x tanh
   28 ms   7%  waiting for a copy to or from the GPU
   22 ms   6%  attention                              44 x qk_int8_sv_f8_accum_f16_fus…
    6 ms   2%  waiting for the rest of the computer
    5 ms   1%  other
`
      )
      assert.include(
        yield* show({ missing: "steps" }),
        "No close look at the steps\n  None of ComfyUI's own samplers ran for more than one step"
      )
      // The run went on, and may have been looked at after that.
      yield* save(directory, { ...sample, inside: { ...noted, profile: { missing: "steps" }, unfinished: true } })
      assert.notInclude(yield* traced(directory, "show", "5f0c1a"), "close look")
    }).pipe(Effect.scoped)
  )

  it.effect("says how full the GPU was only when that failed the run", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const message = "Allocation on device"
      const outcome = { _tag: "Failed", node: "3", classType: "KSampler", outOfMemory: true, message } as const
      yield* save(directory, { ...sample, outcome, inside: inside("00000000-0000-4000-8000-000000000002") })
      assert.include(
        yield* traced(directory, "show", "5f0c1a"),
        "  The GPU had only 0.4 GB of 24 GB free during KSampler (3).\n"
      )
    }).pipe(Effect.scoped)
  )

  it.effect("says what the add-on's notes lack", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const noted = inside("00000000-0000-4000-8000-000000000002")
      yield* save(directory, { ...sample, outcome: later.outcome, inside: { ...noted, off: ["nodes"] } })
      const without = yield* traced(directory, "show", "5f0c1a")
      assert.include(without, "ComfyUI's add-on could not note the nodes of this run. ComfyUI's log says why.")
      assert.notInclude(without, "went on")
      // Its program was killed, so nothing says how it ended.
      yield* save(directory, { ...sampling, inside: { ...noted, unfinished: true } })
      yield* TestClock.setTime(DateTime.toEpochMillis(DateTime.add(startedAt, { hours: 1 })))
      assert.include(yield* traced(directory, "show", "5f0c1a"), "  This is only of the first 51.0 s.\n")
    }).pipe(Effect.scoped)
  )

  it.effect("says under the list how much of the time went on loading models", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const promptId = "00000000-0000-4000-8000-000000000002"
      yield* save(directory, between(promptId))
      yield* save(directory, { ...sample, outcome: later.outcome, inside: inside(promptId) })
      const list = String.split(yield* traced(directory, "list"), "\n")
      assert.deepStrictEqual(Array.drop(list, 3), [
        "",
        "38 of 51 seconds in one run went on loading models, all of it on models that ComfyUI had dropped for those of another run. Runs with the same models one after another load them once."
      ])
    }).pipe(Effect.scoped)
  )

  it.effect("has what the add-on noted of a run that comfy run made", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      const notes = Layer.succeed(RunNotes.RunNotes, {
        look: (prompt) => Effect.succeedSome({ ...inside(prompt), addOn: "0.3.7" })
      })
      yield* comfyIn(directory, ["run", file("api.json")], notes)
      assert.include(yield* traced(directory, "show"), "Where the time went, inside ComfyUI")
      assert.include(yield* traced(directory, "show", "--json"), '"addOn": "0.3.7"')
      assert.include(yield* traced(directory, "show", "--json"), '"_tag": "Loading"')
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

Timeline
                      0 s     1 s     2 s    3 s     4 s     5 s
  CLIPTextEncode (6)  ██
  KSampler (3)          ▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒▒██████████████
                      ▒ before its first step   █ at work

  With its add-on, ComfyUI also tells what it did before the first step, such as loading a model:
  https://github.com/mannyc2/effect-comfy/tree/main/comfyui/effect-comfy-bridge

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

  it.effect("says of a run that was stopped that its time says little", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const noted = inside("00000000-0000-4000-8000-000000000003")
      yield* save(directory, { ...sample, outcome: later.outcome, inside: noted })
      yield* save(directory, {
        ...later,
        workflow: sample.workflow,
        outcome: { _tag: "Stopped" },
        inside: { ...noted, ms: 12_000, nodes: { "4": { at: 0, ms: 12_000, spent: { reads: 11_900 } } } }
      })
      const text = yield* traced(directory, "diff")
      assert.include(text, "The later run took 42 seconds less, most of it")
      assert.include(text, ". It did not get to its end.\n")
    }).pipe(Effect.scoped)
  )

  it.effect("compares where the time of two runs went, when ComfyUI's add-on noted both", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const other = "00000000-0000-4000-8000-000000000003"
      const nodes = {
        "3": {
          at: 0,
          ms: 10_600,
          steps: [
            [1, 530],
            [2, 1_060],
            [20, 10_600]
          ] as const
        },
        "8": { at: 10_600, ms: 1_400 }
      }
      const { workflow } = sample
      yield* save(directory, { ...sample, outcome: later.outcome, inside: { ...inside(other), ms: 12_000, nodes } })
      const again = { ...sample.nodes, "4": { ms: 33_000, turns: 1 } }
      yield* save(directory, { ...later, workflow, nodes: again, inside: inside(other) })
      const text = yield* traced(directory, "diff")
      const from = Option.getOrElse(String.indexOf(text, "Where the time went"), () => 0)
      const to = Option.getOrElse(String.indexOf(text, "\n\nTime\n"), () => text.length)
      assert.strictEqual(
        `\n${String.slice(text, from, to)}\n`,
        `
Where the time went, inside ComfyUI
  The later run took 36 seconds longer, nearly all of it for loading made-up-xl, which ComfyUI had just dropped from memory.

                                  BEFORE   AFTER
  loading made-up-xl.safetensors       -  38.0 s  +38.0 s  CheckpointLoaderSimple (4), CLIPTextEncode (6), KSampler (3), 9.8 GB from the disk
  20 steps                        10.6 s  10.5 s  -100 ms  KSampler (3), 500 ms each
  its own work                     1.4 s   1.4 s     same  VAEDecode (8)
`
      )
      assert.include(text, "Ran again\n")
      assert.include(text, "CheckpointLoaderSimple (4): ComfyUI had its result until another run")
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

  it.effect("says that a node loads a model now, when ComfyUI's add-on was asked", () =>
    Effect.gen(function* () {
      const { directory } = yield* setUp
      const now = yield* TestClock.withLive(DateTime.now)
      yield* TestClock.setTime(DateTime.toEpochMillis(now))
      const { inside: _, ...outside } = sampling
      const loading = {
        addOn: "0.3.0",
        ms: 6_000,
        nodes: { "3": { at: 1_000, spent: { reads: 4_900 } } },
        loads: [],
        out: [],
        spans: [{ node: "3", what: "reads", at: 1_100, ms: 4_900 }],
        off: []
      } as const
      yield* save(directory, {
        ...outside,
        nodes: { ...sampling.nodes, "3": { ms: 0, turns: 1, since: 3_340 } },
        inside: loading,
        startedAt: DateTime.subtract(now, { seconds: 9 }),
        writtenAt: now
      })
      assert.include(yield* traced(directory, "now"), "KSampler (3), for 6.7 s, loading a model\n")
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
