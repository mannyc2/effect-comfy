/** What a record has of the events of a run, each at its time on the test's clock. */
import { assert, layer } from "@effect/vitest"
import { Array, type Duration, Effect, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyError, ComfySchema } from "../../src/index.ts"
import type { RunRecord, RunRecorder } from "../../src/records/index.ts"
import { promptId, reported, turn } from "../reported.ts"
import { Folder, recordOf } from "./recording.ts"

const { RunEvent } = ComfySchema

const queued = RunEvent.cases.Queued.make({ promptId, queueNumber: 7 })
const found = RunEvent.cases.Queued.make({ promptId, queueNumber: 7, found: true })
const started = RunEvent.cases.Started.make({ promptId })
const succeeded = RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
const cached = (...nodes: ReadonlyArray<string>) => RunEvent.cases.Cached.make({ promptId, nodes })
const executing = (nodeId: string) => RunEvent.cases.Executing.make({ promptId, nodeId })
const progress = (nodeId: string | null, value: number, max: number) =>
  RunEvent.cases.Progress.make({ promptId, nodeId, value, max })

/** The record of a run whose events came each this long after the one before. */
const followed = (
  events: ReadonlyArray<readonly [after: Duration.Input, event: ComfySchema.RunEvent]>,
  options?: RunRecorder.Options
) =>
  recordOf(
    Stream.mapEffect(Stream.fromIterable(events), ([after, event]) => Effect.as(TestClock.adjust(after), event)),
    options
  )

layer(Folder, { buildPerTest: true })("the record of a run", (it) => {
  it.effect("has when it was queued, when it ran and when it was last heard of", () =>
    Effect.gen(function* () {
      const {
        ended,
        lastEvent,
        promptId: id,
        queued: at,
        queueNumber,
        running
      } = yield* followed([
        ["100 millis", queued],
        ["2 seconds", started],
        ["3 seconds", executing("3")],
        ["540 micros", succeeded]
      ])
      assert.deepStrictEqual(
        { ended, id, lastEvent, queued: at, queueNumber, running },
        // To a tenth of a millisecond.
        { ended: 5_100.5, id: promptId, lastEvent: 5_100.5, queued: 100, queueNumber: 7, running: 2_100 }
      )
    })
  )

  it.effect("has the first time it was queued, when ComfyUI is asked again", () =>
    Effect.gen(function* () {
      const record = yield* followed([
        ["1 second", queued],
        ["1 second", RunEvent.cases.Queued.make({ promptId, queueNumber: 9 })],
        ["1 second", succeeded]
      ])
      assert.deepStrictEqual([record.queued, record.queueNumber], [1_000, 9])
    })
  )

  it.effect("has no time in the queue of a prompt that was followed later", () =>
    Effect.gen(function* () {
      const record = yield* followed([
        ["1 second", executing("3")],
        ["1 second", succeeded]
      ])
      assert.deepStrictEqual([record.queued, record.running, record.queueNumber], [undefined, 1_000, undefined])
    })
  )

  it.effect("has when ComfyUI began with a prompt that the run had found, unless it came later", () =>
    Effect.gen(function* () {
      const records = yield* Effect.forEach(
        [
          [found, started, executing("3")],
          // It lost contact, and found the prompt again.
          [found, started, found, executing("3")],
          [found, executing("3")],
          [found, RunEvent.cases.Started.make({ promptId, found: true }), executing("3")],
          // One that queued it was there from the beginning.
          [queued, started, executing("3")]
        ],
        (events) => followed(Array.map([...events, succeeded], (event) => ["1 second", event]))
      )
      assert.deepStrictEqual(
        Array.map(records, ({ began }) => began),
        [2_000, 2_000, undefined, undefined, undefined]
      )
    })
  )

  it.effect("does not say when a prompt ran that was only seen to succeed, or found running before", () =>
    Effect.gen(function* () {
      const records = yield* Effect.forEach(
        [
          [queued, succeeded],
          [queued, RunEvent.cases.Started.make({ promptId, found: true }), succeeded]
        ],
        (events) => followed(Array.map(events, (event) => ["1 second", event]))
      )
      assert.deepStrictEqual(
        Array.map(records, ({ ended, queued: at, running }) => [at, running, ended]),
        [
          [1_000, undefined, 2_000],
          [1_000, undefined, 3_000]
        ]
      )
    })
  )

  it.effect("has the nodes whose results were cached, each once", () =>
    Effect.gen(function* () {
      const record = yield* followed([
        [0, cached("4", "6")],
        [0, cached("6", "8")],
        [0, succeeded]
      ])
      assert.deepStrictEqual(record.cached, ["4", "6", "8"])
      assert.deepStrictEqual(record.nodes, {})
    })
  )

  it.effect("has the workflow that ComfyUI was given, or else the one that the program names", () =>
    Effect.gen(function* () {
      const given = { "1": { class_type: "VAELoader", inputs: {} } }
      const named = { "1": { class_type: "UNETLoader", inputs: {} } }
      const told = RunEvent.cases.Queued.make({ promptId, queueNumber: 1, workflow: given })
      const records = yield* Effect.forEach([told, queued], (event) => followed([[0, event]], { workflow: named }))
      assert.deepStrictEqual(
        Array.map(records, ({ workflow }) => workflow),
        [given, named]
      )
    })
  )

  it.effect(
    "has the outputs that were asked for when it was not all of them, as the run or else the program tells it",
    () =>
      Effect.gen(function* () {
        const told = RunEvent.cases.Queued.make({ promptId, queueNumber: 1, outputs: ["9"] })
        const [first, ...others] = yield* Effect.forEach(
          [
            [told, { outputs: ["12"] }],
            [queued, { outputs: ["12"] }],
            [queued, {}]
          ] as const,
          ([event, options]) => followed([[0, event]], options)
        )
        assert.deepStrictEqual(first.outputs, ["9"])
        assert.deepStrictEqual(
          Array.map(others, ({ outputs }) => outputs),
          [["12"], undefined]
        )
      })
  )

  it.effect("has the prompt that ComfyUI tells of, whichever the program named", () =>
    Effect.gen(function* () {
      const another = ComfySchema.PromptId.make("0a0b0c0d-0000-4000-8000-000000000009")
      assert.strictEqual((yield* followed([[0, queued]], { promptId: another })).promptId, promptId)
    })
  )

  it.effect("has it too when it ended without an event, as for one that was over already", () =>
    Effect.gen(function* () {
      const errors = [
        new ComfyError.RunFailed({ promptId, message: "" }),
        new ComfyError.RunInterrupted({ promptId }),
        new ComfyError.PromptNotFound({ promptId })
      ]
      const records = yield* Effect.forEach(
        [...errors, new ComfyError.ComfyRequestError({ reason: new ComfyError.ComfyUnreachable({}) })],
        (error) => recordOf(Stream.fail(error))
      )
      assert.deepStrictEqual(
        Array.map(records, (record) => record.promptId),
        [promptId, promptId, promptId, undefined]
      )
    })
  )

  it.effect("says that ComfyUI had the prompt already, unless a stream that is tried again queued it itself", () =>
    Effect.gen(function* () {
      const records = yield* Effect.forEach(
        [[found], [found, found], [queued], [queued, found], [found, queued]],
        (events) => followed(Array.map(events, (event) => ["1 second", event] as const))
      )
      assert.deepStrictEqual(
        Array.map(records, (record) => record.found),
        [true, true, undefined, undefined, undefined]
      )
    })
  )

  it.effect("has what ComfyUI left out of the workflow, and why", () =>
    Effect.gen(function* () {
      const nodeErrors: ComfySchema.NodeErrors = {
        "9": {
          classType: "SaveImage",
          dependentOutputs: ["9"],
          errors: [
            {
              type: "required_input_missing",
              message: "Required input is missing",
              details: "images",
              extraInfo: { inputName: "images" }
            }
          ]
        }
      }
      const told = RunEvent.cases.Queued.make({ promptId, queueNumber: 1, nodeErrors })
      // ComfyUI says it once, to the one that queued the prompt.
      const records = yield* Effect.forEach([[told], [told, found], [told, queued], [queued]], (events) =>
        followed(Array.map(events, (event) => [0, event] as const))
      )
      const problem = { code: "required_input_missing", node: "9", classType: "SaveImage", input: "images" }
      assert.deepStrictEqual(
        Array.map(records, ({ leftOut }) => leftOut),
        [[problem], [problem], undefined, undefined]
      )
    })
  )
})

type Nodes = RunRecord.RunRecord["nodes"]
type Turns = ReadonlyArray<readonly [node: string, start: number, end: number]>

layer(Folder, { buildPerTest: true })("the nodes in the record of a run", (it) => {
  it.effect.each<readonly [name: string, events: Parameters<typeof followed>[0], nodes: Nodes, turns: Turns]>([
    [
      "ran one after the other, as ComfyUI named them",
      [
        [0, executing("3")],
        // The sampler loads its model before its first step.
        ["5 seconds", progress("3", 1, 20)],
        ["1 second", progress("3", 5, 20)],
        ["1 second", progress("3", 20, 20)],
        ["100 millis", executing("9")],
        ["50 millis", succeeded]
      ],
      {
        "3": { ms: 7_100, turns: 1, steps: 20, firstStepMs: 5_000, timedSteps: 15, timedMs: 1_000 },
        "9": { ms: 50, turns: 1 }
      },
      [
        ["3", 0, 7_100],
        ["9", 7_100, 7_150]
      ]
    ],
    [
      // As an RTX 4090 did it: a step takes 341 ms, and the second is told 108 ms after the one that waited for the model.
      "are timed from their second step on, which comes too soon after a first one that loaded",
      [
        [0, executing("3")],
        ["4084 millis", progress("3", 1, 4)],
        ["108 millis", progress("3", 2, 4)],
        ["341 millis", progress("3", 3, 4)],
        ["341 millis", progress("3", 4, 4)],
        ["256 millis", succeeded]
      ],
      { "3": { ms: 5_130, turns: 1, steps: 4, firstStepMs: 4_084, timedSteps: 2, timedMs: 682 } },
      [["3", 0, 5_130]]
    ],
    [
      "are timed by the first word of each step, when ComfyUI tells of some twice or of two at once",
      [
        [0, executing("3")],
        ["4 seconds", progress("3", 1, 4)],
        ["10 millis", progress("3", 1, 4)],
        ["1 second", progress("3", 2, 4)],
        ["1 second", progress("3", 3, 4)],
        [0, progress("3", 4, 4)],
        ["10 millis", progress("3", 4, 4)],
        ["1 second", succeeded]
      ],
      { "3": { ms: 7_020, turns: 1, steps: 4, firstStepMs: 4_000, timedSteps: 2, timedMs: 1_000 } },
      [["3", 0, 7_020]]
    ],
    [
      "are timed from the last step of the first word, when that is of two at once",
      [
        [0, executing("3")],
        ["4 seconds", progress("3", 1, 3)],
        [0, progress("3", 2, 3)],
        ["1 second", progress("3", 3, 3)],
        ["1 second", succeeded]
      ],
      { "3": { ms: 6_000, turns: 1, steps: 3, firstStepMs: 4_000, timedSteps: 1, timedMs: 1_000 } },
      [["3", 0, 6_000]]
    ],
    [
      "are told at once when their messages came together, which are read some microseconds apart",
      [
        [0, executing("3")],
        ["4 seconds", progress("3", 1, 4)],
        ["1 second", progress("3", 2, 4)],
        ["60 micros", progress("3", 3, 4)],
        ["1 second", progress("3", 4, 4)],
        [0, executing("5")],
        ["1 second", progress("5", 1, 2)],
        ["60 micros", progress("5", 2, 2)],
        ["1 second", succeeded]
      ],
      {
        "3": { ms: 6_000.1, turns: 1, steps: 4, firstStepMs: 4_000, timedSteps: 1, timedMs: 1_000.1 },
        "5": { ms: 2_000.1, turns: 1, steps: 2, firstStepMs: 1_000, timedSteps: 0, timedMs: 0 }
      },
      [
        ["3", 0, 6_000.1],
        ["5", 6_000.1, 8_000.1]
      ]
    ],
    [
      "ran several times in a loop, beside the node that starts it",
      [
        [0, reported({ "8": "running", [turn(1)]: ["running", "3"] })],
        ["1 second", progress(turn(1), 1, 2)],
        ["1 second", progress(turn(1), 2, 2)],
        [0, reported({ "8": "running", [turn(1)]: ["finished", "3"] })],
        ["1 second", reported({ "8": "running", [turn(2)]: ["running", "3"] })],
        ["1500 millis", progress(turn(2), 1, 2)],
        ["2 seconds", progress(turn(2), 2, 2)],
        [0, reported({ "8": "finished", [turn(2)]: ["finished", "3"] })],
        [0, succeeded]
      ],
      {
        "3": { ms: 5_500, turns: 2, steps: 4, firstStepMs: 1_000, timedSteps: 2, timedMs: 3_000 },
        "8": { ms: 6_500, turns: 1 }
      },
      [
        ["3", 0, 2_000],
        ["3", 3_000, 6_500],
        ["8", 0, 6_500]
      ]
    ],
    [
      "are named by their copies until ComfyUI says which node shows them",
      [
        [0, executing(turn(1))],
        ["1 second", reported({ [turn(1)]: ["running", "3"] })],
        ["1 second", succeeded]
      ],
      { "3": { ms: 2_000, turns: 1 } },
      [["3", 0, 2_000]]
    ],
    [
      "had the steps of a ComfyUI that does not say whose they are",
      [
        [0, executing("3")],
        ["1 second", progress(null, 1, 4)],
        ["1 second", progress(null, 3, 4)],
        [0, succeeded]
      ],
      { "3": { ms: 2_000, turns: 1, steps: 3, firstStepMs: 1_000, timedSteps: 2, timedMs: 1_000 } },
      [["3", 0, 2_000]]
    ],
    [
      "were the ones ComfyUI named, whatever another one reports of itself",
      [
        [0, executing("3")],
        ["1 second", progress("9", 1, 2)],
        ["1 second", succeeded]
      ],
      { "3": { ms: 2_000, turns: 1 } },
      [["3", 0, 2_000]]
    ],
    [
      "had the steps of a copy that a later report left out",
      [
        [0, reported({ [turn(1)]: ["running", "3"] })],
        [0, reported({ [turn(2)]: ["running", "3"] })],
        ["1 second", progress(turn(1), 2, 2)],
        [0, succeeded]
      ],
      { "3": { ms: 1_000, turns: 1, steps: 2, firstStepMs: 1_000, timedSteps: 0, timedMs: 0 } },
      [["3", 0, 1_000]]
    ],
    [
      "are known from their steps when the run was followed late",
      [
        [0, progress("3", 5, 20)],
        ["1 second", progress("3", 9, 20)],
        [0, succeeded]
      ],
      { "3": { ms: 1_000, turns: 1, steps: 9, firstStepMs: 0, timedSteps: 4, timedMs: 1_000 } },
      [["3", 0, 1_000]]
    ],
    [
      "are none of whose steps came before anything was known to run",
      [
        [0, progress(null, 5, 20)],
        [0, succeeded]
      ],
      {},
      []
    ]
  ])("%s", ([, events, nodes, turns]) =>
    Effect.gen(function* () {
      const record = yield* followed(events)
      assert.deepStrictEqual(record.nodes, nodes)
      assert.deepStrictEqual(
        Array.map(record.turns, ({ end, node, start }) => [node, start, end] as const),
        turns
      )
      assert.isUndefined(record.turnsLeftOut)
    })
  )

  it.effect("are counted for a very long loop, though not each of their turns is listed", () =>
    Effect.gen(function* () {
      const loop = Array.flatMap(Array.range(1, 1_100), () => [executing("1"), executing("2")])
      const { nodes, turns, turnsLeftOut } = yield* recordOf(Stream.fromIterable([...loop, succeeded]))
      assert.lengthOf(turns, 2_000)
      assert.strictEqual(turnsLeftOut, 200)
      assert.deepStrictEqual([nodes["1"]?.turns, nodes["2"]?.turns], [1_100, 1_100])
    })
  )
})
