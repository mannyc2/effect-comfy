/** What a prompt does that no `onPrompt` decides: what its own nodes say. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Queue, Record, Stream } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../../../src/index.ts"
import { FakeComfy, Samples } from "../../../src/testing/index.ts"
import { load, node, save } from "../nodes.ts"

const { guards } = ComfySchema.RunEvent

// Two savers of one picture, listed before what they read, under names of their own.
const twoSavers = {
  small: save("photo", "small"),
  big: save("scaled", "big"),
  scaled: node("ImageScaleBy", { image: ["photo", 0], upscale_method: "area", scale_by: 2 }),
  photo: load("cat.png")
}

// The nodes that ran, in order, the nodes that were cached, and what the run gave.
const summaryOf = (events: ReadonlyArray<ComfySchema.RunEvent>) => ({
  ran: Array.flatMap(events, (event) => (guards.Executing(event) && event.nodeId !== null ? [event.nodeId] : [])),
  cached: Array.flatMap(events, (event) => (guards.Cached(event) ? event.nodes : [])),
  images: Array.flatMap(events, (event) =>
    guards.Succeeded(event)
      ? Array.map(Record.toEntries(event.outputs), ([id, output]): [string, unknown] => [id, output["images"]])
      : []
  )
})

const image = [FakeComfy.outputImage]

layer(FakeComfy.layerClient, { buildPerTest: true })("A prompt left to the fake", (it) => {
  it.effect.each<
    readonly [
      what: string,
      request: {
        readonly workflow: Readonly<Record<string, ReturnType<typeof node>>>
        readonly outputs?: ReadonlyArray<string>
      },
      ran: Array<string>,
      images: ReadonlyArray<string>
    ]
  >([
    [
      "runs each node after those it reads, and gives an image at each saver",
      { workflow: twoSavers },
      ["photo", "small", "scaled", "big"],
      ["small", "big"]
    ],
    [
      "runs only what the outputs asked for need",
      { workflow: twoSavers, outputs: ["small"] },
      ["photo", "small"],
      ["small"]
    ],
    [
      "takes a node whose class it does not have for a saver when it reads another and none reads it",
      {
        workflow: {
          ...twoSavers,
          loader: node("VAELoader", { vae_name: "decoder.safetensors" }),
          shown: node("PreviewImage", { images: ["photo", 0] }),
          packed: node("Image Save", { images: ["sharpened", 0] }),
          sharpened: node("ImageSharpen", { image: ["photo", 0] })
        },
        outputs: ["shown", "packed", "sharpened", "loader"]
      },
      ["photo", "shown", "sharpened", "packed"],
      ["shown", "packed"]
    ],
    [
      "gives its image at a node 9 when it has no output node, which ComfyUI would refuse",
      { workflow: { photo: twoSavers.photo } },
      ["photo", "9"],
      ["9"]
    ]
  ])("%s", ([_what, request, ran, images]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const events = yield* Stream.runCollect(comfy("Run", request))
      assert.deepStrictEqual(summaryOf(events), {
        ran,
        cached: [],
        images: Array.map(images, (id): [string, unknown] => [id, image])
      })
    })
  )

  it.effect("runs no node when it ran before, and gives the same images", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const run = Effect.map(Stream.runCollect(comfy("Run", { workflow: twoSavers })), (events) => summaryOf(events))
      const { images, ran } = yield* run
      assert.deepStrictEqual(yield* run, { ran: [], cached: ran, images })
    })
  )

  it.effect.each<readonly [classType: string, steps: ReadonlyArray<string>]>([
    ["KSampler", ["1/2", "2/2"]],
    ["KSamplerAdvanced", ["1/2", "2/2"]],
    ["SamplerCustomAdvanced", ["1/2", "2/2"]],
    ["VAEDecode", []]
  ])("shows the steps a %s takes", ([classType, steps]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const events = yield* Stream.runCollect(comfy("Run", { workflow: { made: node(classType) }, previews: true }))
      assert.deepStrictEqual(
        Array.flatMap(events, (event) => (guards.Progress(event) ? [`${event.value}/${event.max}`] : [])),
        steps
      )
      // A preview comes with the second step.
      assert.strictEqual(Array.filter(events, (event) => guards.Preview(event)).length, steps.length / 2)
    })
  )

  it.effect.each<readonly [classType: string, error: Readonly<Record<string, unknown>>]>([
    ["Fails", { _tag: "RunFailed", nodeId: "scaled", classType: "Fails", exceptionType: "torch.OutOfMemoryError" }],
    ["Interrupted", { _tag: "RunInterrupted", nodeId: "scaled" }]
  ])("stops at its %s node, and keeps what came before it", ([classType, error]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const workflow = { ...twoSavers, scaled: node(classType, twoSavers.scaled.inputs) }
      const failure = yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow, promptId })))
      assert.deepInclude(failure, error)
      const [entry] = yield* comfy("GetHistory", { promptId })
      assert.deepStrictEqual(Record.keys(entry?.outputs ?? {}), ["small"])
    })
  )

  it.effect("holds at its Busy node, and goes on from there once released", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const workflow = { ...twoSavers, scaled: node("Busy", twoSavers.scaled.inputs) }
      const events = yield* Stream.toQueue(comfy("Run", { workflow }), { capacity: "unbounded" })
      const before = yield* Stream.fromQueue(events).pipe(
        Stream.takeUntil((event) => guards.Progress(event)),
        Stream.runCollect
      )
      assert.deepStrictEqual(summaryOf(before).ran, ["photo", "small", "scaled"])
      yield* fake.release
      const after = summaryOf(yield* Queue.collect(events))
      assert.deepStrictEqual([after.ran, Array.map(after.images, ([id]) => id)], [["big"], ["small", "big"]])
    }).pipe(Effect.scoped)
  )
})

const wordsAndPictures = {
  ...Samples.objectInfo,
  SaveWords: {
    input: { required: { words: ["STRING", {}] } },
    output: [],
    output_name: [],
    name: "SaveWords",
    display_name: "Save Words",
    description: "",
    category: "text",
    output_node: true
  }
}

// `SavePicture`, as ComfyUI once called `SaveImage`.
const nodeReplacements = {
  SavePicture: [
    {
      old_node_id: "SavePicture",
      new_node_id: "SaveImage",
      old_widget_ids: null,
      input_mapping: [
        { new_id: "images", old_id: "picture" },
        { new_id: "filename_prefix", old_id: "filename_prefix" }
      ],
      output_mapping: null
    }
  ]
}

layer(FakeComfy.layerClientWith({ objectInfo: wordsAndPictures, nodeReplacements }))("With its own classes", (it) => {
  it.effect("gives an image at a saver under the name it had before", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const saver = node("SavePicture", { picture: ["photo", 0], filename_prefix: "old" })
      const workflow = { photo: twoSavers.photo, saver }
      const { images } = summaryOf(yield* Stream.runCollect(comfy("Run", { workflow })))
      assert.deepStrictEqual(images, [["saver", image]])
    })
  )

  it.effect("gives no image at an output node that takes none", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const workflow = { ...twoSavers, words: node("SaveWords", { words: "a cat" }) }
      const { images, ran } = summaryOf(yield* Stream.runCollect(comfy("Run", { workflow })))
      assert.deepStrictEqual(ran, ["photo", "small", "scaled", "big", "words"])
      assert.deepStrictEqual(images, [
        ["small", image],
        ["big", image]
      ])
    })
  )
})

layer(FakeComfy.layerClient)("The class ComfyUI does not have", (it) => {
  it.effect("BadNode has the whole prompt refused", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const refused = yield* Effect.flip(comfy("QueuePrompt", { workflow: { ...twoSavers, bad: node("BadNode") } }))
      assert.instanceOf(refused, ComfyError.PromptValidationError)
    })
  )
})
