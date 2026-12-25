import { assert, describe, it } from "@effect/vitest"
import { Array, type Duration, Effect, Exit, Number, Option, Record, Schema, Stream, String, Struct } from "effect"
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

// The snapshot after each event, starting with `initial`.
const scanned = (
  events: ReadonlyArray<ComfySchema.RunEvent>,
  options?: PromptState.ReduceOptions
): ReadonlyArray<PromptState.PromptState> =>
  Array.scan(events, PromptState.initial, (state, event) => PromptState.reduce(state, event, options))

// The snapshot after each event, each event arriving at its time.
const timedScan = (
  events: ReadonlyArray<readonly [at: number, event: ComfySchema.RunEvent]>
): ReadonlyArray<PromptState.PromptState> =>
  Array.scan(events, PromptState.initial, (state, [at, event]) => PromptState.reduce(state, event, { at }))

// A step of a node's progress bar.
const step = (nodeId: string, value: number, max: number) =>
  RunEvent.cases.Progress.make({ promptId, nodeId, value, max })

// The node whose progress each new reading shows, and its rate.
const ratesOf = (states: ReadonlyArray<PromptState.PromptState>) =>
  Array.map(
    Array.dedupeAdjacentWith(
      Array.filter(states, (state) => state.progress !== undefined),
      (a, b) => a.progress === b.progress
    ),
    ({ progress, stepsPerSecond }) => [progress?.nodeId, stepsPerSecond]
  )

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

// The overall progress after each event.
const sharesOf = (events: ReadonlyArray<ComfySchema.RunEvent>, options: PromptState.ReduceOptions) =>
  Array.map(Array.drop(scanned(events, options), 1), (state) => state.overallProgress ?? -1)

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
    const events: ReadonlyArray<ComfySchema.RunEvent> = [
      ComfySchema.RunEvent.cases.Queued.make({ promptId, queueNumber: 3, nodeErrors }),
      ComfySchema.RunEvent.cases.Started.make({ promptId }),
      ComfySchema.RunEvent.cases.Cached.make({ promptId, nodes: ["4", "6"] }),
      ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
      ComfySchema.RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 5, max: 20 }),
      ComfySchema.RunEvent.cases.Preview.make({
        promptId,
        nodeId: "3",
        format: "jpeg",
        image: new Uint8Array([1, 2, 3])
      }),
      ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "8" }),
      ComfySchema.RunEvent.cases.Executed.make({
        promptId,
        nodeId: "9",
        output: { images: [{ filename: "a.png", subfolder: "", type: "output" }] }
      }),
      ComfySchema.RunEvent.cases.Succeeded.make({
        promptId,
        outputs: { "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] } }
      })
    ]

    const states = Array.scan(events, PromptState.initial, (state, event) => PromptState.reduce(state, event))

    assert.strictEqual(states[0]?.status, "idle")
    assert.strictEqual(states[1]?.status, "queued")
    assert.strictEqual(states[1]?.queueNumber, 3)
    assert.deepStrictEqual(states[1]?.nodeErrors, nodeErrors)
    assert.strictEqual(states[2]?.status, "running")
    assert.deepStrictEqual(states[3]?.cachedNodes, ["4", "6"])
    assert.strictEqual(states[4]?.currentNodeId, "3")
    assert.deepStrictEqual(states[5]?.progress, { nodeId: "3", value: 5, max: 20 })
    assert.strictEqual(states[6]?.previewCount, 1)
    // Moving to a new node clears the previous node's progress bar.
    assert.strictEqual(states[7]?.currentNodeId, "8")
    assert.isUndefined(states[7]?.progress)
    assert.deepStrictEqual(states[8]?.outputs, {
      "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] }
    })
    assert.strictEqual(states[9]?.status, "succeeded")
    assert.isUndefined(states[9]?.currentNodeId)
    assert.isUndefined(states[9]?.progress)
    assert.strictEqual(states[9]?.previewCount, 1)
  })

  it.effect("folds ProgressState events into cumulative per-node progress (including subgraph fields)", () =>
    Effect.gen(function* () {
      const first = PromptState.reduce(
        PromptState.initial,
        ComfySchema.RunEvent.cases.ProgressState.make({
          promptId,
          nodes: {
            "10:3": {
              nodeId: "10:3",
              value: 4,
              max: 20,
              state: "running",
              displayNodeId: "10",
              parentNodeId: "10",
              realNodeId: "3"
            }
          }
        })
      )
      assert.strictEqual(first.status, "running")
      assert.deepStrictEqual(
        Record.get(first.nodes, "10:3"),
        Option.some<ComfySchema.NodeProgress>({
          nodeId: "10:3",
          value: 4,
          max: 20,
          state: "running",
          displayNodeId: "10",
          parentNodeId: "10",
          realNodeId: "3"
        })
      )

      const second = PromptState.reduce(
        first,
        ComfySchema.RunEvent.cases.ProgressState.make({
          promptId,
          nodes: {
            "10:3": {
              nodeId: "10:3",
              value: 20,
              max: 20,
              state: "finished",
              displayNodeId: "10",
              parentNodeId: "10",
              realNodeId: "3"
            },
            "9": {
              nodeId: "9",
              value: 0,
              max: 1,
              state: "running"
            }
          }
        })
      )
      assert.strictEqual(Record.keys(second.nodes).length, 2)
      assert.strictEqual(Option.getOrUndefined(Record.get(second.nodes, "10:3"))?.state, "finished")
      assert.strictEqual(Option.getOrUndefined(Record.get(second.nodes, "9"))?.state, "running")

      const restored = yield* decodeJson(yield* encodeJson(second))
      assert.deepStrictEqual(restored, second)
    })
  )

  it("records RunFailed and RunInterrupted terminal states", () => {
    const running = PromptState.reduce(
      PromptState.reduce(PromptState.initial, ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "3" })),
      ComfySchema.RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 10 })
    )

    const failed = PromptState.fail(
      running,
      new ComfyError.RunFailed({
        promptId,
        nodeId: "3",
        classType: "KSampler",
        exceptionType: "RuntimeError",
        message: "CUDA out of memory"
      })
    )
    assert.strictEqual(failed.status, "failed")
    assert.isUndefined(failed.currentNodeId)
    assert.isUndefined(failed.progress)
    assert.deepStrictEqual(failed.failure, {
      nodeId: "3",
      classType: "KSampler",
      exceptionType: "RuntimeError",
      message: "CUDA out of memory"
    })

    const interrupted = PromptState.fail(running, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
    assert.strictEqual(interrupted.status, "interrupted")
    assert.strictEqual(interrupted.interruptedNodeId, "3")
    assert.isUndefined(interrupted.currentNodeId)
    assert.isUndefined(interrupted.progress)
  })

  it("constructs terminal states from HistoryEntry variants", () => {
    const outputs: ComfySchema.Outputs = { "9": { text: ["ok"] } }
    const ok = PromptState.fromHistory(
      ComfySchema.HistoryEntry.cases.Succeeded.make({ promptId, queueNumber: 1, outputs })
    )
    assert.strictEqual(ok.status, "succeeded")
    assert.strictEqual(ok.queueNumber, 1)
    assert.deepStrictEqual(ok.outputs, outputs)

    const err = PromptState.fromHistory(
      ComfySchema.HistoryEntry.cases.Failed.make({
        promptId,
        queueNumber: 2,
        outputs: {},
        nodeId: "3",
        message: "boom"
      })
    )
    assert.strictEqual(err.status, "failed")
    assert.deepStrictEqual(err.failure, { nodeId: "3", message: "boom" })

    const stopped = PromptState.fromHistory(
      ComfySchema.HistoryEntry.cases.Interrupted.make({ promptId, queueNumber: 3, outputs: {}, nodeId: "7" })
    )
    assert.strictEqual(stopped.status, "interrupted")
    assert.strictEqual(stopped.interruptedNodeId, "7")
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
        Array.map(collected, (state) => state.status),
        ["idle", "queued", "running", "succeeded"]
      )
      const last = collected[collected.length - 1]
      assert.isDefined(last)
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
          Array.map(failedStates, (state) => state.status),
          ["idle", "running", "failed"]
        )
        assert.deepStrictEqual(failedStates[failedStates.length - 1]?.failure, {
          nodeId: "3",
          classType: "KSampler",
          exceptionType: "RuntimeError",
          message: "CUDA out of memory"
        })

        const interruptedStream = PromptState.fold(
          Stream.concat(
            Stream.make(ComfySchema.RunEvent.cases.Executing.make({ promptId, nodeId: "7" })),
            Stream.fail(new ComfyError.RunInterrupted({ promptId, nodeId: "7" }))
          )
        )
        const interruptedStates = yield* Stream.runCollect(interruptedStream)
        assert.deepStrictEqual(
          Array.map(interruptedStates, (state) => state.status),
          ["idle", "running", "interrupted"]
        )
        assert.strictEqual(interruptedStates[interruptedStates.length - 1]?.interruptedNodeId, "7")

        const transportError = new ComfyError.ComfyRequestError({
          reason: new ComfyError.ComfyUnreachable()
        })
        const propagated = yield* Stream.runCollect(PromptState.fold(Stream.fail(transportError))).pipe(Effect.flip)
        assert.strictEqual(propagated, transportError)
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
    const names = Array.map(states, ({ currentNodeClass, currentNodeTitle }) => [currentNodeClass, currentNodeTitle])
    assert.deepStrictEqual(names, [
      [undefined, undefined],
      ["KSampler", "Sampler"],
      ["KSampler", "Sampler"],
      // A node without a title.
      ["SaveImage", undefined],
      // A node the workflow does not have, as one ComfyUI expanded at run time.
      [undefined, undefined],
      [undefined, undefined]
    ])

    // Without the workflow the name stays while the node runs, and goes with it.
    const named = states[1] ?? assert.fail("no snapshot")
    const progressed = PromptState.reduce(
      named,
      RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 2 })
    )
    assert.strictEqual(progressed.currentNodeClass, "KSampler")
    const moved = PromptState.reduce(progressed, RunEvent.cases.Executing.make({ promptId, nodeId: "9" }))
    assert.isUndefined(moved.currentNodeClass)
    assert.isUndefined(moved.currentNodeTitle)
  })

  it("lists the nodes that ran to the end, without the cached ones", () => {
    const states = scanned([
      RunEvent.cases.Cached.make({ promptId, nodes: ["4"] }),
      RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
      // ComfyUI reports the cached node finished too.
      RunEvent.cases.ProgressState.make({
        promptId,
        nodes: {
          "4": { nodeId: "4", state: "finished", value: 1, max: 1 },
          "3": { nodeId: "3", state: "finished", value: 20, max: 20 }
        }
      }),
      RunEvent.cases.Executing.make({ promptId, nodeId: "8" }),
      RunEvent.cases.Executing.make({ promptId, nodeId: "9" }),
      RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
    ])
    assert.deepStrictEqual(
      Array.map(states, (state) => state.finishedNodes),
      [undefined, undefined, undefined, ["3"], ["3"], ["3", "8"], ["3", "8", "9"]]
    )
  })

  it("weighs the overall progress by steps without moving it back, counting cached nodes as done", () => {
    const states = scanned(
      [
        RunEvent.cases.Started.make({ promptId }),
        RunEvent.cases.Cached.make({ promptId, nodes: ["4"] }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "6" }),
        // The encoder reports no steps: it counts once.
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
        // The sampler's 4 steps share what is left of the bar with the one node after it.
        RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 }),
        RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 4 }),
        // A node the workflow does not have moves nothing, and ends the sampler a step early.
        RunEvent.cases.Executing.make({ promptId, nodeId: "12:3" }),
        RunEvent.cases.Progress.make({ promptId, nodeId: "12:3", value: 5, max: 10 }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "9" }),
        RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
      ],
      { workflow }
    )
    const shares = Array.map(states, (state) => state.overallProgress ?? -1)
    const expected = [-1, 0, 0.25, 0.25, 0.5, 0.6, 0.8, 0.9, 0.9, 0.9, 1]
    assert.lengthOf(shares, expected.length)
    Array.forEach(Array.zip(shares, expected), ([share, wanted]) => assert.closeTo(share, wanted, 1e-9))
    Array.forEach(Array.zip(shares, Array.drop(shares, 1)), ([before, after]) => assert.isAtMost(before, after))

    // A failure leaves the bar where it was.
    const stopped = PromptState.fail(
      states[6] ?? assert.fail("no snapshot"),
      new ComfyError.RunInterrupted({ promptId, nodeId: "3" })
    )
    assert.closeTo(stopped.overallProgress ?? -1, 0.8, 1e-9)

    // Without the workflow there is none.
    assert.isUndefined(finalOf(scanned([RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })])).overallProgress)
  })

  it("keeps the overall progress when the running node's bar goes away before its end", () => {
    const steps = [
      RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
      RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 100 })
    ]
    const shareAfter = (event: ComfySchema.RunEvent) =>
      finalOf(scanned([...steps, event], { workflow })).overallProgress ?? -1
    const share = finalOf(scanned(steps, { workflow })).overallProgress ?? -1
    assert.closeTo(share, 2 / 103, 1e-9)
    assert.strictEqual(shareAfter(RunEvent.cases.Executing.make({ promptId, nodeId: "3" })), share)
    assert.strictEqual(shareAfter(RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 0, max: 0 })), share)
    assert.strictEqual(shareAfter(RunEvent.cases.Progress.make({ promptId, nodeId: "12:3", value: 1, max: 4 })), share)
  })

  it("takes a bar that names no node for the running node's", () => {
    const states = Array.scan(
      [
        [0, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
        [1000, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })],
        [2000, RunEvent.cases.Progress.make({ promptId, nodeId: null, value: 3, max: 4 })]
      ] as const,
      PromptState.initial,
      (state, [at, event]) => PromptState.reduce(state, event, { at, workflow })
    )
    const last = finalOf(states)
    assert.strictEqual(last.stepsPerSecond, 2)
    // Three of the sampler's four steps, beside the three other nodes.
    assert.closeTo(last.overallProgress ?? -1, 3 / 7, 1e-9)
  })

  it("names and weighs the node a watch that began mid-run first hears of, and counts Cached as running", () => {
    const watched = finalOf(
      scanned([RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 3, max: 4 })], { workflow })
    )
    assert.strictEqual(watched.currentNodeId, "3")
    assert.strictEqual(watched.currentNodeTitle, "Sampler")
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
    assert.strictEqual(finalOf(scanned([RunEvent.cases.Cached.make({ promptId, nodes: ["4"] })])).status, "running")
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
      step("3", 3, 4)
    ]
    // Of the sampler's four steps and the three other nodes.
    assert.deepStrictEqual(rounded(sharesOf(events, { workflow })), rounded([0, 0, 2 / 7, 2 / 7, 2 / 7, 3 / 7]))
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
      Array.map(states, ({ elapsedMs, startedAt, stepsPerSecond }) => [startedAt, elapsedMs, stepsPerSecond]),
      [
        [undefined, undefined, undefined],
        // Still queued.
        [undefined, undefined, undefined],
        [1500, 0, undefined],
        [1500, 500, undefined],
        [1500, 2500, undefined],
        [1500, 4500, 2],
        [1500, 5000, 2],
        [1500, 5500, undefined],
        [1500, 6500, undefined],
        [1500, 7500, undefined]
      ]
    )
    assert.deepStrictEqual(states[5]?.progress, { nodeId: "3", value: 5, max: 10, firstValue: 1, firstAt: 4000 })
    assert.deepStrictEqual(states[7]?.progress, { nodeId: "3", value: 1, max: 10, firstValue: 1, firstAt: 7000 })

    // A watch that began while the prompt ran starts the clock at the first event that shows it running.
    const watched = timedScan([
      [5000, RunEvent.cases.Queued.make({ promptId, queueNumber: 1 })],
      [5200, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 7, max: 10 })]
    ])
    assert.strictEqual(finalOf(watched).startedAt, 5200)

    // A failure ends the clock when it arrives.
    const failed = PromptState.fail(
      states[4] ?? assert.fail("no snapshot"),
      new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" }),
      { at: 10_000 }
    )
    assert.strictEqual(failed.elapsedMs, 8500)
    assert.isUndefined(failed.stepsPerSecond)

    // Without the times there are none.
    const untimed = finalOf(
      scanned([
        RunEvent.cases.Started.make({ promptId }),
        RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 10 }),
        RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 5, max: 10 })
      ])
    )
    assert.isUndefined(untimed.startedAt)
    assert.isUndefined(untimed.elapsedMs)
    assert.isUndefined(untimed.stepsPerSecond)
    assert.deepStrictEqual(untimed.progress, { nodeId: "3", value: 5, max: 10 })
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
    assert.isUndefined(finalOf(states).otherProgress)
  })

  it("keeps the progress of the nodes that run beside the one it shows, and only while they run", () => {
    // "1" reports a step in each turn of a loop over "3".
    const turns = Array.makeBy(50, (n) => {
      const at = n * 1000
      const before = Record.fromEntries(Array.makeBy(n, (i) => [turn(i), ["finished", "3"]] as const))
      const running = reported({ "1": "running", ...before, [turn(n)]: ["running", "3"] })
      const finished = reported({ "1": "running", ...before, [turn(n)]: ["finished", "3"] })
      return [
        [at, running],
        [at, RunEvent.cases.Executing.make({ promptId, nodeId: turn(n) })],
        [at + 200, step(turn(n), 1, 3)],
        [at + 300, step("1", n + 1, 50)],
        [at + 700, step(turn(n), 2, 3)],
        [at + 900, finished]
      ] as const
    })
    const states = timedScan(Array.flatten(turns))
    assert.strictEqual(Math.max(...Array.map(states, (state) => state.otherProgress?.length ?? 0)), 1)
    assert.deepStrictEqual(
      Array.map(Array.takeRight(ratesOf(states), 3), ([, rate]) => rate),
      [undefined, 1, 2]
    )
    const last = finalOf(states)
    assert.deepStrictEqual(
      Array.map(last.otherProgress ?? [], ({ nodeId }) => nodeId),
      ["1"]
    )

    // A node that went back to waiting for an input is left out of the reports.
    assert.isUndefined(PromptState.reduce(last, reported({}), { at: 50_000 }).otherProgress)
    const done = RunEvent.cases.Succeeded.make({ promptId, outputs: {} })
    assert.isUndefined(PromptState.reduce(last, done, { at: 50_000 }).otherProgress)
    const failure = new ComfyError.RunFailed({ promptId, nodeId: "1", message: "no credit" })
    assert.isUndefined(PromptState.fail(last, failure, { at: 50_000 }).otherProgress)

    // Without states, a node that starts means that the one before has ended.
    const unreported = timedScan([
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "1" })],
      [100, step("1", 1, 4)],
      [200, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })]
    ])
    assert.isUndefined(finalOf(unreported).otherProgress)
  })

  it.effect("goes on with the rate of each node from a snapshot sent as JSON", () =>
    Effect.gen(function* () {
      const sent = yield* encodeJson(
        finalOf(
          timedScan([
            [0, reported({ "1": "running", "2": "running" })],
            [1000, step("1", 1, 10)],
            [2000, step("2", 1, 10)]
          ])
        )
      )
      const first = PromptState.reduce(yield* decodeJson(sent), step("1", 7, 10), { at: 3000 })
      assert.strictEqual(first.stepsPerSecond, 3)
      assert.strictEqual(PromptState.reduce(first, step("2", 5, 10), { at: 4000 }).stepsPerSecond, 2)
    })
  )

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
      Array.map(states.slice(2), ({ nodeMs, nodeStartedAt }) => [nodeStartedAt, nodeMs]),
      [
        [undefined, undefined],
        [1200, undefined],
        [3200, { "4": 2000 }],
        [3200, { "4": 2000 }],
        [3200, { "4": 2000 }],
        [8200, { "4": 2000, "3": 5000 }],
        [8300, { "4": 2000, "3": 5000, "9": 100 }],
        [undefined, { "4": 2000, "3": 5100, "9": 100 }]
      ]
    )

    // A failure or an interruption ends the time of the node it stopped.
    const sampling = states[5] ?? assert.fail("no snapshot")
    const error = new ComfyError.RunInterrupted({ promptId, nodeId: "3" })
    const stopped = PromptState.fail(sampling, error, { at: 5000 })
    assert.deepStrictEqual(stopped.nodeMs, { "4": 2000, "3": 1800 })
    assert.isUndefined(stopped.nodeStartedAt)

    // An event whose time is not known times no node, nor the one after it.
    const untimed = PromptState.reduce(sampling, RunEvent.cases.Executing.make({ promptId, nodeId: "9" }))
    assert.isUndefined(untimed.nodeStartedAt)
    const after = PromptState.reduce(untimed, RunEvent.cases.Succeeded.make({ promptId, outputs: {} }), { at: 9000 })
    assert.deepStrictEqual(after.nodeMs, { "4": 2000 })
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
    const both = states[4] ?? assert.fail("no snapshot")
    assert.deepStrictEqual(both.runningSince, { "1": 0, "2": 10 })
    assert.strictEqual(both.nodeStartedAt, 10)
    assert.isUndefined(both.finishedNodes)
    const one = states[5] ?? assert.fail("no snapshot")
    assert.deepStrictEqual(one.runningSince, { "1": 0 })
    assert.deepStrictEqual(one.finishedNodes, ["2"])
    const last = finalOf(states)
    assert.deepStrictEqual(last.nodeMs, { "1": 30_000, "2": 4990, "3": 1000 })
    assert.deepStrictEqual(last.finishedNodes, ["2", "1", "3"])
    assert.isUndefined(last.runningSince)
  })

  it("ends a node's time when ComfyUI reports it finished, not when the next one starts", () => {
    const states = timedScan([
      [0, reported({ "5": "finished", "4": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "4" })],
      [1000, reported({ "5": "finished", "4": "finished" })],
      [9000, reported({ "5": "finished", "4": "finished", "3": "running" })],
      [9000, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })]
    ])
    // The node that came from the cache, "5", never ran.
    assert.deepStrictEqual(finalOf(states).nodeMs, { "4": 1000 })
    assert.isUndefined(states[3]?.nodeStartedAt)
    // A failure ends the time of the one it stopped.
    const error = new ComfyError.RunFailed({ promptId, nodeId: "3", message: "Out of memory" })
    const failed = PromptState.fail(finalOf(states), error, { at: 9500 })
    assert.deepStrictEqual(failed.nodeMs, { "4": 1000, "3": 500 })
    assert.isUndefined(failed.runningSince)
  })

  it("adds up the copies a loop makes of a node, under the workflow's node", () => {
    // "8" starts a loop over "3", and runs until every turn of it has.
    const states = timedScan([
      [0, reported({ "8": "running" })],
      [0, RunEvent.cases.Executing.make({ promptId, nodeId: "8" })],
      [100, reported({ "8": "running", [turn(0)]: ["running", "3"] })],
      [100, RunEvent.cases.Executing.make({ promptId, nodeId: turn(0) })],
      [1100, reported({ "8": "running", [turn(0)]: ["finished", "3"] })],
      [1200, reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["running", "3"] })],
      [1200, RunEvent.cases.Executing.make({ promptId, nodeId: turn(1) })],
      [3200, reported({ "8": "running", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })],
      [3300, reported({ "8": "finished", [turn(0)]: ["finished", "3"], [turn(1)]: ["finished", "3"] })]
    ])
    assert.strictEqual(states[7]?.nodeStartedAt, 1200)
    assert.deepStrictEqual(finalOf(states).nodeMs, { "3": 3000, "8": 3300 })
    // A watch that began during a turn knew the copy by its own id at first.
    const watched = timedScan([
      [500, RunEvent.cases.Progress.make({ promptId, nodeId: turn(0), value: 1, max: 4 })],
      [600, reported({ "8": "running", [turn(0)]: ["running", "3"] })],
      [1100, reported({ "8": "running", [turn(0)]: ["finished", "3"] })]
    ])
    assert.deepStrictEqual(finalOf(watched).nodeMs, { "3": 600 })
  })

  it("counts a node that expands into others once, over the time they took", () => {
    const states = timedScan([
      [0, reported({ "7": "running" })],
      [50, reported({ "7": "running", "7.0.0.a": ["running", "7"] })],
      [950, reported({ "7": "running", "7.0.0.a": ["finished", "7"] })],
      [1000, reported({ "7": "finished", "7.0.0.a": ["finished", "7"] })]
    ])
    assert.deepStrictEqual(finalOf(states).nodeMs, { "7": 1000 })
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
    assert.isUndefined(states[5]?.finishedNodes)
    assert.deepStrictEqual(finalOf(states).nodeMs, { "2": 110, "4": 5000 })
    assert.deepStrictEqual(finalOf(states).finishedNodes, ["4", "2"])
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
    const last = finalOf(states)
    assert.deepStrictEqual(last.nodeMs, { "3": 9000, "9": 100 })
    assert.deepStrictEqual(last.finishedNodes, ["3", "8", "9"])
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
      const running = states[4] ?? assert.fail("no snapshot")
      assert.strictEqual(running.currentNodeTitle, "Sampler")
      assert.strictEqual(running.stepsPerSecond, 2)
      assert.strictEqual(running.elapsedMs, 3000)
      const failed = finalOf(states)
      assert.strictEqual(failed.status, "failed")
      assert.strictEqual(failed.elapsedMs, 4000)
      assert.isUndefined(failed.currentNodeTitle)
    })
  )

  it.effect("weighs a folded stream by the workflow its Queued event has, unless one is given", () =>
    Effect.gen(function* () {
      const queued = RunEvent.cases.Queued.make({ promptId, queueNumber: 3, workflow })
      const sampling = [
        RunEvent.cases.Started.make({ promptId }),
        RunEvent.cases.Executing.make({ promptId, nodeId: "3" }),
        RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 4 })
      ]
      const lastOf = (events: ReadonlyArray<ComfySchema.RunEvent>, options?: Parameters<typeof PromptState.fold>[1]) =>
        Effect.map(Stream.runCollect(PromptState.fold(Stream.fromIterable(events), options)), (states) =>
          finalOf(states)
        )

      const found = yield* lastOf([queued, ...sampling])
      assert.strictEqual(found.currentNodeTitle, "Sampler")
      assert.deepStrictEqual(found, yield* lastOf([Struct.omit(queued, ["workflow"]), ...sampling], { workflow }))

      // The one that is given counts: here the sampler is all there is.
      const { "3": sampler } = workflow
      const given = yield* lastOf([queued, ...sampling], { workflow: { "3": { ...sampler, _meta: { title: "Mine" } } } })
      assert.strictEqual(given.currentNodeTitle, "Mine")
      assert.strictEqual(given.overallProgress, 0.5)

      const unknown = yield* lastOf([Struct.omit(queued, ["workflow"]), ...sampling])
      assert.isUndefined(unknown.overallProgress)
      assert.isUndefined(unknown.currentNodeTitle)
    })
  )

  it.effect("decodes a snapshot written without the optional fields, and round-trips one with them", () =>
    Effect.gen(function* () {
      const bare: PromptState.PromptState = {
        status: "running",
        cachedNodes: [],
        currentNodeId: "3",
        progress: { nodeId: "3", value: 1, max: 2 },
        nodes: {},
        previewCount: 0,
        outputs: {}
      }
      // As a fold that knows neither the times nor the workflow leaves it.
      const stored = `{"status":"running","cachedNodes":[],"currentNodeId":"3","progress":{"nodeId":"3","value":1,"max":2},"nodes":{},"previewCount":0,"outputs":{}}`
      assert.deepStrictEqual(yield* decodeJson(stored), bare)

      const newer = finalOf(
        Array.scan(
          [
            [0, RunEvent.cases.Started.make({ promptId })],
            [10, RunEvent.cases.Executing.make({ promptId, nodeId: "6" })],
            [20, RunEvent.cases.Executing.make({ promptId, nodeId: "3" })],
            [30, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 1, max: 4 })],
            [40, RunEvent.cases.Progress.make({ promptId, nodeId: "3", value: 2, max: 4 })]
          ] as const,
          PromptState.initial,
          (state, [at, event]) => PromptState.reduce(state, event, { at, workflow })
        )
      )
      assert.isDefined(newer.overallProgress)
      assert.isDefined(newer.stepsPerSecond)
      assert.deepStrictEqual(newer.finishedNodes, ["6"])
      assert.deepStrictEqual(yield* decodeJson(yield* encodeJson(newer)), newer)

      // The overall progress is a share.
      const outOfRange = yield* Effect.exit(
        decodeJson(String.replace(stored, `"previewCount"`, `"overallProgress":2,"previewCount"`))
      )
      assert.isTrue(Exit.isFailure(outOfRange))
    })
  )
})
