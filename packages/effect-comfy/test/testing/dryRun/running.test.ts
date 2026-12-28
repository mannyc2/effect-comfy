/** What a dry run does with a workflow that passes, and what it keeps of what it was asked. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Predicate, Record, String } from "effect"
import { ComfyClient, ComfyError, ComfyPreflight, ComfySchema } from "../../../src/index.ts"
import { DryRun, FakeComfy, Samples } from "../../../src/testing/index.ts"
import * as Runs from "../../runs.ts"
import { load, node, save } from "../nodes.ts"
import { type Request, changed, imagesOf, refusal, run, sampleDryRun } from "./workflows.ts"

const { txt2img, upscale } = Samples

const vaeAt = (slot: unknown) => ({
  workflow: changed("8", node("VAEDecode", { samples: ["3", 0], vae: ["4", slot] }))
})

layer(sampleDryRun, { buildPerTest: true })("A dry run of a workflow", (it) => {
  it.effect("runs every node in turn, up to its outputs", () =>
    Effect.gen(function* () {
      const steps = Runs.names(yield* run({ workflow: txt2img }))
      assert.deepStrictEqual([steps.at(0), steps.at(-1)], ["Queued 0", "Succeeded"])
      assert.deepStrictEqual(
        Array.filter(steps, (step) => String.startsWith(step, "Executing")),
        Array.map(["4", "6", "7", "5", "3", "8", "9"], (id) => `Executing ${id}`)
      )
    })
  )

  it.effect.each<readonly [what: string, request: Request, images: Readonly<Record<string, ReadonlyArray<string>>>]>([
    ["under its prefix", { workflow: txt2img }, { "9": ["output/ComfyUI_00001_.png"] }],
    [
      "in the folder its prefix names",
      { workflow: changed("9", save("8", "cats/tabby")) },
      { "9": ["output/cats/tabby_00001_.png"] }
    ],
    [
      "where a prefix leads that climbs and comes back",
      { workflow: changed("9", save("8", "cats/../dogs/./rex")) },
      { "9": ["output/dogs/rex_00001_.png"] }
    ],
    [
      "at each saver, counting those of one name together",
      { workflow: { ...txt2img, "10": save("8", "ComfyUI"), "11": save("8", "other") } },
      {
        "9": ["output/ComfyUI_00001_.png"],
        "10": ["output/ComfyUI_00002_.png"],
        "11": ["output/other_00001_.png"]
      }
    ],
    [
      "after a latent of that name, which counts too",
      { workflow: changed("2", node("SaveLatent", { samples: ["3", 0], filename_prefix: "ComfyUI" })) },
      { "9": ["output/ComfyUI_00002_.png"] }
    ],
    [
      "only at the outputs asked for",
      { workflow: { ...txt2img, "10": save("8", "second") }, outputs: ["10"] },
      { "10": ["output/second_00001_.png"] }
    ],
    [
      "also at a saver that the output asked for reads from",
      {
        workflow: {
          ...txt2img,
          "10": node("SaveAndPass", { images: ["8", 0], filename_prefix: "first" }),
          "11": save("10", "second")
        },
        outputs: ["11"]
      },
      { "10": ["output/first_00001_.png"], "11": ["output/second_00001_.png"] }
    ],
    [
      "only at a node that runs, when another's file is missing",
      { workflow: { "1": load("gone.png"), "2": save("1"), "3": load("cat.png"), "4": save("3") } },
      { "4": ["output/pic_00001_.png"] }
    ],
    // `CheckpointLoaderSimple` gives a MODEL, a CLIP and a VAE.
    ["through a slot that Python takes from the end", vaeAt(-1), { "9": ["output/ComfyUI_00001_.png"] }]
  ])("saves an image %s", ([_what, request, images]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* imagesOf(request), images)
    })
  )

  it.effect("goes on counting from one run to the next, but not for one it refused", () =>
    Effect.gen(function* () {
      yield* imagesOf({ workflow: upscale })
      yield* refusal({ workflow: { ...upscale, "1": load("gone.png") } })
      assert.deepStrictEqual(yield* imagesOf({ workflow: upscale }), {
        "3": ["output/big_00002_.png"],
        "4": ["output/small_00002_.png"]
      })
    })
  )

  it.effect("shows an image from the temp folder, under a name of its own", () =>
    Effect.gen(function* () {
      const images = yield* imagesOf({ workflow: changed("9", node("PreviewImage", { images: ["8", 0] })) })
      assert.match(Array.join(images["9"] ?? [], " "), /^temp\/ComfyUI_temp_[a-z]{5}_00001_\.png$/)
    })
  )

  it.effect("serves the bytes of the images it gives, a PNG", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: changed("9", save("8", "cats/tabby")) }))
      const bytes = yield* Effect.forEach(ComfySchema.imagesOf(outputs), (image) => comfy("GetImage", image))
      assert.deepStrictEqual(bytes, [FakeComfy.imageBytes])
    })
  )

  it.effect.each<readonly [prefix: string, folder: string]>([
    ["../big", "/ComfyUI"],
    ["cats/../../../etc/big", "/etc"],
    ["/tmp/big", "/tmp"]
  ])("fails at a node that saves outside the output folder, as %s, after those before it", ([prefix, folder]) =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const promptId = yield* ComfySchema.randomPromptId
      const workflow = { ...upscale, "4": save("1", prefix), "5": save("1", "late") }
      const failed = yield* Effect.flip(ComfySchema.outputsOf(comfy("Run", { workflow, promptId })))
      assert.instanceOf(failed, ComfyError.RunFailed)
      assert.deepStrictEqual([failed.nodeId, failed.exceptionType], ["4", "Exception"])
      assert.strictEqual(
        failed.message,
        `**** ERROR: Saving image outside the output folder is not allowed.\n full_output_folder: ${folder}\n         output_dir: /ComfyUI/output`
      )
      const [entry] = yield* comfy("GetHistory", { promptId })
      assert.deepStrictEqual(Record.keys(entry?.outputs ?? {}), ["3"])
      // The node after it wrote nothing, so its count starts now.
      assert.deepStrictEqual(yield* imagesOf({ workflow: { "1": load("cat.png"), "5": save("1", "late") } }), {
        "5": ["output/late_00001_.png"]
      })
    })
  )
})

layer(sampleDryRun)("A latent saved outside the output folder", (it) => {
  it.effect("fails the run too", () =>
    Effect.gen(function* () {
      const workflow = changed("9", node("SaveLatent", { samples: ["3", 0], filename_prefix: "../big" }))
      const failed = yield* Effect.flip(run({ workflow }))
      assert.instanceOf(failed, ComfyError.RunFailed)
      assert.deepStrictEqual([failed.nodeId, failed.classType], ["9", "SaveLatent"])
    })
  )
})

layer(sampleDryRun, { buildPerTest: true })("A file that a dry run loads", (it) => {
  // As `LoadImage` of ComfyUI takes them: the first two the server lists.
  it.effect.each<readonly [image: string, passes: boolean]>([
    ["cat.png", true],
    ["cat.png [input]", true],
    ["gone.png", false],
    ["gone.png [input]", false],
    ["../gone.png", false],
    ["../../gone.png [output]", false],
    // No answer of the server's says whether it has these.
    ["pasted/image.png", true],
    ["pasted/image.png [input]", true],
    ["ComfyUI_00042_.png [output]", true],
    ["cats/tabby.png [temp]", true]
  ])("%s passes: %s", ([image, passes]) =>
    Effect.gen(function* () {
      const workflow = { "1": load(image), "2": save("1") }
      const missing = passes
        ? Effect.as(run({ workflow }), [])
        : Effect.map(refusal({ workflow }), (error) =>
            Array.map(ComfyError.missingInputFiles(error), ({ file }) => file)
          )
      assert.deepStrictEqual(yield* missing, passes ? [] : [image])
    })
  )

  it.effect("is there once uploaded, for a run and for a preflight", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const dryRun = yield* DryRun.DryRun
      const workflow = { ...upscale, "1": load("photo.png") }
      assert.isNotEmpty((yield* ComfyPreflight.check(workflow)).problems)
      const file = yield* comfy("UploadImage", { image: FakeComfy.imageBytes, filename: "photo.png" })
      assert.deepStrictEqual((yield* ComfyPreflight.check(workflow)).problems, [])
      assert.deepStrictEqual(Record.keys(yield* imagesOf({ workflow })), ["3", "4"])
      assert.deepStrictEqual(yield* dryRun.uploads, [{ file, bytes: FakeComfy.imageBytes }])
      assert.deepStrictEqual(yield* comfy("GetImage", file), FakeComfy.imageBytes)
    })
  )
})

layer(sampleDryRun, { buildPerTest: true })("What a dry run was asked", (it) => {
  it.effect("is every call with how it ended, and the workflows it queued", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const dryRun = yield* DryRun.DryRun
      const broken = changed("5", node("EmptyLatentImage", { width: 0, height: 512, batch_size: 1 }))
      yield* comfy("ListModels", { folder: "checkpoints" })
      yield* refusal({ workflow: broken })
      yield* comfy("QueuePrompt", { workflow: txt2img })
      assert.deepStrictEqual<unknown>(
        Array.map(yield* dryRun.calls, ({ end, payload, procedure }) => [
          procedure,
          payload,
          Predicate.hasProperty(end, "value")
        ]),
        [
          ["ListModels", { folder: "checkpoints" }, true],
          ["QueuePrompt", { workflow: broken }, false],
          ["QueuePrompt", { workflow: txt2img }, true]
        ]
      )
      assert.deepStrictEqual(yield* dryRun.queued, [txt2img])
    })
  )
})
