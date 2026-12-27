/** What a run sends while its prompt runs, how it ends, and what it asks of ComfyUI. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Record, Schema, Stream } from "effect"
import { ComfyClient, ComfyError, ComfySchema, PromptState } from "../../src/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { txt2img } from "../../src/testing/Samples.ts"
import { Env, names, posted, workflow } from "../runs.ts"

type Client = ComfyClient.ComfyClient["Service"]

const { guards } = ComfySchema.HistoryEntry

layer(Env, { buildPerTest: true })("A run", (it) => {
  it.effect("sends what ComfyUI does with the prompt, up to its outputs", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), promptId }))
      assert.deepStrictEqual(names(events), [
        "Queued 0",
        "Started",
        "ProgressState 1",
        "Executing 3",
        "ProgressState 1",
        "Progress 1/2",
        "ProgressState 1",
        "Progress 2/2",
        "ProgressState 1",
        "ProgressState 2",
        "Executing 9",
        "Executed 9",
        "ProgressState 2",
        "Succeeded"
      ])
      const outputs = { "9": { images: [FakeComfy.outputImage] } }
      assert.deepStrictEqual(events.at(-1), ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs }))
      const history = yield* comfy("GetHistory", { promptId })
      assert.deepStrictEqual(
        Array.map(history, (entry) => guards.Succeeded(entry)),
        [true]
      )
    })
  )

  it.effect("sends live previews when asked", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const events = yield* Stream.runCollect(comfy("Run", { workflow: workflow("KSampler"), previews: true }))
      const previews = Array.filter(events, (event) => ComfySchema.RunEvent.guards.Preview(event))
      assert.deepStrictEqual(
        Array.map(previews, ({ format, image }) => ({ format, image })),
        [{ format: "jpeg", image: FakeComfy.previewBytes }]
      )
    })
  )

  it.effect("sends enough for PromptState to time every node, and see each finish", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const states = yield* Stream.runCollect(PromptState.fold(comfy("Run", { workflow: workflow("KSampler") })))
      const last = states.at(-1)
      const { finishedNodes, nodeMs } = PromptState.guards.Succeeded(last) ? last : assert.fail("it did not succeed")
      assert.deepStrictEqual(finishedNodes, ["3", "9"])
      assert.deepStrictEqual(Record.keys(nodeMs), ["3", "9"])
    })
  )

  it.effect("fails with the node's error when a node raises, which the history has too", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const failed = yield* Effect.flip(Stream.runDrain(comfy("Run", { workflow: workflow("Fails"), promptId })))
      assert.instanceOf(failed, ComfyError.RunFailed)
      const { classType, exceptionType, message, nodeId } = failed
      assert.deepStrictEqual(
        { classType, exceptionType, message, nodeId },
        { classType: "Fails", exceptionType: "torch.OutOfMemoryError", message: "CUDA out of memory", nodeId: "3" }
      )
      assert.isTrue(ComfyError.isOutOfMemory(failed))
      const entries = Array.filter(yield* comfy("GetHistory", { promptId }), (entry) => guards.Failed(entry))
      assert.deepStrictEqual(
        Array.map(entries, (entry) => [entry.message, ComfyError.isOutOfMemory(entry)]),
        [["CUDA out of memory", true]]
      )
    })
  )

  it.effect("fails with RunInterrupted when the prompt is interrupted, at the node that ran", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      assert.deepStrictEqual(
        yield* Effect.flip(Stream.runDrain(comfy("Run", { workflow: workflow("Interrupted"), promptId }))),
        new ComfyError.RunInterrupted({ promptId, nodeId: "3" })
      )
      const history = yield* comfy("GetHistory", { promptId })
      assert.deepStrictEqual(
        Array.map(history, (entry) => guards.Interrupted(entry)),
        [true]
      )
    })
  )

  it.effect("fails with PromptValidationError when ComfyUI refuses the workflow, which it never queues", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const refused = yield* Effect.flip(Stream.runDrain(comfy("Run", { workflow: workflow("BadNode") })))
      assert.instanceOf(refused, ComfyError.PromptValidationError)
      assert.deepStrictEqual(yield* Effect.flip(comfy("QueuePrompt", { workflow: workflow("BadNode") })), refused)
      assert.strictEqual(refused.errorType, "prompt_outputs_failed_validation")
      assert.deepStrictEqual(refused.nodeErrors, {
        "9": {
          classType: "BadNode",
          dependentOutputs: ["9"],
          // The fake leaves out the issue's `extra_info`, which is read as `{}`.
          errors: [
            { type: "required_input_missing", message: "Required input is missing", details: "images", extraInfo: {} }
          ]
        }
      })
      assert.deepStrictEqual(yield* comfy("GetHistory", {}), [])
    })
  )
})

const options = {
  outputs: ["9"],
  queueNumber: 7,
  extraData: { trace_id: "t-1", extra_pnginfo: { workflow: { title: "demo" } } },
  workflowMetadata: { tag: "v1", title: "demo" }
}

const PostedOptions = Schema.Struct({
  number: Schema.Finite,
  partial_execution_targets: Schema.Array(Schema.String),
  extra_data: Schema.Record(Schema.String, Schema.Unknown),
  workflow_metadata: Schema.Record(Schema.String, Schema.String)
})

layer(Env, { buildPerTest: true })("The options of a prompt", (it) => {
  it.effect.each<readonly [procedure: string, send: (comfy: Client) => Effect.Effect<unknown>]>([
    ["Run", (comfy) => Effect.orDie(Stream.runDrain(comfy("Run", { workflow: workflow("KSampler"), ...options })))],
    ["QueuePrompt", (comfy) => Effect.orDie(comfy("QueuePrompt", { workflow: workflow("KSampler"), ...options }))],
    [
      "RunTemplate",
      (comfy) =>
        Effect.orDie(
          Stream.runDrain(
            comfy("RunTemplate", {
              source: ComfySchema.TemplateSource.cases.Inline.make({ workflow: txt2img }),
              ...options
            })
          )
        )
    ]
  ])("reach ComfyUI under its own names from %s", ([, send]) =>
    Effect.gen(function* () {
      yield* send(yield* ComfyClient.ComfyClient)
      const bodies = yield* Effect.forEach(yield* posted("/prompt"), (body) =>
        Schema.decodeUnknownEffect(PostedOptions)(body)
      )
      assert.deepStrictEqual(bodies, [
        {
          number: options.queueNumber,
          partial_execution_targets: options.outputs,
          extra_data: options.extraData,
          workflow_metadata: options.workflowMetadata
        }
      ])
    })
  )
})
