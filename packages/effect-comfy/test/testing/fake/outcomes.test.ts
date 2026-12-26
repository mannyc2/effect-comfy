/** What `onPrompt` is told of a prompt, and what a client hears of each outcome it can give one. */
import { assert, layer } from "@effect/vitest"
import { Array, Duration, Effect, Layer, Option, Record, Ref, Result, Schema, Stream } from "effect"
import { TestClock } from "effect/testing"
import { ComfyClient, ComfyError, ComfySchema } from "../../../src/index.ts"
import { FakeComfy, Samples } from "../../../src/testing/index.ts"
import * as Runs from "../../runs.ts"
import { load, node, save } from "../nodes.ts"
import { type Answer, ask, get, post } from "./routes.ts"

const { cases } = FakeComfy.Outcome
const { guards } = ComfySchema.RunEvent
const { txt2img } = Samples

// A fake that asks `onPrompt` of every prompt.
const fakeWith = (options: FakeComfy.Options) => Layer.build(FakeComfy.layerClientWith(options))

// A fake that notes what `onPrompt` was told, and gives each prompt this outcome.
const noting = (outcome: FakeComfy.Outcome, options: FakeComfy.Options = {}) =>
  Effect.gen(function* () {
    const told = yield* Ref.make<ReadonlyArray<FakeComfy.Prompt>>([])
    const fake = yield* fakeWith({
      ...options,
      onPrompt: (prompt) =>
        Effect.as(
          Ref.update(told, (all) => [...all, prompt]),
          outcome
        )
    })
    return { fake, told: Ref.get(told) }
  })

const promptId = ComfySchema.PromptId.make("7d1f7c52-0a43-4f2e-9b7e-0a5f6d0c1e2b")

// A class ComfyUI renamed, whose outputs changed places, and one it has under neither name.
const nodeReplacements = {
  OldLoader: [
    {
      new_node_id: "LoadImage",
      old_node_id: "OldLoader",
      old_widget_ids: null,
      input_mapping: [
        { new_id: "image", old_id: "file" },
        { new_id: "upload", set_value: "image" }
      ],
      output_mapping: [
        { new_idx: 1, old_idx: 0 },
        { new_idx: 0, old_idx: 1 }
      ]
    }
  ],
  OldOther: [{ new_node_id: "NewOther", old_node_id: "OldOther", old_widget_ids: null }]
}

layer(Layer.empty)("onPrompt", (it) => {
  it.effect.each<readonly [what: string, body: Readonly<Record<string, unknown>>, told: Partial<FakeComfy.Prompt>]>([
    ["the workflow and the id", {}, { workflow: txt2img, promptId, clientId: undefined, outputs: undefined }],
    ["the outputs the request names", { partial_execution_targets: ["9"] }, { outputs: ["9"], missingFiles: [] }],
    [
      "the client it names",
      { client_id: "x" },
      { clientId: "x", extraData: { client_id: "x", create_time: 1_700_000_001_000 } }
    ],
    [
      "the outputs whose files are missing",
      { prompt: { "1": load("cat.png"), "2": save("1"), "3": load("gone.png"), "4": save("3") } },
      { missingFiles: ["4"] }
    ],
    [
      "the classes that ComfyUI renamed by their new names, if it has those",
      {
        prompt: {
          "1": { ...node("OldLoader", { file: "cat.png", extra: 1 }), _meta: { title: "Mine" } },
          "2": node("SaveImage", { images: ["1", 1] }),
          "3": node("OldOther", { a: 1 })
        }
      },
      {
        workflow: {
          "1": { ...node("LoadImage", { image: "cat.png", upload: "image" }), _meta: { title: "Mine" } },
          "2": node("SaveImage", { images: ["1", 0] }),
          "3": node("OldOther", { a: 1 })
        }
      }
    ]
  ])("is told %s", ([, body, expected]) =>
    Effect.gen(function* () {
      const { fake, told } = yield* noting(cases.Default.make({}), { nodeReplacements })
      const request = post("/prompt", { prompt: txt2img, prompt_id: promptId, ...body })
      assert.strictEqual((yield* Effect.provideContext(ask(request), fake))[0], 200)
      const [prompt, ...others] = yield* told
      assert.deepInclude({ ...prompt }, expected)
      assert.deepStrictEqual(others, [])
    })
  )

  it.effect(
    "is told the id that ComfyUI makes for a prompt sent without one, and nothing of a body with no prompt",
    () =>
      Effect.gen(function* () {
        const { fake, told } = yield* noting(cases.Default.make({}))
        yield* Effect.provideContext(
          Effect.forEach([{ prompt: txt2img }, {}], (body) => ask(post("/prompt", body))),
          fake
        )
        const prompts = yield* told
        assert.strictEqual(prompts.length, 1)
        assert.isTrue(Array.every(prompts, (prompt) => Schema.is(ComfySchema.NewPromptId)(prompt.promptId)))
      })
  )
})

const picture: ComfySchema.ImageRef = { filename: "made.png", subfolder: "big", type: "output" }
const pictureBytes = new Uint8Array([1, 2, 3, 4])
const thumbnail: ComfySchema.ImageRef = { filename: "thumb.png", subfolder: "", type: "temp" }
const caption = { text: ["a cat in a hat"] }

// Runs `Samples.txt2img` to its end: what the client heard but for the
// progress of every node, what the run failed with, and its history entry.
const runOf = Effect.gen(function* () {
  const comfy = yield* ComfyClient.ComfyClient
  const heard = yield* Stream.runCollect(Stream.result(comfy("Run", { workflow: txt2img, promptId, previews: true })))
  const [events, failures] = [Array.getSuccesses(heard), Array.getFailures(heard)]
  const [, history] = yield* ask(get(`/history/${promptId}`))
  return {
    events,
    names: Runs.names(Array.filter(events, (event) => !guards.ProgressState(event))),
    failures,
    history: Option.getOrUndefined(Record.get(yield* decodeHistory(history), promptId))
  }
})

const decodeHistory = Schema.decodeUnknownEffect(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      outputs: Schema.Record(Schema.String, Schema.Unknown),
      meta: Schema.Record(Schema.String, Schema.Unknown),
      status: Schema.Struct({ messages: Schema.Array(Schema.Tuple([Schema.String, Schema.Unknown])) })
    })
  )
)

const play = (outcome: FakeComfy.Outcome) =>
  Effect.flatMap(fakeWith({ onPrompt: () => Effect.succeed(outcome) }), (fake) =>
    Effect.map(Effect.provideContext(runOf, fake), (ran) => ({ ...ran, fake }))
  )

const executing = (ids: ReadonlyArray<string>) => Array.map(ids, (id) => `Executing ${id}`)

const metaOf = (id: string) => ({ node_id: id, display_node: id, parent_node: null, real_node_id: id })

const timestamp = 1_764_000_000_000

layer(Layer.empty)("A prompt that succeeds", (it) => {
  const outputs = { "6": caption, "9": { images: [picture, thumbnail] } }
  const outcome = cases.Succeed.make({
    progress: {
      "3": [
        { value: 1, max: 2, preview: { format: "png", image: FakeComfy.imageBytes } },
        { value: 2, max: 2 }
      ]
    },
    outputs,
    files: [{ file: picture, bytes: pictureBytes }]
  })

  it.effect("runs each node after those it reads, with the steps, previews and outputs it was given", () =>
    Effect.gen(function* () {
      const { events, failures, history, names } = yield* play(outcome)
      assert.deepStrictEqual(names, [
        "Queued 0",
        "Started",
        ...executing(["4", "6"]),
        "Executed 6",
        ...executing(["7", "5", "3"]),
        "Preview 3",
        "Progress 1/2",
        "Progress 2/2",
        ...executing(["8", "9"]),
        "Executed 9",
        "Succeeded"
      ])
      assert.deepStrictEqual(failures, [])
      assert.deepStrictEqual(
        Array.filter(events, (event) => guards.Executed(event) || guards.Preview(event) || guards.Succeeded(event)),
        [
          ComfySchema.RunEvent.cases.Executed.make({ promptId, nodeId: "6", output: caption }),
          ComfySchema.RunEvent.cases.Preview.make({
            promptId,
            nodeId: "3",
            format: "png",
            image: FakeComfy.imageBytes
          }),
          ComfySchema.RunEvent.cases.Executed.make({ promptId, nodeId: "9", output: outputs["9"] }),
          ComfySchema.RunEvent.cases.Succeeded.make({ promptId, outputs })
        ]
      )
      assert.deepStrictEqual([history?.outputs, history?.meta], [outputs, { "6": metaOf("6"), "9": metaOf("9") }])
    })
  )

  it.effect("finishes the progress of each node at its last step", () =>
    Effect.gen(function* () {
      const { events } = yield* play(outcome)
      const progress = Array.findLast(events, (event) => guards.ProgressState(event))
      assert.deepStrictEqual(
        Option.map(progress, ({ nodes }) => Record.map(nodes, ({ max, state, value }) => `${state} ${value}/${max}`)),
        Option.some({
          ...Record.fromEntries(Array.map(["4", "6", "7", "5", "8", "9"], (id) => [id, "finished 1/1"] as const)),
          "3": "finished 2/2"
        })
      )
    })
  )

  it.effect("leaves the files it was given, and a picture for each other one its outputs name", () =>
    Effect.gen(function* () {
      const { fake } = yield* play(outcome)
      const bytes = yield* Effect.provideContext(
        Effect.flatMap(ComfyClient.ComfyClient, (comfy) =>
          Effect.forEach([picture, thumbnail], (image) => comfy("GetImage", image))
        ),
        fake
      )
      assert.deepStrictEqual(bytes, [pictureBytes, FakeComfy.imageBytes])
    })
  )

  it.effect("runs only the outputs whose files are there, and what those read", () =>
    Effect.gen(function* () {
      const { fake } = yield* noting(cases.Succeed.make({ outputs: { "2": caption, "4": caption } }))
      const workflow = {
        "1": load("cat.png"),
        "2": save("1"),
        "3": load("gone.png"),
        "4": save("3"),
        "5": load("dog.png")
      }
      const names = yield* Effect.provideContext(
        Effect.flatMap(ComfyClient.ComfyClient, (comfy) => Stream.runCollect(comfy("Run", { workflow }))),
        fake
      )
      assert.deepStrictEqual(
        Runs.names(Array.filter(names, (event) => guards.Executing(event) || guards.Executed(event))),
        ["Executing 1", "Executing 2", "Executed 2"]
      )
    })
  )
})

layer(Layer.empty)("A prompt that is stopped", (it) => {
  const before = ["Queued 0", "Started", "Executing 4", "Executing 6", "Executed 6", ...executing(["7", "5", "3"])]
  const traceback = ['  File "/comfyui/execution.py", line 568, in execute\n']
  const failure = {
    nodeId: "3",
    exceptionType: "torch.OutOfMemoryError",
    message: "CUDA out of memory. Tried to allocate 2.00 GiB"
  }
  const stopped = {
    prompt_id: promptId,
    node_id: "3",
    node_type: "KSampler",
    executed: ["4", "6", "7", "5"],
    timestamp
  }
  const outputs = { "6": { images: [thumbnail] }, "9": { images: [picture] } }

  it.effect.each<
    readonly [
      how: string,
      outcome: FakeComfy.Outcome,
      error: ComfyError.RunFailed | ComfyError.RunInterrupted,
      heard: ReadonlyArray<string>,
      message: readonly [type: string, data: unknown]
    ]
  >([
    [
      "raises",
      cases.Fail.make({ ...failure, traceback, outputs }),
      new ComfyError.RunFailed({ promptId, classType: "KSampler", ...failure }),
      before,
      [
        "execution_error",
        {
          ...stopped,
          exception_message: `${failure.message}\n`,
          exception_type: failure.exceptionType,
          traceback,
          current_inputs: {
            seed: [156680208700286],
            steps: [20],
            cfg: [8],
            sampler_name: ["euler"],
            scheduler: ["normal"],
            denoise: [1]
          },
          current_outputs: ["3", "4", "5", "6", "7", "8", "9"]
        }
      ]
    ],
    [
      "is interrupted",
      cases.Interrupt.make({ nodeId: "3", progress: { "3": [{ value: 1, max: 20 }] }, outputs }),
      new ComfyError.RunInterrupted({ promptId, nodeId: "3" }),
      [...before, "Progress 1/20"],
      ["execution_interrupted", stopped]
    ]
  ])("where a node %s has run the nodes before it, and none after", ([, outcome, error, heard, message]) =>
    Effect.gen(function* () {
      const { fake, failures, history, names } = yield* play(outcome)
      assert.deepStrictEqual(names, heard)
      assert.deepStrictEqual(failures, [error])
      assert.deepStrictEqual(history?.outputs, { "6": outputs["6"] })
      assert.deepStrictEqual(history?.status.messages, [
        ["execution_start", { prompt_id: promptId, timestamp }],
        ["execution_cached", { nodes: [], prompt_id: promptId, timestamp }],
        message
      ])
      // The files of a node are written as it finishes.
      const found = yield* Effect.provideContext(
        Effect.forEach([thumbnail, picture], (image) => ask(get("/view", image))),
        fake
      )
      assert.deepStrictEqual(
        Array.map(found, ([status]) => status),
        [200, 404]
      )
    })
  )

  it.effect.each<
    readonly [how: string, outcome: FakeComfy.Outcome, error: ComfyError.RunFailed | ComfyError.RunInterrupted]
  >([
    [
      "raises",
      cases.Fail.make({ ...failure, cached: ["4", "3"] }),
      new ComfyError.RunFailed({ promptId, classType: "KSampler", ...failure })
    ],
    [
      "is interrupted",
      cases.Interrupt.make({ nodeId: "3", cached: ["4", "3"] }),
      new ComfyError.RunInterrupted({ promptId, nodeId: "3" })
    ]
  ])("where a node %s stops there, though it is cached too", ([, outcome, error]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* play(outcome)).failures, [error])
    })
  )
})

layer(Layer.empty)("A prompt that is refused", (it) => {
  it.effect("fails with the report it was given, and is not queued", () =>
    Effect.gen(function* () {
      const nodeErrors = {
        "5": {
          errors: [
            {
              type: "value_smaller_than_min",
              message: "Value 0 smaller than min of 16",
              details: "width",
              extra_info: { input_name: "width", received_value: 0 }
            }
          ],
          dependent_outputs: ["9"],
          class_type: "EmptyLatentImage"
        }
      }
      const report = {
        errorType: "prompt_outputs_failed_validation",
        message: "Prompt outputs failed validation",
        nodeErrors
      }
      const { events, failures, fake, history } = yield* play(cases.Reject.make(report))
      assert.deepStrictEqual([events, history], [[], undefined])
      assert.instanceOf(failures[0], ComfyError.PromptValidationError)
      assert.deepInclude(failures[0], { errorType: report.errorType, message: report.message })
      const answer: Answer = [
        400,
        {
          error: { type: report.errorType, message: report.message, details: "", extra_info: {} },
          node_errors: nodeErrors
        }
      ]
      yield* Effect.provideContext(
        Effect.gen(function* () {
          assert.deepStrictEqual(yield* ask(post("/prompt", { prompt: txt2img })), answer)
          assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).submittedWorkflows, [])
        }),
        fake
      )
    })
  )
})

layer(Layer.empty)("A prompt with cached nodes", (it) => {
  const images = { images: [FakeComfy.outputImage] }

  it.effect("runs the others, and gives what an output node put out before", () =>
    Effect.gen(function* () {
      const { events, names } = yield* play(cases.Succeed.make({ cached: ["4", "6", "9"], outputs: { "9": images } }))
      assert.deepStrictEqual(names, [
        "Queued 0",
        "Started",
        "Cached",
        "Executed 9",
        ...executing(["7", "5", "3", "8"]),
        "Succeeded"
      ])
      assert.deepStrictEqual(
        Array.flatMap(events, (event) => (guards.Cached(event) ? event.nodes : [])),
        ["4", "6", "9"]
      )
    })
  )

  // As recorded: test/fixtures/comfyui/0.48.0/transcripts/cached.json.
  it.effect.each<readonly [what: string, outputs: ComfySchema.Outputs, heard: ReadonlyArray<string>]>([
    ["what they gave", { "9": images }, ["Executed 9"]],
    // ComfyUI sends an output of `null`, which a run leaves out.
    ["nothing when they gave none", {}, []]
  ])("alone finishes its output nodes, with %s, and tells of no other node", ([, outputs, heard]) =>
    Effect.gen(function* () {
      const cached = ["4", "6", "7", "5", "3", "8", "9"]
      const { events, names } = yield* play(cases.Succeed.make({ cached, outputs }))
      assert.deepStrictEqual(names, ["Queued 0", "Started", "Cached", ...heard, "Succeeded"])
      assert.deepStrictEqual(
        Array.flatMap(events, (event) =>
          guards.ProgressState(event) ? [Record.map(event.nodes, ({ state }) => state)] : []
        ),
        [{ "9": "finished" }]
      )
    })
  )
})

layer(Layer.empty)("A prompt that takes its time", (it) => {
  it.effect("tells of each node and step once it is through, and nothing of the step an interrupt ends", () =>
    Effect.gen(function* () {
      const second = { max: 3, takes: Duration.seconds(1) }
      const outcome = cases.Succeed.make({
        takes: { "4": Duration.seconds(2) },
        progress: {
          "3": [
            { value: 1, ...second },
            { value: 2, ...second },
            { value: 3, ...second }
          ]
        }
      })
      const session = Effect.gen(function* () {
        const comfy = yield* ComfyClient.ComfyClient
        const heard = yield* Runs.inBackground(comfy("Run", { workflow: txt2img, promptId }))
        const until = (matches: (event: ComfySchema.RunEvent) => boolean) =>
          Effect.map(Stream.runCollect(Stream.takeUntil(Stream.fromQueue(heard), matches)), (events) =>
            Runs.names(Array.filter(events, (event) => !guards.ProgressState(event)))
          )
        yield* until((event) => guards.Executing(event) && event.nodeId === "4")
        yield* TestClock.adjust("2 seconds")
        assert.deepStrictEqual(
          yield* until((event) => guards.Executing(event) && event.nodeId === "3"),
          executing(["6", "7", "5", "3"])
        )
        yield* TestClock.adjust("1 second")
        assert.deepStrictEqual(yield* until((event) => guards.Progress(event)), ["Progress 1/3"])
        yield* comfy("Interrupt", { promptId })
        yield* TestClock.adjust("1 second")
        return yield* Stream.runCollect(Stream.result(Stream.fromQueue(heard)))
      })
      const rest = yield* Effect.flatMap(fakeWith({ onPrompt: () => Effect.succeed(outcome) }), (fake) =>
        Effect.provideContext(session, fake)
      )
      assert.deepStrictEqual(
        Array.filter(rest, (each) => !(Result.isSuccess(each) && guards.ProgressState(each.success))),
        [Result.fail(new ComfyError.RunInterrupted({ promptId, nodeId: "3" }))]
      )
    })
  )
})
