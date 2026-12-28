import { assert, describe, it } from "@effect/vitest"
import { Array, type Duration, Effect, Number, Option, Record, Schema, Stream, String, Struct } from "effect"
import { TestClock } from "effect/testing"
import { ComfyError, ComfySchema, PromptState } from "../src/index.ts"
import { promptId, reported, turn } from "./reported.ts"

const { RunEvent } = ComfySchema

// A report on a node ComfyUI left out: a choice list of over 20 it sends no
// definition for (`null`), and a key of a custom node's own.
const nodeErrors: ComfySchema.NodeErrors = {
  "9": {
    classType: "CheckpointLoaderSimple",
    dependentOutputs: ["9"],
    errors: [
      {
        type: "value_not_in_list",
        message: "Value not in list",
        details: "ckpt_name: 'sd15.ckpt' not in (list of length 31)",
        extraInfo: {
          inputName: "ckpt_name",
          inputConfig: null,
          receivedValue: "sd15.ckpt",
          hint: { folder: "checkpoints" }
        }
      }
    ]
  }
}
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.toCodecJson(PromptState.PromptState)))
const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.toCodecJson(PromptState.PromptState)))

const workflow = {
  "4": { class_type: "CheckpointLoaderSimple", inputs: {} },
  "6": { class_type: "CLIPTextEncode", inputs: { clip: ["4", 1] }, _meta: { title: "Positive" } },
  "3": { class_type: "KSampler", inputs: { model: ["4", 0] }, _meta: { title: "Sampler" } },
  "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
}

type Timed = readonly [at: number, event: ComfySchema.RunEvent]

// The fold after each event, each event arriving at its time.
const foldsOf = (events: ReadonlyArray<Timed>, options?: PromptState.FoldOptions) =>
  Array.mapAccum(events, PromptState.folder(options), (before, [at, event]) => {
    const after = PromptState.step(before, event, at)
    return [after, after]
  })[1]

const timedScan = (events: ReadonlyArray<Timed>, options?: PromptState.FoldOptions) =>
  Array.map(foldsOf(events, options), ({ state }) => state)

// The snapshot after each event, when their times do not matter.
const scanned = (events: ReadonlyArray<ComfySchema.RunEvent>, options?: PromptState.FoldOptions) =>
  timedScan(
    Array.map(events, (event) => [0, event]),
    options
  )

const tagOf = (state: PromptState.PromptState) => Struct.get(state, "_tag")

const { cases, guards } = PromptState

const running = (state: PromptState.PromptState | undefined) =>
  guards.Running(state) ? state : assert.fail(`not running: ${state === undefined ? state : tagOf(state)}`)

const ended = (state: PromptState.PromptState | undefined) =>
  state === undefined || guards.Queued(state) || guards.Running(state) ? assert.fail("not ended") : state

// A step of a node's progress bar.
const step = (nodeId: string, value: number, max: number) =>
  RunEvent.cases.Progress.make({ promptId, nodeId, value, max })

// The node whose progress each new reading shows, and its rate.
const ratesOf = (states: ReadonlyArray<PromptState.PromptState>) =>
  Array.map(
    Array.dedupeAdjacentWith(
      Array.filter(
        Array.map(states, (state) => running(state).progress),
        (progress) => progress !== undefined
      ),
      (a, b) => a === b
    ),
    ({ nodeId, stepsPerSecond }) => [nodeId, stepsPerSecond]
  )

const timing = (elapsedMs: number): PromptState.Timing => ({ startedAt: 10, elapsedMs })

const finishedIn = (events: ReadonlyArray<ComfySchema.RunEvent>) =>
  Array.map(scanned(events), (state) => (guards.Queued(state) ? [] : state.finishedNodes))

/** A node as it starts, reports a step (its value and max) or ends. */
type Told = readonly [node: string, state: "running" | "finished", value?: number, max?: number]

// What ComfyUI sends of them: the states of all the nodes so far, with the bar
// of each, and then the node that starts or its step.
const asComfyUI = (told: ReadonlyArray<Told>): ReadonlyArray<ComfySchema.RunEvent> =>
  Array.flatMap(told, ([node, state, value, max = 1], i) => [
    RunEvent.cases.ProgressState.make({
      promptId,
      nodes: Record.fromEntries(
        Array.map(Array.take(told, i + 1), ([id, reached, at = 0, of = 1]) => [
          id,
          { nodeId: id, displayNodeId: id, realNodeId: id, state: reached, value: at, max: of }
        ])
      )
    }),
    ...(state === "finished"
      ? []
      : [value === undefined ? RunEvent.cases.Executing.make({ promptId, nodeId: node }) : step(node, value, max)])
  ])

// The overall progress after each event, 1 once the prompt has succeeded.
const sharesOf = (events: ReadonlyArray<ComfySchema.RunEvent>, options: PromptState.FoldOptions) =>
  Array.map(scanned(events, options), (state) =>
    guards.Succeeded(state) ? 1 : (running(state).overallProgress ?? assert.fail("no overall progress"))
  )

// Shares as they compare: fractions added up in another order differ in the
// last digits.
const rounded = (shares: ReadonlyArray<number>) => Array.map(shares, (share) => Number.round(share, 9))

const finalOf = <A>(all: ReadonlyArray<A>): A => Option.getOrElse(Array.last(all), () => assert.fail("no snapshot"))

// Each event after the time before it has passed.
const timed = <E = never>(
  events: ReadonlyArray<readonly [after: Duration.Input, event: ComfySchema.RunEvent]>,
  ending: Stream.Stream<never, E> = Stream.empty
): Stream.Stream<ComfySchema.RunEvent, E> =>
  Stream.concat(
    Stream.mapEffect(Stream.fromIterable(events), ([after, event]) => Effect.as(TestClock.adjust(after), event)),
    ending
  )

describe("PromptState", () => {
  it("folds a full RunEvent lifecycle into snapshots", () => {
    const outputs: ComfySchema.Outputs = { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } }
    const states = timedScan([
      [0, RunEvent.cases.Queued.make({ promptId, queueNumber: 3, nodeErrors })],
      [10, RunEvent.cases.Started.make({ promptId })],
      [20, RunEvent.cases.Cached.make({ promptId, nodes: ["4", "6"] })],
      [30, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [40, step("3", 5, 20)],
      [50, RunEvent.cases.Preview.make({ promptId, nodeId: "3", format: "jpeg", image: new Uint8Array([1, 2, 3]) })],
      [60, RunEvent.cases.Executing.make({ promptId, nodeId: "8" })],
      [70, RunEvent.cases.Executed.make({ promptId, nodeId: "9", output: { text: ["so far"] } })],
      [80, RunEvent.cases.Succeeded.make({ promptId, outputs })]
    ])
    const run = {
      promptId,
      queueNumber: 3,
      nodeErrors,
      cachedNodes: ["4", "6"],
      finishedNodes: [],
      nodeMs: {},
      nodes: {},
      previewCount: 0,
      outputs: {}
    }
    const sampler = { nodeId: "3", startedAt: 30 }
    const progress = { nodeId: "3", value: 5, max: 20 }
    const after = { ...run, finishedNodes: ["3"], nodeMs: { "3": 30 }, previewCount: 1 }
    assert.deepStrictEqual(states, [
      { _tag: "Queued", promptId, queueNumber: 3, nodeErrors },
      { _tag: "Running", ...run, cachedNodes: [], timing: timing(0) },
      { _tag: "Running", ...run, timing: timing(10) },
      { _tag: "Running", ...run, timing: timing(20), activeNode: sampler },
      { _tag: "Running", ...run, timing: timing(30), activeNode: sampler, progress },
      { _tag: "Running", ...run, timing: timing(40), activeNode: sampler, progress, previewCount: 1 },
      // Moving to a new node clears the previous node's progress bar.
      { _tag: "Running", ...after, timing: timing(50), activeNode: { nodeId: "8", startedAt: 60 } },
      {
        _tag: "Running",
        ...after,
        timing: timing(60),
        activeNode: { nodeId: "8", startedAt: 60 },
        outputs: { "9": { text: ["so far"] } }
      },
      {
        _tag: "Succeeded",
        ...after,
        timing: timing(70),
        finishedNodes: ["3", "8"],
        nodeMs: { "3": 30, "8": 20 },
        outputs
      }
    ])
  })

  it.effect("folds ProgressState events into cumulative per-node progress (including subgraph fields)", () =>
    Effect.gen(function* () {
      const inner = { nodeId: "10:3", max: 20, displayNodeId: "10", parentNodeId: "10", realNodeId: "3" }
      const states = scanned([
        RunEvent.cases.ProgressState.make({ promptId, nodes: { "10:3": { ...inner, value: 4, state: "running" } } }),
        RunEvent.cases.ProgressState.make({
          promptId,
          nodes: { "9": { nodeId: "9", value: 0, max: 1, state: "running" } }
        })
      ])
      assert.deepStrictEqual(running(states[0]).nodes, { "10:3": { ...inner, value: 4, state: "running" } })
      const last = running(states[1])
      assert.deepStrictEqual(last.nodes, {
        "9": { nodeId: "9", value: 0, max: 1, state: "running" },
        "10:3": { ...inner, value: 4, state: "running" }
      })
      assert.deepStrictEqual(yield* decodeJson(yield* encodeJson(last)), last)
    })
  )

  it("records RunFailed and RunInterrupted terminal states", () => {
    const sampling = finalOf(
      foldsOf(
        [
          [100, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
          [200, step("3", 2, 4)]
        ],
        { workflow }
      )
    )
    const run = {
      promptId,
      cachedNodes: [],
      finishedNodes: [],
      nodeMs: { "3": 400 },
      nodes: {},
      previewCount: 0,
      outputs: {},
      timing: { startedAt: 100, elapsedMs: 400 },
      overallProgress: running(sampling.state).overallProgress
    }
    const failure = {
      nodeId: "3",
      classType: "KSampler",
      exceptionType: "RuntimeError",
      message: "CUDA out of memory"
    }
    assert.deepStrictEqual(
      PromptState.fail(sampling, new ComfyError.RunFailed({ promptId, ...failure }), 500).state,
      cases.Failed.make({ ...run, failure })
    )
    assert.deepStrictEqual(
      PromptState.fail(sampling, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }), 500).state,
      cases.Interrupted.make({ ...run, interruptedNodeId: "3" })
    )
  })

  it("constructs terminal states from HistoryEntry variants", () => {
    const outputs: ComfySchema.Outputs = { "9": { text: ["ok"] } }
    const { HistoryEntry } = ComfySchema
    const of = { promptId, queueNumber: 2, outputs }
    const run = { ...of, cachedNodes: [], finishedNodes: [], nodeMs: {}, nodes: {}, previewCount: 0 }
    assert.deepStrictEqual(PromptState.fromHistory(HistoryEntry.cases.Succeeded.make(of)), cases.Succeeded.make(run))
    assert.deepStrictEqual(
      PromptState.fromHistory(HistoryEntry.cases.Failed.make({ ...of, nodeId: "3", message: "boom" })),
      cases.Failed.make({ ...run, failure: { nodeId: "3", message: "boom" } })
    )
    assert.deepStrictEqual(
      PromptState.fromHistory(HistoryEntry.cases.Interrupted.make({ ...of, nodeId: "7" })),
      cases.Interrupted.make({ ...run, interruptedNodeId: "7" })
    )
  })

  it.effect("folds a RunEvent stream and round-trips through JSON for hydration, validation report included", () =>
    Effect.gen(function* () {
      const stream = PromptState.fold(
        Stream.make(
          ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 0, nodeErrors }),
          ComfySchema.RunEvent.cases.Preview.make({
            promptId,
            nodeId: "3",
            format: "png",
            image: new Uint8Array([0x89, 0x50])
          }),
          ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
        )
      )
      const collected = yield* Stream.runCollect(stream)
      assert.deepStrictEqual(
        Array.map(collected, (state) => tagOf(state)),
        ["Queued", "Running", "Succeeded"]
      )
      const last = finalOf(collected)
      assert.deepStrictEqual(last.nodeErrors, nodeErrors)
      const json = yield* encodeJson(last)
      const restored = yield* decodeJson(json)
      assert.deepStrictEqual(restored, last)
    })
  )

  it.effect(
    "folds RunFailed and RunInterrupted stream errors into terminal snapshots while passing other errors through",
    () =>
      Effect.gen(function* () {
        const failedStream = PromptState.fold(
          Stream.concat(
            Stream.make(ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" })),
            Stream.fail(
              new ComfyError.RunFailed({
                promptId,
                nodeId: "3",
                classType: "KSampler",
                exceptionType: "RuntimeError",
                message: "CUDA out of memory"
              })
            )
          )
        )
        const failedStates = yield* Stream.runCollect(failedStream)
        assert.deepStrictEqual(
          Array.map(failedStates, (state) => (guards.Failed(state) ? state.failure : tagOf(state))),
          [
            "Running",
            {
              nodeId: "3",
              classType: "KSampler",
              exceptionType: "RuntimeError",
              message: "CUDA out of memory"
            }
          ]
        )

        const interruptedStream = PromptState.fold(
          Stream.concat(
            Stream.make(ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "7" })),
            Stream.fail(new ComfyError.RunInterrupted({ promptId, nodeId: "7" }))
          )
        )
        const interruptedStates = yield* Stream.runCollect(interruptedStream)
        assert.deepStrictEqual(
          Array.map(interruptedStates, (state) => (guards.Interrupted(state) ? state.interruptedNodeId : tagOf(state))),
          ["Running", "7"]
        )

        const transportError = new ComfyError.ComfyRequestError({
          reason: new ComfyError.ComfyUnreachable()
        })
        const propagated = yield* Stream.runCollect(PromptState.fold(Stream.fail(transportError))).pipe(Effect.flip)
        assert.strictEqual(propagated, transportError)
      })
  )

  it.effect("tells nothing before the first event, so a prompt that does not exist has no snapshot", () =>
    Effect.gen(function* () {
      const seen: Array<string> = []
      const states = PromptState.fold(Stream.fail(new ComfyError.PromptNotFound({ promptId }))).pipe(
        Stream.tap((state) => Effect.sync(() => seen.push(tagOf(state))))
      )
      // A page rendered on a server takes the first snapshot and stops.
      const first = yield* Effect.flip(Stream.runHead(states))
      assert.instanceOf(first, ComfyError.PromptNotFound)
      assert.deepStrictEqual(seen, [])
    })
  )

  it("names the running node from the workflow, and forgets it when the node changes or the prompt ends", () => {
    const states = scanned(
      [
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
        RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 2 }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "9" }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "12:3" }),
        RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
      ],
      { workflow }
    )
    assert.deepStrictEqual(
      Array.map(Array.dropRight(states, 1), (state) => running(state).activeNode),
      [
        { nodeId: "3", classType: "KSampler", title: "Sampler", startedAt: 0 },
        { nodeId: "3", classType: "KSampler", title: "Sampler", startedAt: 0 },
        // A node without a title.
        { nodeId: "9", classType: "SaveImage", startedAt: 0 },
        // A node the workflow does not have, as one ComfyUI expanded at run time.
        { nodeId: "12:3", startedAt: 0 }
      ]
    )
    assert.strictEqual(tagOf(finalOf(states)), "Succeeded")
  })

  it("takes the workflow of the Queued event when it has one", () => {
    const [, named] = scanned([
      RunEvent.cases.Queued.make({ promptId, queueNumber: 1, workflow }),
      RunEvent.cases.Executing.make({ promptId, nodeId: "3" })
    ])
    assert.strictEqual(running(named).activeNode?.title, "Sampler")
    assert.strictEqual(running(named).overallProgress, 0)
  })

  it("lists the nodes that ran to the end, without the cached ones", () => {
    const succeeded = RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
    assert.deepStrictEqual(
      finishedIn([
        RunEvent.cases.Cached.make({ promptId, nodes: ["4"] }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
        // ComfyUI reports the cached node finished too.
        reported({ "4": "finished", "3": "finished" }),
        reported({ "4": "finished", "3": "finished", "8": "running" }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "8" }),
        // It ends with the prompt, when the report of its end got lost.
        succeeded
      ]),
      [[], [], ["3"], ["3"], ["3"], ["3", "8"]]
    )
    // From a version that sends no reports.
    assert.deepStrictEqual(
      finishedIn([
        RunEvent.cases.Cached.make({ promptId, nodes: ["4"] }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "8" }),
        succeeded
      ]),
      [[], [], ["3"], ["3", "8"]]
    )
  })

  it("weighs the overall progress by steps without moving it back, counting cached nodes as done", () => {
    const events = [
      RunEvent.cases.Started.make({ promptId }),
      RunEvent.cases.Cached.make({ promptId, nodes: ["4"] }),
      RunEvent.cases.Executing.make({ promptId, nodeId: "6" }),
      // The encoder reports no steps: it counts once.
      RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
      // The sampler's 4 steps share what is left of the bar with the one node after it.
      step("3", 1, 4),
      step("3", 3, 4),
      // A node the workflow does not have moves nothing, and ends the sampler a step early.
      RunEvent.cases.Executing.make({ promptId, nodeId: "12:3" }),
      step("12:3", 5, 10),
      RunEvent.cases.Executing.make({ promptId, nodeId: "9" }),
      RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
    ]
    assert.deepStrictEqual(rounded(sharesOf(events, { workflow })), [0, 0.25, 0.25, 0.5, 0.6, 0.8, 0.9, 0.9, 0.9, 1])

    // Without the workflow there is none.
    assert.notProperty(finalOf(scanned([RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })])), "overallProgress")
  })

  it("keeps the overall progress when the running node's bar goes away before its end", () => {
    const steps = [
      RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
      RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 100 })
    ]
    const shareAfter = (event: ComfySchema.RunEvent) => finalOf(sharesOf([...steps, event], { workflow }))
    const share = finalOf(sharesOf(steps, { workflow }))
    assert.closeTo(share, 2 / 103, 1e-9)
    assert.strictEqual(shareAfter(RunEvent.cases.Executing.make({ promptId, nodeId: "3" })), share)
    assert.strictEqual(shareAfter(RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 0, max: 0 })), share)
    assert.strictEqual(shareAfter(RunEvent.cases.Progress.make({ promptId, nodeId: "12:3", value: 1, max: 4 })), share)
  })

  it("takes a bar that names no node for the running node's", () => {
    const states = timedScan(
      [
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        [1000, step("3", 1, 4)],
        [2000, RunEvent.cases.Progress.make({ promptId, nodeId: null, value: 3, max: 4 })]
      ],
      { workflow }
    )
    const last = running(finalOf(states))
    assert.deepStrictEqual(last.progress, { nodeId: "3", value: 3, max: 4, stepsPerSecond: 2 })
    // Three of the sampler's four steps, beside the three other nodes.
    assert.closeTo(last.overallProgress ?? -1, 3 / 7, 1e-9)

    // Before any node is named there is none it could be of.
    const unnamed = scanned([RunEvent.cases.Progress.make({ promptId, nodeId: null, value: 3, max: 4 })])
    assert.deepStrictEqual(running(unnamed[0]).progress, { value: 3, max: 4 })
  })

  it("names and weighs the node a watch that began mid-run first hears of, and counts Cached as running", () => {
    const watched = running(finalOf(scanned([step("3", 3, 4)], { workflow })))
    assert.deepStrictEqual(watched.activeNode, {
      nodeId: "3",
      classType: "KSampler",
      title: "Sampler",
      startedAt: 0
    })
    assert.closeTo(watched.overallProgress ?? -1, 3 / 7, 1e-9)
    // One report tells it of two nodes that ended and of a step of the third.
    const report = Array.takeRight(
      asComfyUI([
        ["4", "finished"],
        ["6", "finished"],
        ["3", "running", 1, 4]
      ]),
      2
    )
    // Half the nodes, then one of the 5 pieces of work in the other half.
    assert.deepStrictEqual(rounded(sharesOf(report, { workflow })), [0.6, 0.6])
    assert.strictEqual(tagOf(finalOf(scanned([RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })]))), "Running")
  })

  it("counts the steps of every node that runs at the same time in the overall progress", () => {
    const three = Struct.pick(workflow, ["4", "6", "3"])
    const events = asComfyUI([
      ["4", "running"],
      ["4", "running", 1, 4],
      ["6", "running"],
      ["6", "running", 1, 10],
      ["4", "running", 2, 4],
      ["6", "running", 2, 10],
      ["4", "running", 3, 4],
      ["6", "running", 3, 10],
      ["4", "running", 4, 4],
      ["6", "running", 4, 10],
      ["4", "finished", 4, 4],
      ["6", "running", 10, 10]
    ])
    const shares = sharesOf(events, { workflow: three })
    // The first of 4 steps, beside two nodes not started. Then 14 are left: 3
    // of "4", the 10 of "6", and one for "3".
    const [first, each] = [1 / 6, 5 / 6 / 14]
    const atSteps = Array.map(
      Array.filter(Array.zip(events, shares), ([event]) => !RunEvent.guards.ProgressState(event)),
      ([, share]) => share
    )
    const counted = [1, 2, 3, 4, 5, 6, 7, 13]
    assert.deepStrictEqual(
      rounded(atSteps),
      rounded([0, first, first, ...Array.map(counted, (steps) => first + steps * each)])
    )
    Array.forEach(Array.zip(shares, Array.drop(shares, 1)), ([before, after]) => assert.isAtMost(before, after))
  })

  it("gives a run of one node at a time the same overall progress with ComfyUI's states and without", () => {
    const events = [
      ...asComfyUI([
        ["4", "running"],
        ["4", "finished"],
        ["6", "running"],
        // Two bars, one after the other.
        ["6", "running", 1, 2],
        ["6", "running", 2, 2],
        ["6", "running", 1, 2],
        ["6", "finished", 2, 2],
        ["3", "running"],
        ["3", "running", 1, 4],
        ["3", "running", 3, 4],
        ["3", "finished", 4, 4],
        ["9", "running"]
      ]),
      RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
    ]
    const isState = (event: ComfySchema.RunEvent) => RunEvent.guards.ProgressState(event)
    const withStates = Array.filter(Array.zip(events, sharesOf(events, { workflow })), ([event]) => !isState(event))
    const without = sharesOf(
      Array.filter(events, (event) => !isState(event)),
      { workflow }
    )
    assert.deepStrictEqual(
      Array.map(withStates, ([, share]) => share),
      without
    )
  })

  it("counts a node in a loop once in the overall progress, when the loop has ended", () => {
    const looped = {
      "8": { class_type: "Loop", inputs: {} },
      "3": { class_type: "KSampler", inputs: {} },
      "9": { class_type: "SaveImage", inputs: {} }
    }
    const shares = sharesOf(
      [
        reported({ "8": "running" }),
        reported({ "8": "running", [turn(0)]: ["running", "3"] }),
        RunEvent.cases.Executing.make({ promptId, nodeId: turn(0) }),
        step(turn(0), 1, 2),
        reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["running", "3"] }),
        RunEvent.cases.Executing.make({ promptId, nodeId: turn(1) }),
        step(turn(1), 2, 2),
        reported({ "8": "finished", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "9" })
      ],
      { workflow: looped }
    )
    assert.deepStrictEqual(rounded(shares), rounded([0, 0, 0, 0, 0, 0, 0, 2 / 3, 2 / 3]))
  })

  it("counts no step twice when ComfyUI names the node again, as it does after a reconnect", () => {
    const events = [
      ...asComfyUI([
        ["3", "running"],
        ["3", "running", 2, 4]
      ]),
      RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
      ...asComfyUI([["3", "running", 3, 4]])
    ]
    // Of the sampler's four steps and the three other nodes.
    assert.deepStrictEqual(rounded(sharesOf(events, { workflow })), rounded([0, 0, 2 / 7, 2 / 7, 2 / 7, 3 / 7, 3 / 7]))
  })

  it("counts the steps a state reports of a node whose own step was sent before", () => {
    const events = asComfyUI([
      ["3", "running", 1, 10],
      ["3", "running", 9, 10]
    ])
    // The last step itself is still to come. Of ten steps and the three other nodes.
    assert.deepStrictEqual(
      rounded(sharesOf(Array.dropRight(events, 1), { workflow })),
      rounded([1 / 13, 1 / 13, 9 / 13])
    )
  })

  it("keeps what the run has done when ComfyUI's queue is told again", () => {
    const queued = RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })
    const states = scanned(
      [
        queued,
        RunEvent.cases.Executing.make({ promptId, nodeId: "4" }),
        RunEvent.cases.Executed.make({ promptId, nodeId: "4", output: { text: ["so far"] } }),
        RunEvent.cases.Preview.make({ promptId, nodeId: "4", format: "jpeg", image: new Uint8Array([1]) }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
        step("3", 2, 4),
        queued,
        RunEvent.cases.Started.make({ promptId })
      ],
      { workflow }
    )
    assert.deepStrictEqual(states[6], states[0])
    assert.deepStrictEqual(states[7], states[5])
  })

  it("starts afresh, but for the workflow, when the stream goes on with another prompt", () => {
    // As a client that runs a prompt again when it is out of memory gives.
    const next = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000002")
    const first: ReadonlyArray<Timed> = [
      [0, RunEvent.cases.Queued.make({ promptId, queueNumber: 1, nodeErrors })],
      [10, RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })],
      [20, reported({ "4": "finished", "6": "finished", "3": "running" })],
      [30, step("3", 2, 4)]
    ]
    const second: ReadonlyArray<Timed> = [
      [100, RunEvent.cases.Queued.make({ promptId: next, queueNumber: 2 })],
      [110, RunEvent.cases.Executing.make({ promptId: next, nodeId: "4" })]
    ]
    const folds = foldsOf([...first, ...second], { workflow })
    assert.deepStrictEqual(Array.drop(folds, first.length), foldsOf(second, { workflow }))
    // One that is refused before any event of its own shows nothing of the first either.
    const error = new ComfyError.RunFailed({ promptId: next, message: "Out of memory" })
    const [before] = Array.takeRight(foldsOf(first, { workflow }), 1)
    assert.deepStrictEqual(
      PromptState.fail(before ?? assert.fail("no snapshot"), error, 100),
      PromptState.fail(PromptState.folder({ workflow }), error, 100)
    )
  })

  it("times the prompt from when it started, and the running node's steps from its first", () => {
    const states = timedScan([
      [1000, RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
      [1500, RunEvent.cases.Started.make({ promptId })],
      [2000, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      // Loading the model came before the first step, which the rate counts from.
      [4000, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 10 })],
      [6000, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 5, max: 10 })],
      [6500, RunEvent.cases.Preview.make({ promptId, nodeId: "3", format: "jpeg", image: new Uint8Array([1]) })],
      // The bar starts again: so does its rate.
      [7000, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 10 })],
      [8000, RunEvent.cases.Executing.make({ promptId, nodeId: "9" })],
      [9000, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
    ])
    assert.deepStrictEqual(
      Array.map(Array.drop(states, 1), (state) =>
        guards.Running(state)
          ? [state.timing.elapsedMs, state.progress?.stepsPerSecond]
          : [ended(state).timing?.elapsedMs, undefined]
      ),
      [
        [0, undefined],
        [500, undefined],
        [2500, undefined],
        [4500, 2],
        [5000, 2],
        [5500, undefined],
        [6500, undefined],
        [7500, undefined]
      ]
    )
    assert.strictEqual(ended(finalOf(states)).timing?.startedAt, 1500)

    // A watch that began while the prompt ran starts the clock at the first event that shows it running.
    const watched = timedScan([
      [5000, RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
      [5200, step("3", 7, 10)]
    ])
    assert.deepStrictEqual(running(finalOf(watched)).timing, { startedAt: 5200, elapsedMs: 0 })

    // One that saw only the end does not know when the prompt ran.
    const over = timedScan([
      [5000, RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
      [9000, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
    ])
    assert.isUndefined(ended(finalOf(over)).timing)
  })

  it("gives the rate of the node whose progress it shows, over that node's own steps, while others report theirs", () => {
    const states = timedScan([
      [0, reported({ "1": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "1" })],
      [1000, step("1", 1, 10)],
      // A node that starts beside it takes nothing from its rate.
      [1500, reported({ "1": "running", "2": "running" })],
      [1500, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
      [2000, step("1", 3, 10)],
      [2500, step("2", 1, 4)],
      [4000, step("1", 7, 10)],
      [4500, step("2", 2, 4)],
      [5000, reported({ "1": "finished", "2": "running" })],
      [6500, step("2", 3, 4)]
    ])
    assert.deepStrictEqual(ratesOf(states), [
      ["1", undefined],
      ["1", 2],
      ["2", undefined],
      ["1", 2],
      ["2", 0.5],
      ["2", 0.5]
    ])
  })

  it("shows no bar of a node that has ended beside the node that runs", () => {
    const states = scanned([
      reported({ "3": "running" }),
      step("3", 2, 2),
      reported({ "3": "finished" }),
      reported({ "3": "finished", "8": "running" })
    ])
    assert.deepStrictEqual(
      Array.map(states, (state) => {
        const { activeNode, progress } = running(state)
        return [activeNode?.nodeId, progress?.nodeId]
      }),
      [
        ["3", undefined],
        ["3", "3"],
        [undefined, undefined],
        ["8", undefined]
      ]
    )
  })

  it("gives each turn of a loop its own rate when turns overlap", () => {
    const both = { [turn(0)]: ["running", "3"], [turn(1)]: ["running", "3"] } as const
    const states = timedScan([
      [0, reported({ [turn(0)]: ["running", "3"] })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: turn(0) })],
      [100, reported(both)],
      [100, RunEvent.cases.Executing.make({ promptId, nodeId: turn(1) })],
      [1000, step(turn(0), 1, 8)],
      [1500, step(turn(1), 1, 8)],
      [2000, step(turn(0), 5, 8)],
      [2500, step(turn(1), 2, 8)],
      [3000, reported({ [turn(0)]: ["finished", "3"], [turn(1)]: ["running", "3"] })],
      [3500, step(turn(1), 3, 8)]
    ])
    assert.deepStrictEqual(ratesOf(states), [
      [turn(0), undefined],
      [turn(1), undefined],
      [turn(0), 4],
      [turn(1), 1],
      [turn(1), 1]
    ])
  })

  it("goes on with a node's rate when ComfyUI names the node again, as it does after a reconnect", () => {
    const states = timedScan([
      [0, reported({ "3": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [1000, step("3", 1, 10)],
      [2000, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [5000, step("3", 9, 10)]
    ])
    assert.deepStrictEqual(ratesOf(states), [
      ["3", undefined],
      ["3", 2]
    ])
  })

  it("gives each node its own rate beside a loop, whose turns each have a bar", () => {
    // "1" reports a step in each turn of a loop over "3".
    const turns = Array.makeBy(50, (n) => {
      const at = n * 1000
      const before = Record.fromEntries(Array.makeBy(n, (i) => [turn(i), ["finished", "3"]] as const))
      return [
        [at, reported({ "1": "running", ...before, [turn(n)]: ["running", "3"] })],
        [at, RunEvent.cases.Executing.make({ promptId, nodeId: turn(n) })],
        [at + 200, step(turn(n), 1, 3)],
        [at + 300, step("1", n + 1, 50)],
        [at + 700, step(turn(n), 2, 3)],
        [at + 900, reported({ "1": "running", ...before, [turn(n)]: ["finished", "3"] })]
      ] as const
    })
    assert.deepStrictEqual(Array.takeRight(ratesOf(timedScan(Array.flatten(turns))), 3), [
      [turn(49), undefined],
      ["1", 1],
      [turn(49), 2]
    ])
  })

  it("times each node from its start to the next node's, or the prompt's end, when ComfyUI reports no states", () => {
    const states = timedScan([
      [1000, RunEvent.cases.Started.make({ promptId })],
      [1100, RunEvent.cases.Cached.make({ promptId, nodes: ["5"] })],
      [1200, RunEvent.cases.Executing.make({ promptId, nodeId: "4" })],
      [3200, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [3700, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 2 })],
      // Told again of the node that runs, it runs on.
      [4000, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [8200, RunEvent.cases.Executing.make({ promptId, nodeId: "9" })],
      // A node run a second time, as one that expands into others is.
      [8300, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [8400, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
    ])
    assert.deepStrictEqual(
      Array.map(Array.dropRight(states, 1), (state) => {
        const { activeNode, nodeMs } = running(state)
        return [activeNode?.nodeId, activeNode?.startedAt, nodeMs]
      }),
      [
        [undefined, undefined, {}],
        [undefined, undefined, {}],
        ["4", 1200, {}],
        ["3", 3200, { "4": 2000 }],
        ["3", 3200, { "4": 2000 }],
        ["3", 3200, { "4": 2000 }],
        ["9", 8200, { "4": 2000, "3": 5000 }],
        ["3", 8300, { "4": 2000, "3": 5000, "9": 100 }]
      ]
    )
    assert.deepStrictEqual(ended(finalOf(states)).nodeMs, { "4": 2000, "3": 5100, "9": 100 })
  })

  it("times nodes that run at the same time apart, and counts none finished while it runs", () => {
    // Two nodes that call an API, which ComfyUI starts one after the other and
    // waits for together, then one that takes both their results.
    const states = timedScan([
      [0, reported({ "1": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "1" })],
      [10, reported({ "1": "running", "2": "running" })],
      [10, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
      [5000, reported({ "1": "running", "2": "finished" })],
      [30_000, reported({ "1": "finished", "2": "finished" })],
      [30_001, reported({ "1": "finished", "2": "finished", "3": "running" })],
      [30_001, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [31_001, reported({ "1": "finished", "2": "finished", "3": "finished" })],
      [31_050, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
    ])
    const both = running(states[3])
    assert.deepStrictEqual(both.activeNode, { nodeId: "2", startedAt: 10 })
    assert.deepStrictEqual(both.finishedNodes, [])
    // The one ComfyUI named last has ended, and the other runs on.
    const one = running(states[4])
    assert.deepStrictEqual(one.activeNode, { nodeId: "1", startedAt: 0 })
    assert.deepStrictEqual(one.finishedNodes, ["2"])
    assert.isUndefined(running(states[5]).activeNode)
    const last = ended(finalOf(states))
    assert.deepStrictEqual(last.nodeMs, { "1": 30_000, "2": 4990, "3": 1000 })
    assert.deepStrictEqual(last.finishedNodes, ["2", "1", "3"])
  })

  it("ends a node's time when ComfyUI reports it finished, not when the next one starts", () => {
    const folds = foldsOf([
      [0, reported({ "5": "finished", "4": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "4" })],
      [1000, reported({ "5": "finished", "4": "finished" })],
      [9000, reported({ "5": "finished", "4": "finished", "3": "running" })],
      [9000, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })]
    ])
    const last = finalOf(folds)
    // The node that came from the cache, "5", never ran.
    assert.deepStrictEqual(running(last.state).nodeMs, { "4": 1000 })
    assert.isUndefined(running(folds[2]?.state).activeNode)
    // A failure ends the time of the one it stopped.
    const error = new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" })
    assert.deepStrictEqual(PromptState.fail(last, error, 9500).state.nodeMs, { "4": 1000, "3": 500 })
  })

  it("adds up the copies a loop makes of a node, under the workflow's node", () => {
    // "8" starts a loop over "3", and runs until every turn of it has.
    const looped = { "8": { class_type: "Loop", inputs: {} }, "3": { class_type: "KSampler", inputs: {} } }
    const events: ReadonlyArray<Timed> = [
      [0, reported({ "8": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "8" })],
      [100, reported({ "8": "running", [turn(0)]: ["running", "3"] })],
      [100, RunEvent.cases.Executing.make({ promptId, nodeId: turn(0) })],
      [1100, reported({ "8": "running", [turn(0)]: ["finished", "3"] })],
      [1200, reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["running", "3"] })],
      [1200, RunEvent.cases.Executing.make({ promptId, nodeId: turn(1) })],
      [3200, reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })],
      [3300, reported({ "8": "finished", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })]
    ]
    const states = timedScan(events, { workflow: looped })
    // The copy goes by the node of the workflow it is one of.
    assert.deepStrictEqual(running(states[6]).activeNode, { nodeId: "3", classType: "KSampler", startedAt: 1200 })
    assert.deepStrictEqual(running(finalOf(states)).nodeMs, { "3": 3000, "8": 3300 })
    // A watch that began during a turn knew the copy by its own id at first.
    const watched = timedScan([
      [500, RunEvent.cases.Progress.make({ promptId, nodeId: turn(0), value: 1, max: 4 })],
      [600, reported({ "8": "running", [turn(0)]: ["running", "3"] })],
      [1100, reported({ "8": "running", [turn(0)]: ["finished", "3"] })]
    ])
    assert.deepStrictEqual(running(finalOf(watched)).nodeMs, { "3": 600 })
  })

  it("counts a node that expands into others once, over the time they took", () => {
    const states = timedScan([
      [0, reported({ "7": "running" })],
      [50, reported({ "7": "running", "7.0.0.a": ["running", "7"] })],
      [950, reported({ "7": "running", "7.0.0.a": ["finished", "7"] })],
      [1000, reported({ "7": "finished", "7.0.0.a": ["finished", "7"] })]
    ])
    assert.deepStrictEqual(running(finalOf(states)).nodeMs, { "7": 1000 })
  })

  it("stops the time of a node that waits for an input it asked for", () => {
    // ComfyUI leaves a node that went back to waiting out of its reports.
    const states = timedScan([
      [0, reported({ "2": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
      [10, reported({})],
      [20, reported({ "4": "running" })],
      [20, RunEvent.cases.Executing.make({ promptId, nodeId: "4" })],
      [5020, reported({ "4": "finished" })],
      [5030, reported({ "4": "finished", "2": "running" })],
      [5030, RunEvent.cases.Executing.make({ promptId, nodeId: "2" })],
      [5130, reported({ "4": "finished", "2": "finished" })]
    ])
    assert.deepStrictEqual(running(states[4]).finishedNodes, [])
    const last = running(finalOf(states))
    assert.deepStrictEqual(last.nodeMs, { "2": 110, "4": 5000 })
    assert.deepStrictEqual(last.finishedNodes, ["4", "2"])
  })

  it("times what it can of the nodes that ran while the WebSocket was down", () => {
    // "3" ended while it was down, "8" ran and ended, and "9" started.
    const states = timedScan([
      [0, reported({ "3": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
      [9000, reported({ "3": "finished", "8": "finished", "9": "running" })],
      [9100, reported({ "3": "finished", "8": "finished", "9": "finished" })],
      [9100, RunEvent.cases.Succeeded.make({ promptId, outputs: {} })]
    ])
    const last = ended(finalOf(states))
    assert.deepStrictEqual(last.nodeMs, { "3": 9000, "9": 100 })
    assert.deepStrictEqual(last.finishedNodes, ["3", "8", "9"])
  })

  it("names the node ComfyUI tells of after a reconnect, before it reports on it", () => {
    const states = timedScan(
      [
        [0, reported({ "4": "running" })],
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "4" })],
        [9000, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        [9500, reported({ "4": "finished", "3": "running" })],
        [9900, reported({ "4": "finished", "3": "finished" })]
      ],
      { workflow }
    )
    const sampler = { nodeId: "3", classType: "KSampler", title: "Sampler" }
    assert.deepStrictEqual(running(states[2]).activeNode, sampler)
    assert.deepStrictEqual(running(states[3]).activeNode, { ...sampler, startedAt: 9500 })
    assert.isUndefined(running(finalOf(states)).activeNode)
  })

  it.effect("times a folded stream by Effect's Clock, and names its nodes from the workflow", () =>
    Effect.gen(function* () {
      const events = timed(
        [
          ["0 millis", RunEvent.cases.Started.make({ promptId })],
          ["1 second", RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
          ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })],
          ["1 second", RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 4 })]
        ],
        Stream.fromEffect(
          Effect.andThen(
            TestClock.adjust("1 second"),
            Effect.fail(new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" }))
          )
        )
      )
      const states = yield* Stream.runCollect(PromptState.fold(events, { workflow }))
      const { activeNode, progress, timing: times } = running(states[3])
      assert.strictEqual(activeNode?.title, "Sampler")
      assert.strictEqual(progress?.stepsPerSecond, 2)
      assert.strictEqual(times.elapsedMs, 3000)
      const failed = finalOf(states)
      assert.isTrue(guards.Failed(failed))
      assert.strictEqual(ended(failed).timing?.elapsedMs, 4000)
    })
  )

  it.effect("round-trips a snapshot with every field, and refuses one that cannot be", () =>
    Effect.gen(function* () {
      const last = running(
        finalOf(
          timedScan(
            [
              [0, RunEvent.cases.Queued.make({ promptId, queueNumber: 1, nodeErrors })],
              [10, RunEvent.cases.Executing.make({ promptId, nodeId: "6" })],
              [20, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
              [30, step("3", 1, 4)],
              [40, step("3", 2, 4)]
            ],
            { workflow }
          )
        )
      )
      assert.sameMembers(Struct.keys(last), Struct.keys(cases.Running.fields))
      const json = yield* encodeJson(last)
      assert.deepStrictEqual(yield* decodeJson(json), last)

      const refusal = (from: string, to: string) =>
        Effect.map(Effect.flip(decodeJson(String.replace(json, from, to))), ({ message }) => message)
      assert.include(yield* refusal(`"Running"`, `"Failed"`), `Missing key\n  at ["failure"]`)
      assert.include(yield* refusal(`"overallProgress":0.`, `"overallProgress":2.`), `at ["overallProgress"]`)
      assert.include(yield* refusal(`"elapsedMs":`, `"elapsedMs":-`), `at ["timing"]["elapsedMs"]`)
      assert.include(yield* refusal(`"stepsPerSecond":`, `"stepsPerSecond":-`), `at ["progress"]["stepsPerSecond"]`)
    })
  )

  it.effect("says of a snapshot from before 0.0.13 what it is", () =>
    Effect.gen(function* () {
      const stored = `{"status":"running","promptId":"${promptId}","cachedNodes":[],"currentNodeId":"3","nodes":{},"previewCount":0,"outputs":{}}`
      const { message } = yield* Effect.flip(decodeJson(stored))
      assert.include(message, "One with a status instead was written by effect-comfy 0.0.12 or older")
    })
  )
})
