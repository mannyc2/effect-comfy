import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option, Record, Schema, Stream } from "effect"
import { ComfyError, ComfySchema, PromptState } from "../src/index.ts"

const promptId = ComfySchema.PromptId.make("00000000-0000-4000-8000-000000000001")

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

describe("PromptState", () => {
  it("folds a full RunEvent lifecycle into snapshots", () => {
    const events: ReadonlyArray<ComfySchema.RunEvent> = [
      ComfySchema.RunEvent.cases.Queued.make({ promptId, number: 3, nodeErrors }),
      ComfySchema.RunEvent.cases.Started.make({ promptId }),
      ComfySchema.RunEvent.cases.Cached.make({ promptId, nodes: ["4", "6"] }),
      ComfySchema.RunEvent.cases.Executing.make({ promptId, node: "3" }),
      ComfySchema.RunEvent.cases.Progress.make({ promptId, node: "3", value: 5, max: 20 }),
      ComfySchema.RunEvent.cases.Preview.make({
        promptId,
        node: "3",
        format: "jpeg",
        image: new Uint8Array([1, 2, 3])
      }),
      ComfySchema.RunEvent.cases.Executing.make({ promptId, node: "8" }),
      ComfySchema.RunEvent.cases.Executed.make({
        promptId,
        node: "9",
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
    assert.strictEqual(states[4]?.currentNode, "3")
    assert.deepStrictEqual(states[5]?.progress, { node: "3", value: 5, max: 20 })
    assert.strictEqual(states[6]?.previewCount, 1)
    // Moving to a new node clears the previous node's progress bar.
    assert.strictEqual(states[7]?.currentNode, "8")
    assert.isUndefined(states[7]?.progress)
    assert.deepStrictEqual(states[8]?.outputs, {
      "9": { images: [{ filename: "a.png", subfolder: "", type: "output" }] }
    })
    assert.strictEqual(states[9]?.status, "succeeded")
    assert.isUndefined(states[9]?.currentNode)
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
      PromptState.reduce(PromptState.initial, ComfySchema.RunEvent.cases.Executing.make({ promptId, node: "3" })),
      ComfySchema.RunEvent.cases.Progress.make({ promptId, node: "3", value: 2, max: 10 })
    )

    const failed = PromptState.fail(
      running,
      new ComfyError.RunFailed({
        promptId,
        nodeId: "3",
        nodeType: "KSampler",
        exceptionType: "RuntimeError",
        message: "CUDA out of memory"
      })
    )
    assert.strictEqual(failed.status, "failed")
    assert.isUndefined(failed.currentNode)
    assert.isUndefined(failed.progress)
    assert.deepStrictEqual(failed.failure, {
      nodeId: "3",
      nodeType: "KSampler",
      exceptionType: "RuntimeError",
      message: "CUDA out of memory"
    })

    const interrupted = PromptState.fail(running, new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))
    assert.strictEqual(interrupted.status, "interrupted")
    assert.strictEqual(interrupted.interruptedAt, "3")
    assert.isUndefined(interrupted.currentNode)
    assert.isUndefined(interrupted.progress)
  })

  it("constructs terminal states from HistoryEntry variants", () => {
    const outputs: ComfySchema.Outputs = { "9": { text: ["ok"] } }
    const ok = PromptState.fromHistory(ComfySchema.HistoryEntry.cases.Succeeded.make({ promptId, number: 1, outputs }))
    assert.strictEqual(ok.status, "succeeded")
    assert.strictEqual(ok.queueNumber, 1)
    assert.deepStrictEqual(ok.outputs, outputs)

    const err = PromptState.fromHistory(
      ComfySchema.HistoryEntry.cases.Failed.make({
        promptId,
        number: 2,
        outputs: {},
        nodeId: "3",
        message: "boom"
      })
    )
    assert.strictEqual(err.status, "failed")
    assert.deepStrictEqual(err.failure, { nodeId: "3", message: "boom" })

    const stopped = PromptState.fromHistory(
      ComfySchema.HistoryEntry.cases.Interrupted.make({ promptId, number: 3, outputs: {}, nodeId: "7" })
    )
    assert.strictEqual(stopped.status, "interrupted")
    assert.strictEqual(stopped.interruptedAt, "7")
  })

  it.effect("folds a RunEvent stream and round-trips through JSON for hydration, validation report included", () =>
    Effect.gen(function* () {
      const stream = PromptState.fold(
        Stream.make(
          ComfySchema.RunEvent.cases.Queued.make({ promptId, number: 0, nodeErrors }),
          ComfySchema.RunEvent.cases.Preview.make({
            promptId,
            node: "3",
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
            Stream.make(ComfySchema.RunEvent.cases.Executing.make({ promptId, node: "3" })),
            Stream.fail(
              new ComfyError.RunFailed({
                promptId,
                nodeId: "3",
                nodeType: "KSampler",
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
          nodeType: "KSampler",
          exceptionType: "RuntimeError",
          message: "CUDA out of memory"
        })

        const interruptedStream = PromptState.fold(
          Stream.concat(
            Stream.make(ComfySchema.RunEvent.cases.Executing.make({ promptId, node: "7" })),
            Stream.fail(new ComfyError.RunInterrupted({ promptId, nodeId: "7" }))
          )
        )
        const interruptedStates = yield* Stream.runCollect(interruptedStream)
        assert.deepStrictEqual(
          Array.map(interruptedStates, (state) => state.status),
          ["idle", "running", "interrupted"]
        )
        assert.strictEqual(interruptedStates[interruptedStates.length - 1]?.interruptedAt, "7")

        const transportError = new ComfyError.ComfyRequestError({
          reason: new ComfyError.ComfyUnreachable()
        })
        const propagated = yield* Stream.runCollect(PromptState.fold(Stream.fail(transportError))).pipe(Effect.flip)
        assert.strictEqual(propagated, transportError)
      })
  )
})
