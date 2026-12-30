/** What `RunHistory` reads from hand-made runs of one text-to-image workflow. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Record, Result } from "effect"
import { RunHistory, type RunRecord } from "../../src/records/index.ts"
import { ApiWorkflow } from "../../src/workflow/index.ts"
import { notes } from "./notes.ts"
import {
  changed,
  editing,
  failed,
  id,
  type Inputs,
  lora,
  type More,
  node,
  outOfMemory,
  plainWith,
  posed,
  refused,
  run,
  sampled,
  server,
  type Settings,
  through,
  timed,
  took,
  unheard,
  type Workflow,
  workflow
} from "./pictures.ts"
import { allTold, differences, fixesOf, fixTold, idsOf, only, told, troubleOf, whyOf, whyTold } from "./telling.ts"

const large = { width: 1536, height: 1024 }

/** Contact was lost once ComfyUI had it. */
const lost: More = { outcome: { _tag: "Broken", error: "ComfyUnreachable" }, queued: 200 }

/** The same picture asked for again. */
const tried = (second: number, more: More) => run(second, { seed: 2 }, more)

const toUsualSize = "5 width 1536 to 1152, height 1024 to 768"

layer(Layer.empty)("what went wrong with a run", (it) => {
  it.effect("offers to leave out the upscaler that ran out of memory, and the size that worked", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(30, { seed: 104, ...large }, outOfMemory("11", "ImageUpscaleWithModel")), [
        run(10, { seed: 104 }),
        run(20, { seed: 105 })
      ])
      assert.deepStrictEqual(trouble.what, { _tag: "OutOfMemory", node: "11", classType: "ImageUpscaleWithModel" })
      assert.deepStrictEqual(whyTold(trouble.why), ["Setting", toUsualSize])
      assert.deepStrictEqual(
        Array.map(trouble.fixes, ({ done, patch }) => ({ done, patch })),
        [
          { done: undefined, patch: { "9": { inputs: { images: ["8", 0] } } } },
          // The run at the usual size with this seed is there already.
          { done: id(10), patch: { "5": { inputs: { width: 1152, height: 768 } } } }
        ]
      )
      assert.deepStrictEqual(
        Array.map(trouble.fixes, (each) => fixTold(each)),
        ["without ImageUpscaleWithModel (UpscaleModelLoader)", toUsualSize]
      )
    })
  )

  it.effect("goes no further from what was asked for than it has to", () =>
    Effect.sync(() => {
      const trouble = troubleOf(
        run(50, { sampler: "dpmpp_2m", cfg: 11, seed: 121 }),
        [
          run(10, { sampler: "dpmpp_2m", cfg: 5 }),
          run(20, { sampler: "dpmpp_2m", cfg: 7 }),
          run(30, { sampler: "dpmpp_2m", cfg: 2 }),
          run(40, { sampler: "euler", cfg: 10 })
        ],
        true
      )
      assert.deepStrictEqual(trouble.what, { _tag: "Black" })
      assert.deepStrictEqual(trouble.fixes, [
        {
          _tag: "Change",
          changes: [
            {
              _tag: "Inputs",
              nodes: [{ node: "3", classType: "KSampler" }],
              inputs: [{ input: "cfg", own: 11, other: 7 }]
            }
          ],
          patch: { "3": { inputs: { cfg: 7 } } },
          because: id(20),
          done: undefined
        }
      ])
    })
  )

  it.effect("offers each setting that one change alone made work, and blames neither for sure", () =>
    Effect.sync(() => {
      const trouble = troubleOf(
        run(30, { cfg: 11, seed: 3 }),
        [run(10, { cfg: 7 }), run(20, { cfg: 11, sampler: "ddim" })],
        true
      )
      assert.deepStrictEqual(whyTold(trouble.why), ["Unclear", "3 cfg 11 to 7"])
      assert.deepStrictEqual(
        Array.map(trouble.fixes, (each) => fixTold(each)),
        ["3 cfg 11 to 7", "3 sampler_name euler to ddim"]
      )
    })
  )

  it.effect("does not blame what comes after the node that failed", () =>
    Effect.sync(() => {
      const own = run(20, { model: "oil.safetensors" }, failed("3"))
      assert.deepStrictEqual(whyOf(own, run(10, { upscale: false })), [
        "Setting",
        "4 ckpt_name oil.safetensors to ink.safetensors"
      ])
    })
  )

  it.effect("offers to try again when the same settings worked before", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(20, { seed: 2 }, failed("3")), [run(10, { seed: 1 })])
      assert.deepStrictEqual(trouble.why, { _tag: "NotSettings", like: id(10), isSameSeed: false, differences: [] })
      assert.deepStrictEqual(trouble.fixes, [{ _tag: "Again", patch: {}, done: undefined }])
      // Someone did, before it or after it. That one still runs, or nobody knows how it ended.
      const offered = (other: RunRecord.RunRecord) => fixesOf(tried(20, failed("3")), run(10, { seed: 1 }), other)
      assert.deepStrictEqual(
        Array.map([{ outcome: undefined }, lost], (more) => [offered(tried(30, more)), offered(tried(5, more))]),
        [
          [[], []],
          [[], []]
        ]
      )
      assert.deepStrictEqual(offered(tried(30, failed("3"))), ["again"])
      // Whoever asked for the same after another had made it wanted it anyway.
      assert.deepStrictEqual(troubleOf(tried(20, failed("3")), [run(10, { seed: 1 }), tried(5, {})]).fixes, [
        { _tag: "Again", patch: {}, done: id(5) }
      ])
      // The same workflow with the same seed gives the same picture, so a black one is worth another try only then.
      const black = Array.map([1, 2], (seed) => troubleOf(run(20, { seed }), [run(10, { seed: 1 })], true))
      assert.deepStrictEqual(
        Array.map(black, ({ fixes, why }) => [...whyTold(why), ...Array.map(fixes, (each) => fixTold(each))]),
        [["NotSettings", "again"], ["NotSettings"]]
      )
      // One run with another seed says less: it can just as well have been the seed.
      const one = run(10, { seed: 1, cfg: 6 })
      const tries = [[one], [one, run(11, { seed: 3, cfg: 6 })], [run(10, { seed: 2, cfg: 6 })]]
      assert.deepStrictEqual(
        Array.map(tries, (each) => whyTold(troubleOf(run(20, { seed: 2, cfg: 12 }), each, true).why)),
        Array.map(["Unclear", "Setting", "Setting"], (tag) => [tag, "3 cfg 12 to 6"])
      )
      // ComfyUI made only a part of the one that came out well, and may be making all of it now.
      const unsaved = Record.keys(Record.filter(workflow(), (_, at) => at !== "9"))
      const partly = run(10, { seed: 1 }, { leftOut: [{ code: "value_not_in_list", node: "9" }], cached: unsaved })
      const others = [[partly], [partly, run(30, { seed: 1 }, { outcome: undefined })]]
      assert.deepStrictEqual(
        Array.map(others, (each) => troubleOf(run(20, { seed: 1 }), each, true).fixes),
        [[{ _tag: "Again", patch: {}, done: undefined }], []]
      )
    })
  )

  it.effect("offers no change of many settings at once", () =>
    Effect.sync(() => {
      const other = run(10, { model: "oil.safetensors", steps: 8, sampler: "lcm", upscale: false })
      const own = run(20, {}, failed("11", "ImageUpscaleWithModel"))
      assert.strictEqual(whyOf(own, other).length, 5)
      assert.deepStrictEqual(fixesOf(own, other), [])
    })
  )

  it.effect("has nothing to say of a run that has no other to go by", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(10, {}, failed("3")), [])
      assert.deepStrictEqual([trouble.why, trouble.fixes], [{ _tag: "Unknown" }, []])
      assert.deepStrictEqual(RunHistory.trouble(RunHistory.make([]), id(20)), Option.none())
      assert.deepStrictEqual(whyOf(run(20, {}, { ...failed("3"), workflow: undefined }), run(10, {})), ["Unknown"])
    })
  )

  it.effect("finds no trouble in a run that someone stopped, or that is still going", () =>
    Effect.sync(() => {
      const history = RunHistory.make([
        run(10, {}),
        run(20, { cfg: 9 }, { outcome: { _tag: "Stopped" } }),
        run(30, { cfg: 9 }, { outcome: { _tag: "Interrupted" } }),
        run(40, { cfg: 9 }, { outcome: undefined, ended: undefined })
      ])
      assert.deepStrictEqual(
        Array.map([10, 20, 30, 40], (second) => RunHistory.trouble(history, id(second))),
        Array.replicate(Option.none(), 4)
      )
    })
  )

  it.effect("puts the runs together that failed for the same reason, the newest first", () =>
    Effect.sync(() => {
      const history = RunHistory.make(
        [
          run(10, { seed: 104 }),
          run(20, { seed: 104, ...large }, outOfMemory("11", "ImageUpscaleWithModel", 6.75)),
          run(30, { seed: 121, cfg: 14 }),
          run(40, { seed: 105, ...large }, outOfMemory("11", "ImageUpscaleWithModel", 6.8))
        ],
        { isBlack: (each) => each.id === id(30) }
      )
      assert.deepStrictEqual(
        Array.map(RunHistory.troubles(history), (same) => Array.map(same, (trouble) => trouble.run)),
        [[id(40), id(20)], [id(30)]]
      )
      // Two LoRAs are two reasons.
      const styled = Array.map(["gold", "ink", "gold"], (file, i) =>
        run(20 + i, through({ "12": lora(file) }), failed("3"))
      )
      assert.deepStrictEqual(
        Array.map(RunHistory.troubles(RunHistory.make([run(10, plainWith()), ...styled])), (same) =>
          Array.map(same, (trouble) => trouble.run)
        ),
        [[id(22), id(20)], [id(21)]]
      )
    })
  )
})

const saved = (as: string) => plainWith(changed("9", { filename_prefix: as }))

/** With an upscaler on a branch of its own: the picture is saved as it is, too. */
const branched: Workflow = plainWith({
  "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
  "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: ["8", 0] }),
  "12": node("SaveImage", { images: ["11", 0] })
})

/** Why a picture came out black, when the workflow without anything more gave a good one. */
const black = (own: Workflow) => whyTold(troubleOf(run(20, own), [run(10, plainWith())], true).why)

layer(Layer.empty)("what can be the reason", (it) => {
  it.effect("is no guidance or prompt when a node raised an error, but what that node itself was told", () =>
    Effect.sync(() => {
      const words = { text: "~aaaaaaaaaaaa" }
      assert.deepStrictEqual(
        [
          whyOf(run(20, { cfg: 7, ...words }, failed("3")), run(10, {})),
          whyOf(run(20, words, failed("6", "CLIPTextEncode")), run(10, {})),
          whyOf(run(20, saved("~aaaaaaaaaaaa"), failed("9", "SaveImage")), run(10, saved("~bbbbbbbbbbbb")))
        ],
        [
          ["NotSettings", "3 cfg 7 to 6", "6 text ~aaaaaaaaaaaa to ~3f2a9c01b2c3"],
          ["Unclear", "6 text ~aaaaaaaaaaaa to ~3f2a9c01b2c3"],
          ["Unclear", "9 filename_prefix ~aaaaaaaaaaaa to ~bbbbbbbbbbbb"]
        ]
      )
    })
  )

  it.effect("is no node that only shows or saves a black picture, but may be one that made another from it", () =>
    Effect.sync(() => {
      const shows = ["PreviewImage", "Image Comparer (rgthree)", "VHS_VideoCombine"]
      assert.deepStrictEqual(
        Array.map(shows, (classType) => black(plainWith({ "14": node(classType, { images: ["8", 0] }) }))),
        Array.map(shows, (classType) => ["NotSettings", `${classType} to nothing, read by nothing`])
      )
      assert.deepStrictEqual(black(branched), [
        "Unclear",
        "ImageUpscaleWithModel (UpscaleModelLoader)+SaveImage to nothing, read by nothing"
      ])
    })
  )

  it.effect("is around the run when the error says so", () =>
    Effect.sync(() => {
      const errors = [
        { message: "No space left on device" },
        { exceptionType: "requests.exceptions.ConnectionError" },
        { exceptionType: "PermissionError" }
      ]
      const troubles = Array.map(errors, (error) =>
        troubleOf(run(20, { steps: 7 }, failed("9", "SaveImage", error)), [run(10, {})])
      )
      assert.deepStrictEqual(
        Array.map(troubles, ({ why }) => whyTold(why)),
        [
          ["Surroundings", "disk"],
          ["Surroundings", "network"],
          ["Surroundings", "access"]
        ]
      )
      assert.deepStrictEqual(
        Array.map(troubles, ({ fixes }) => Array.map(fixes, (each) => fixTold(each))),
        [["again"], ["again"], ["again"]]
      )
      // An answer that says no is one: asking again gives the same.
      const refusing = failed("9", "SaveImage", { exceptionType: "requests.exceptions.HTTPError" })
      assert.deepStrictEqual(whyOf(run(20, { steps: 7 }, refusing), run(10, {})), ["Unclear", "3 steps 7 to 28"])
    })
  )
})

layer(Layer.empty)("the runs that tell why another failed", (it) => {
  it.effect("ran on the same ComfyUI and GPU", () =>
    Effect.sync(() => {
      const own = (more: More = {}) => run(20, large, { ...outOfMemory("3"), ...more })
      const faster = { ...server, devices: [{ name: "cuda:0 NVIDIA RTX PRO 6000", vramTotal: 96e9 }] }
      assert.deepStrictEqual(whyOf(own(), run(10, {}, { server: faster })), ["Unknown"])
      // A host with several ComfyUIs behind it does not say which one it was.
      const unknown = { server: { url: "https://comfy.example" } }
      assert.deepStrictEqual(troubleOf(own(unknown), [run(10, {}, unknown)]).why, {
        _tag: "Unknown",
        isGpuUnknown: true
      })
      assert.deepStrictEqual(troubleOf(own(), [run(10, {}, unknown)]).why, { _tag: "Unknown" })
      assert.deepStrictEqual(whyOf(own(), run(10, large, { server: faster }), run(11, {})), ["Setting", toUsualSize])
    })
  )

  it.effect("got past the node that failed", () =>
    Effect.sync(() => {
      // ComfyUI leaves out what it can't check, and runs the rest.
      const without = run(10, {}, { cached: ["3", "4", "5", "6", "7", "8"] })
      assert.deepStrictEqual(whyOf(run(20, {}, failed("11", "ImageUpscaleWithModel")), without), ["Unknown"])
      assert.deepStrictEqual(whyOf(run(20, {}, failed("3")), without), ["NotSettings"])
    })
  )

  it.effect("have their texts hidden with the same key", () =>
    Effect.sync(() => {
      const own = run(20, editing("~aaaaaaaaaaaa"), failed("5", "VAEEncode"))
      const other = editing("~bbbbbbbbbbbb")
      assert.deepStrictEqual(whyOf(own, run(10, other)), ["Unclear", "12 image ~aaaaaaaaaaaa to ~bbbbbbbbbbbb"])
      assert.deepStrictEqual(whyOf(own, run(10, other, { key: "77aa01b2" })), ["Unknown"])
    })
  )

  it.effect("are of the same workflow", () =>
    Effect.sync(() => {
      const other: Workflow = {
        "3": node("KSampler", { steps: 4, seed: 1 }),
        "4": node("UNETLoader", { unet_name: "ink.safetensors" }),
        "9": node("SaveImage", { images: ["3", 0] })
      }
      assert.deepStrictEqual(whyOf(run(20, {}, failed("3")), run(10, other)), ["Unknown"])
    })
  )
})

const chain = (...files: ReadonlyArray<string>) =>
  through(Record.fromEntries(Array.map(files, (file, index) => [`${30 + index}`, lora(file)])))

const patched = (own: Workflow, other: Workflow) => {
  const [first] = troubleOf(run(20, own, failed("3")), [run(10, other)]).fixes
  return ApiWorkflow.diff(other, Result.getOrThrow(ApiWorkflow.patch(own, first?.patch ?? {})))
}

const enlarge = (from: string) => node("LatentUpscaleBy", { samples: [from, 0], scale_by: 2 })
const sharpen = (from: string) => node("LatentSharpen", { samples: [from, 0] })
/** With a picture that is made of a large one and of what the sampler gives. The two can read from each other. */
const blended = (first: string, second: string): Workflow =>
  plainWith({
    "11": enlarge(first),
    "12": node("LatentBlend", { samples1: [second, 0], samples2: ["3", 0] }),
    ...changed("8", { samples: ["12", 0] })
  })

/** One number is the width of the picture, and what it is scaled to afterwards. */
const rescaled = (width: number, seed: number): Workflow =>
  plainWith({
    "20": node("PrimitiveInt", { value: width }),
    "30": node("ImageScale", { image: ["8", 0], width: ["20", 0], height: 768, upscale_method: "lanczos" }),
    "9": node("SaveImage", { images: ["30", 0] }),
    ...changed("5", { width: ["20", 0] }),
    ...changed("3", { seed })
  })

layer(Layer.empty)("what would help", (it) => {
  it.effect("is a patch that makes the workflow like the one that worked", () =>
    Effect.sync(() => {
      // The LoRA that it does without stays, with nothing that reads from it.
      const shorter = patched(chain("a", "b"), chain("a"))
      assert.deepStrictEqual([shorter.added, shorter.changed, shorter.removed], [["31"], [], []])
      const other = patched(chain("a", "x", "c"), chain("a", "b", "c"))
      assert.deepStrictEqual([other.added, other.changed, other.removed], [[], [], []])
    })
  )

  it.effect("changes all that one node gives its value to, also after the node that failed", () =>
    Effect.sync(() => {
      const [fix] = troubleOf(run(20, rescaled(1536, 2), outOfMemory("3")), [run(10, rescaled(1152, 1))]).fixes
      assert.deepStrictEqual(fix?.patch, {
        "5": { inputs: { width: 1152, height: 768 } },
        "30": { inputs: { width: 1152 } }
      })
      // It would give what the program gives with the smaller number.
      const made = troubleOf(run(20, rescaled(1536, 1), outOfMemory("3")), [run(10, rescaled(1152, 1))]).fixes
      assert.deepStrictEqual(made[0]?.done, id(10))
    })
  )

  it.effect("is not what was tried already, and went wrong in the same way", () =>
    Effect.sync(() => {
      const plain = { upscale: false }
      const own = run(20, { ...plain, seed: 2, ...large }, outOfMemory("3"))
      const worked = run(10, { ...plain, seed: 1 })
      const again = (seed: number, more: More) => run(30 + seed, { ...plain, seed }, more)
      assert.deepStrictEqual([whyOf(own, worked), fixesOf(own, worked)], [["Setting", toUsualSize], [toUsualSize]])
      const tries = [worked, again(2, outOfMemory("3"))]
      assert.deepStrictEqual([whyOf(own, ...tries), fixesOf(own, ...tries)], [["Unclear", toUsualSize], []])
      // The next smaller size that worked is still to try.
      const smaller = run(5, { ...plain, seed: 1, width: 832, height: 576 })
      assert.deepStrictEqual(fixesOf(own, smaller, ...tries), ["5 width 1536 to 832, height 1024 to 576"])
      // So is one with two changes, or none is left when a node after that one had too little memory as well.
      const lighter = run(5, { ...plain, seed: 1, width: 832, height: 576, model: "oil.safetensors" })
      assert.strictEqual(fixesOf(own, lighter, ...tries).length, 1)
      assert.deepStrictEqual(fixesOf(own, worked, again(2, outOfMemory("8", "VAEDecode"))), [])
      // Something else can have used the memory when it was another picture, when it failed for another reason, or when
      // it worked another time.
      for (const others of [
        [again(3, outOfMemory("3"))],
        [again(2, failed("3"))],
        [again(2, outOfMemory("3")), run(40, { ...plain, seed: 2 })]
      ]) {
        assert.deepStrictEqual(fixesOf(own, worked, ...others), [toUsualSize])
      }
      const strong = run(20, { ...plain, seed: 2, cfg: 30 })
      const isBlack = (each: RunRecord.RunRecord) => each.id !== worked.id
      for (const [others, count] of [
        [[], 1],
        [[again(2, {})], 0]
      ] as const) {
        const { fixes } = only(RunHistory.trouble(RunHistory.make([worked, strong, ...others], { isBlack }), strong.id))
        assert.strictEqual(fixes.length, count)
      }
    })
  )

  it.effect("leaves the upscaler out of all that reads from it", () =>
    Effect.sync(() => {
      const previewed = { ...workflow(), "13": node("PreviewImage", { images: ["11", 0] }) }
      const [first] = troubleOf(run(10, previewed, outOfMemory("11", "ImageUpscaleWithModel")), []).fixes
      assert.deepStrictEqual(first?.patch, {
        "9": { inputs: { images: ["8", 0] } },
        "13": { inputs: { images: ["8", 0] } }
      })
    })
  )

  it.effect("is not to leave out what gives nothing new without, or the picture that was only loaded", () =>
    Effect.sync(() => {
      const enlarging: Workflow = {
        "4": node("LoadImage", { image: "~3f2a9c01b2c3" }),
        "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
        "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: ["4", 0] }),
        "9": node("SaveImage", { images: ["11", 0] })
      }
      const enlarged = outOfMemory("11", "ImageUpscaleWithModel")
      assert.deepStrictEqual(fixesOf(run(10, enlarging, enlarged)), [])
      // Without the upscaler, the second save node would save the same picture again.
      const trouble = troubleOf(run(20, branched, enlarged), [run(10, plainWith())])
      assert.deepStrictEqual(whyTold(trouble.why), [
        "Setting",
        "ImageUpscaleWithModel (UpscaleModelLoader)+SaveImage to nothing, read by nothing"
      ])
      assert.deepStrictEqual(trouble.fixes, [])
    })
  )

  it.effect("is not to leave out what the rest of the workflow counts on", () =>
    Effect.sync(() => {
      // Half as many frames would run half as long.
      const smooth = plainWith({
        "60": node("RIFE VFI", { multiplier: 2, frames: ["8", 0] }),
        "9": node("VHS_VideoCombine", { frame_rate: 32, images: ["60", 0] })
      })
      // The ControlNet can't use the picture itself, and the second pass would be as small as the first.
      const guided = plainWith({
        "50": node("DepthAnythingV2Preprocessor", { resolution: 1024, image: ["8", 0] }),
        "51": node("ControlNetApply", { strength: 1, conditioning: ["6", 0], image: ["50", 0] }),
        "52": node("KSampler", { seed: 2, model: ["4", 0], positive: ["51", 0], latent_image: ["3", 0] }),
        "53": node("VAEDecode", { samples: ["52", 0], vae: ["4", 2] }),
        ...changed("9", { images: ["53", 0] })
      })
      const again = plainWith({
        "60": node("ImageScaleBy", { scale_by: 2, image: ["8", 0] }),
        "61": node("VAEEncode", { pixels: ["60", 0], vae: ["4", 2] }),
        "62": node("KSampler", { seed: 2, model: ["4", 0], latent_image: ["61", 0] }),
        "63": node("VAEDecode", { samples: ["62", 0], vae: ["4", 2] }),
        ...changed("9", { images: ["63", 0] })
      })
      assert.deepStrictEqual(
        [
          fixesOf(run(10, smooth, outOfMemory("60", "RIFE VFI"))),
          fixesOf(run(10, guided, outOfMemory("50", "DepthAnythingV2Preprocessor"))),
          fixesOf(run(10, again, outOfMemory("60", "ImageScaleBy")))
        ],
        [[], [], []]
      )
    })
  )

  it.effect("is not another source when that leaves out a node, or has some read from each other in a circle", () =>
    Effect.sync(() => {
      const enlarged = plainWith({ "11": enlarge("3"), "12": sharpen("11"), ...changed("8", { samples: ["12", 0] }) })
      const sharpened = run(
        10,
        plainWith({ "11": enlarge("12"), "12": sharpen("3"), ...changed("8", { samples: ["11", 0] }) })
      )
      const trouble = (at: string) => troubleOf(run(20, enlarged, outOfMemory(at, "SomeNode")), [sharpened])
      const [first, second] = [
        "11 samples something else to something else",
        "12 samples something else to something else"
      ]
      // The decoder reads from the second. So the first one would read from what reads from it, or not run at all.
      assert.deepStrictEqual(
        Array.map(["11", "12"], (at) => [whyTold(trouble(at).why), trouble(at).fixes]),
        [
          [["Unclear", first], []],
          [["Unclear", first, second], []]
        ]
      )
      assert.deepStrictEqual(
        Array.map(troubleOf(run(20, enlarged), [sharpened], true).fixes, ({ patch }) => patch),
        [
          {
            "8": { inputs: { samples: ["11", 0] } },
            "11": { inputs: { samples: ["12", 0] } },
            "12": { inputs: { samples: ["3", 0] } }
          }
        ]
      )
    })
  )

  it.effect("has no nodes read from each other in a circle, also when all of them would still run", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(20, blended("3", "11"), outOfMemory("11", "SomeNode")), [
        run(10, blended("12", "3"))
      ])
      assert.deepStrictEqual(whyTold(trouble.why), ["Unclear", "11 samples something else to something else"])
      assert.deepStrictEqual(trouble.fixes, [])
    })
  )

  it.effect("is not known when a patch can't do it", () =>
    Effect.sync(() => {
      const detailed: Workflow = plainWith({
        "11": node("FaceDetailer", { image: ["8", 0], steps: 20 }),
        "12": node("PreviewImage", { images: ["11", 1] }),
        "9": node("SaveImage", { images: ["11", 0] })
      })
      // The node that shows its result keeps it running.
      const own = run(20, detailed, failed("11", "FaceDetailer"))
      assert.strictEqual(whyOf(own, run(10, plainWith()))[0], "Setting")
      assert.deepStrictEqual(fixesOf(own, run(10, plainWith())), [])
      // There is a node to add.
      assert.deepStrictEqual(
        fixesOf(run(20, plainWith(), failed("3")), run(10, through({ "14": node("Other", {}) }))),
        []
      )
    })
  )

  it.effect("is not known when the record hides it", () =>
    Effect.sync(() => {
      const [one, two] = ["~aaaaaaaaaaaa", "~bbbbbbbbbbbb"]
      const titled = (steps: number): Workflow => ({
        ...plainWith({ "8": node("VAEDecode", { samples: [one, 0], vae: ["4", 2] }) }),
        [one]: node("KSampler", { seed: 1, steps, model: ["4", 0], latent_image: ["3", 0] })
      })
      const fancy = (input: string, value: number | readonly [string, number]) =>
        plainWith({
          ...changed("3", { [input]: value }),
          [one]: node("CheckpointLoaderSimple", { ckpt_name: "oil.safetensors" }),
          [two]: node("SaveImage", { images: [one, 0] })
        })
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow, at: string]> = [
        [titled(20), titled(30), one],
        [fancy(two, 5), fancy(two, 1), "3"],
        [fancy("model", ["4", 0]), fancy("model", [one, 0]), "3"]
      ]
      for (const [own, other, at] of pairs) {
        const trouble = troubleOf(run(20, own, failed(at)), [run(10, other)])
        assert.deepStrictEqual([whyTold(trouble.why)[0], trouble.fixes], ["Unclear", []])
      }
    })
  )

  it.effect("is done only by a run that made all of it, with the same seed", () =>
    Effect.sync(() => {
      const own = run(20, { seed: 105, ...large }, outOfMemory("11", "ImageUpscaleWithModel"))
      const doneBy = (...others: ReadonlyArray<RunRecord.RunRecord>) => troubleOf(own, others).fixes[0]?.done
      assert.strictEqual(
        doneBy(
          run(10, { seed: 104 }),
          run(30, { seed: 106, ...large, upscale: false }),
          run(40, { seed: 105, ...large, upscale: false })
        ),
        id(40)
      )
      assert.strictEqual(doneBy(run(30, { seed: 106, ...large, upscale: false })), undefined)

      // The other did not enlarge it, or ComfyUI left that out.
      const again = (other: RunRecord.RunRecord) => troubleOf(run(20, branched, failed("3")), [other]).fixes[0]
      const leftOut: More = {
        leftOut: [{ code: "value_not_in_list", node: "10" }],
        cached: Record.keys(plainWith())
      }
      assert.deepStrictEqual(
        Array.map([run(10, plainWith()), run(10, branched, leftOut), run(10, branched)], (other) => again(other)?.done),
        [undefined, undefined, id(10)]
      )
    })
  )
})

const lacks: RunRecord.Problem = {
  code: "value_not_in_list",
  node: "4",
  classType: "CheckpointLoaderSimple",
  input: "ckpt_name"
}
const gone = "gone.safetensors"
const toInk = "4 ckpt_name gone.safetensors to ink.safetensors"

/** With a node that holds the guidance. */
const guided = (cfg: number): Workflow =>
  plainWith({ "20": node("PrimitiveFloat", { value: cfg }), ...changed("3", { cfg: ["20", 0] }) })

const lacking = (at: string) => refused({ code: "missing_node_type", node: at, classType: "SomeNode" })

layer(Layer.empty)("a run that ComfyUI refused", (it) => {
  it.effect("has the reason in the inputs that it named", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(20, { model: gone }, refused(lacks)), [run(10, { steps: 20, cfg: 4 })])
      assert.deepStrictEqual(trouble.what, {
        _tag: "Refused",
        error: "PromptValidationError",
        problems: [{ ...lacks, value: gone }]
      })
      assert.deepStrictEqual(whyTold(trouble.why), ["Setting", toInk])
      assert.deepStrictEqual(
        Array.map(trouble.fixes, (each) => fixTold(each)),
        [toInk]
      )
    })
  )

  it.effect("is helped only by what touches all of them", () =>
    Effect.sync(() => {
      const tooHigh: RunRecord.Problem = {
        code: "value_bigger_than_max",
        node: "3",
        classType: "KSampler",
        input: "cfg"
      }
      const own = run(20, { cfg: 400, model: gone }, refused(tooHigh, lacks))
      assert.deepStrictEqual(whyOf(own, run(10, {})), ["Setting", "3 cfg 400 to 6", toInk])
      assert.deepStrictEqual(fixesOf(own, run(10, {})), [`3 cfg 400 to 6 and ${toInk}`])
      assert.deepStrictEqual(whyOf(own, run(10, { cfg: 400 })), ["Unclear", toInk])
      assert.deepStrictEqual(fixesOf(own, run(10, { cfg: 400 })), [])
      // An input that nothing was linked to.
      const loose = plainWith({ "9": node("SaveImage", { filename_prefix: "~5f0c1ab2c3d4" }) })
      const missing = refused({ code: "required_input_missing", node: "9", classType: "SaveImage", input: "images" })
      assert.deepStrictEqual(troubleOf(run(20, loose, missing), [run(10, plainWith())]).fixes[0]?.patch, {
        "9": { inputs: { images: ["8", 0] } }
      })
    })
  )

  it.effect("is helped by a value that worked, also when another node holds it", () =>
    Effect.sync(() => {
      const tooHigh = { code: "value_bigger_than_max", node: "20", classType: "PrimitiveFloat", input: "value" }
      const trouble = troubleOf(run(20, guided(400), refused(tooHigh)), [run(10, guided(6))])
      assert.deepStrictEqual(whyTold(trouble.why), ["Setting", "3 cfg 400 to 6"])
      assert.deepStrictEqual(trouble.fixes[0]?.patch, { "3": { inputs: { cfg: 6 } } })
    })
  )

  it.effect("is not helped by a value that was refused as well", () =>
    Effect.sync(() => {
      const missing: RunRecord.Problem = {
        code: "value_not_in_list",
        node: "4",
        classType: "CheckpointLoaderSimple",
        input: "ckpt_name"
      }
      const own = run(20, { model: "oil.safetensors" }, refused(missing))
      const worked = run(10, { seed: 5 })
      assert.deepStrictEqual(fixesOf(own, worked), ["4 ckpt_name oil.safetensors to ink.safetensors"])
      // The file is gone since the run that had it.
      assert.deepStrictEqual(fixesOf(own, worked, run(30, {}, refused(missing))), [])
    })
  )

  it.effect("is not helped by a setting when a node or a seed was refused", () =>
    Effect.sync(() => {
      const added = plainWith({ "30": node("SomeNode", { image: ["8", 0] }), ...changed("9", { images: ["30", 0] }) })
      const own = run(20, added, refused({ code: "missing_node_type", node: "30", classType: "SomeNode" }))
      assert.deepStrictEqual(whyOf(own, run(10, plainWith())), ["Setting", "SomeNode to nothing, read by 9"])
      assert.deepStrictEqual(fixesOf(own, run(10, plainWith())), [])
      const seed = refused({ code: "value_smaller_than_min", node: "3", classType: "KSampler", input: "seed" })
      const trouble = troubleOf(run(20, { seed: -1 }, seed), [run(10, {})])
      assert.deepStrictEqual([trouble.why, trouble.fixes], [{ _tag: "Unknown" }, []])
    })
  )

  it.effect("is said once of a node that ComfyUI lacks, whether or not a run did without it", () =>
    Effect.sync(() => {
      const added = plainWith({ "30": node("SomeNode", { image: ["8", 0] }), ...changed("9", { images: ["30", 0] }) })
      const alone = {
        "1": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
        "2": node("SomeNode", { image: ["1", 0] }),
        "3": node("SaveImage", { images: ["2", 0] })
      }
      const history = RunHistory.make([
        run(10, plainWith()),
        run(20, added, lacking("30")),
        run(21, alone, lacking("2"))
      ])
      assert.deepStrictEqual(
        Array.map(RunHistory.troubles(history), (same) =>
          Array.map(same, ({ run: its, why: { _tag: tag } }) => [its, tag])
        ),
        [
          [
            [id(21), "Unknown"],
            [id(20), "Setting"]
          ]
        ]
      )
    })
  )

  it.effect("tells nothing of another ComfyUI", () =>
    Effect.sync(() => {
      const elsewhere = { server: { ...server, url: "http://gpu:8188" } }
      assert.deepStrictEqual(whyOf(run(20, { model: gone }, refused(lacks)), run(10, {}, elsewhere)), ["Unknown"])
    })
  )
})

const broken = (error: string, status?: number, more: More = {}): RunRecord.RunRecord =>
  run(20, { seed: 2 }, { outcome: { _tag: "Broken", error, status }, ...unheard, ...more })

const read = (own: RunRecord.RunRecord) => {
  const { fixes, what } = troubleOf(own, [run(10, { seed: 1 })])
  const { _tag: tag } = what
  return [tag, ...Array.map(fixes, (each) => fixTold(each))]
}

/** One that ComfyUI did not let in. */
const turnedAway = (second: number, seed: number): RunRecord.RunRecord => ({
  ...broken("ErrorStatus", 401),
  id: id(second),
  workflow: workflow({ seed })
})

/** What went wrong with each of these runs, and what would help. */
const allTroubles = (...runs: ReadonlyArray<RunRecord.RunRecord>) =>
  Array.map(Array.flatten(RunHistory.troubles(RunHistory.make(runs))), ({ fixes, run: of, what: { _tag: tag } }) => [
    of,
    tag,
    ...Array.map(fixes, (each) => fixTold(each))
  ])

layer(Layer.empty)("a run that lost ComfyUI", (it) => {
  // It gave no answer when it was asked what it is, as the run started.
  const unseen: More = { server: { url: server.url, answered: false } }

  it.effect("was not queued as long as nothing says so", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(read(broken("ComfyUnreachable", undefined, unseen)), ["NotQueued", "again"])
      assert.deepStrictEqual(read(broken("ErrorStatus", 503)), ["NotQueued", "again"])
      assert.deepStrictEqual(troubleOf(broken("ErrorStatus", 503), []).what, {
        _tag: "NotQueued",
        error: "ErrorStatus",
        status: 503,
        mayBeThere: false
      })
      // A server in front of ComfyUI says these, and may have passed the workflow on.
      for (const status of [502, 504, 520, 521, 522, 523, 524]) {
        assert.deepStrictEqual(read(broken("ErrorStatus", status)), ["Lost"])
      }
      // Another time it can go better, or the same would come of it again.
      for (const status of [408, 429, 500, 501, 519, 525]) {
        assert.deepStrictEqual(read(broken("ErrorStatus", status)), ["NotQueued", "again"])
      }
      for (const status of [400, 401, 407, 409, 428, 430, 499]) {
        assert.deepStrictEqual(read(broken("ErrorStatus", status)), ["NotQueued"])
      }
      assert.deepStrictEqual(read(broken("PlatformError")), ["NotQueued"])
      assert.deepStrictEqual(read(broken("ComfyUnreachable", undefined, { ...unseen, workflow: undefined })), [
        "NotQueued"
      ])
    })
  )

  it.effect("may be there from before when the program gave its prompt the id, so it is not offered again", () =>
    Effect.sync(() => {
      const cases: ReadonlyArray<readonly [error: string, status: number | undefined, more?: More]> = [
        ["ComfyUnreachable", undefined, unseen],
        ["ErrorStatus", 503],
        ["ErrorStatus", 401],
        ["PlatformError", undefined]
      ]
      for (const [error, status, more] of cases) {
        const { fixes, what } = troubleOf(broken(error, status, { ...more, promptId: "0a1b" }), [run(10, { seed: 1 })])
        assert.deepStrictEqual(what, { _tag: "NotQueued", error, status, mayBeThere: true })
        assert.deepStrictEqual(fixes, [])
      }
    })
  )

  it.effect("may still run once it can have been queued, so it is not offered again", () =>
    Effect.sync(() => {
      // ComfyUI was there when the run started, and may have got the workflow just before it was gone.
      assert.deepStrictEqual(read(broken("ComfyUnreachable")), ["Lost"])
      // So may one of several behind a host, which didn't say which of them it would be.
      const host: More = { server: { url: "ws://127.0.0.1:8189", answered: true } }
      assert.deepStrictEqual(read(broken("ComfyUnreachable", undefined, host)), ["Lost"])
      assert.deepStrictEqual(read(broken("ComfyUnreachable", undefined, { ...unseen, queued: 200 })), ["Lost"])
      assert.deepStrictEqual(read(broken("ComfyUnreachable", undefined, { promptId: "0a1b" })), ["Lost"])
      assert.deepStrictEqual(read(broken("ComfyUnreachable", undefined, { ...unseen, running: 300 })), ["Lost"])
      assert.deepStrictEqual(read(broken("InvalidAnswer", 200)), ["Lost"])
    })
  )

  it.effect("may have finished while nobody looked when ComfyUI no longer has it", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(read(broken("PromptNotFound", undefined, { queued: 200 })), ["Dropped"])
      assert.deepStrictEqual(read(broken("PromptNotFound", undefined, { queued: 200, running: 210 })), ["Lost"])
    })
  )

  it.effect("is offered again only when another run gave the same", () =>
    Effect.sync(() => {
      const again: RunHistory.Fix = { _tag: "Again", patch: {}, done: id(10) }
      assert.deepStrictEqual(
        Array.map(
          [
            broken("ComfyUnreachable", undefined, { queued: 200 }),
            broken("PromptNotFound", undefined, { queued: 200 }),
            // Someone watched it by its id, and never heard of it.
            broken("PromptNotFound"),
            broken("ErrorStatus", 503, { promptId: "0a1b" })
          ],
          (own) => troubleOf(own, [run(10, { seed: 2 })]).fixes
        ),
        [[again], [again], [again], [again]]
      )
      // Whether it had the same words is not known when they were hidden with another key.
      const elsewhere = run(10, { seed: 2 }, { key: "another" })
      assert.deepStrictEqual(troubleOf(broken("ComfyUnreachable"), [elsewhere]).fixes, [])
    })
  )

  it.effect("is not offered again while nobody knows what became of another try", () =>
    Effect.sync(() => {
      const own = broken("ComfyUnreachable", undefined, unseen)
      const asked = (other: RunRecord.RunRecord) => {
        const { fixes, open } = troubleOf(own, [other])
        return [open, ...Array.map(fixes, (each) => fixTold(each))]
      }
      const dropped: More = { outcome: { _tag: "Broken", error: "PromptNotFound" }, queued: 200, running: undefined }
      // Before it, as when a program tries again under the same id, or after it.
      for (const at of [10, 30]) {
        for (const more of [lost, dropped, { outcome: undefined }, { outcome: { _tag: "Stopped" } }] as const) {
          assert.deepStrictEqual(asked(run(at, { seed: 2 }, more)), [id(at)])
        }
        assert.deepStrictEqual(asked({ ...own, id: id(at), promptId: "0a1b" }), [id(at)])
        // What asked for something else says nothing, and neither does one that was not queued either, or that ended.
        for (const other of [
          run(at, { seed: 3 }, lost),
          { ...own, id: id(at) },
          { ...own, id: id(at), outcome: { _tag: "Stopped" } as const },
          run(at, { seed: 2 }, { outcome: { _tag: "Interrupted" } }),
          run(at, { seed: 2 }, failed("3"))
        ]) {
          assert.deepStrictEqual(asked(other), [undefined, "again"])
        }
      }
      // It does not matter then what became of the others.
      const { fixes } = troubleOf(own, [run(10, { seed: 2 }, lost), run(30, { seed: 2 })])
      assert.deepStrictEqual(fixes, [{ _tag: "Again", patch: {}, done: id(30) }])
    })
  )

  it.effect("is settled by another run that saw how the same prompt ended", () =>
    Effect.sync(() => {
      const promptId = "0a0b0c0d-0000-4000-8000-000000000001"
      const first = tried(10, { ...lost, promptId })
      const second = broken("ComfyUnreachable", undefined, unseen)
      const seen = (more: More) => tried(30, { ...more, promptId })
      assert.deepStrictEqual(allTroubles(first, second), [
        [id(20), "NotQueued"],
        [id(10), "Lost"]
      ])
      assert.deepStrictEqual(allTroubles(first, seen({})), [])
      assert.deepStrictEqual(allTroubles(first, seen({ outcome: { _tag: "Interrupted" } })), [])
      assert.deepStrictEqual(allTroubles(tried(5, { ...failed("3"), promptId }), first, seen({})), [
        [id(5), "Failed", "again"]
      ])
      // The prompt is not there any more, so the second try can be made again.
      assert.deepStrictEqual(allTroubles(first, second, seen(failed("3"))), [
        [id(30), "Failed"],
        [id(20), "NotQueued", "again"]
      ])
      // It may go on when only whoever followed it stopped.
      assert.deepStrictEqual(allTroubles(first, seen({ outcome: { _tag: "Stopped" } })), [[id(10), "Lost"]])
      // When the one that queued it saw it end before this one last heard of it, it was queued again.
      const before = (ended: number) => tried(5, { outcome: { _tag: "Interrupted" }, promptId, ended })
      const finder = tried(10, { ...lost, promptId, found: true })
      assert.deepStrictEqual(allTroubles(before(6_100), finder), [])
      assert.deepStrictEqual(allTroubles(before(5_900), finder), [[id(10), "Lost"]])
      const later = tried(10, { ...lost, promptId, found: true, lastEvent: 1_200 })
      assert.deepStrictEqual(allTroubles(before(6_100), later), [[id(10), "Lost"]])
      // It doesn't say how the prompt ended that this one queued itself.
      assert.deepStrictEqual(allTroubles(before(6_100), first), [[id(10), "Lost"]])
      // Another prompt says nothing of this one.
      assert.deepStrictEqual(
        allTroubles(first, run(30, { seed: 3 }, { promptId: "0a0b0c0d-0000-4000-8000-000000000002" })),
        [[id(10), "Lost"]]
      )
    })
  )

  it.effect("goes together with others of which the same can be said", () =>
    Effect.sync(() => {
      const history = RunHistory.make([
        run(10, { seed: 2 }, lost),
        run(11, { seed: 3 }, lost),
        // Of these two nobody knows how the other try ended.
        turnedAway(20, 2),
        turnedAway(21, 3),
        turnedAway(22, 4),
        turnedAway(23, 5),
        // These may be there from before.
        { ...turnedAway(24, 6), promptId: "0a1b" },
        { ...turnedAway(25, 7), promptId: "0a1c" }
      ])
      assert.deepStrictEqual(
        Array.map(RunHistory.troubles(history), (same) => Array.map(same, (trouble) => trouble.run)),
        [
          [id(25), id(24)],
          [id(23), id(22)],
          [id(21), id(20)],
          [id(11), id(10)]
        ]
      )
    })
  )
})

/** With nodes that hold the steps and the seed. */
const held = (steps: number, seed: number): Workflow => ({
  ...workflow(),
  "20": node("PrimitiveInt", { value: steps }),
  "21": node("PrimitiveInt", { value: seed }),
  ...changed("3", { steps: ["20", 0], seed: ["21", 0] })
})

/** Large, unless it is a draft. */
const sized = (isDraft: boolean): Workflow => ({
  ...plainWith(),
  "20": node("PrimitiveBoolean", { value: isDraft }),
  "21": node("ComfyNotNode", { value: ["20", 0] }),
  "22": node("EmptyLatentImage", { width: 2304, height: 1536, batch_size: 1 }),
  "23": node("ComfySwitchNode", { switch: ["21", 0], on_false: ["5", 0], on_true: ["22", 0] }),
  ...changed("3", { latent_image: ["23", 0] })
})

/** With another decoder, under another id. */
const decoded = (classType: string, at = "20", inputs: Inputs = {}): Workflow => ({
  ...Record.filter(workflow(), (_, key) => key !== "8"),
  [at]: node(classType, { samples: ["3", 0], vae: ["4", 2], ...inputs }),
  "11": node("ImageUpscaleWithModel", { upscale_model: ["10", 0], image: [at, 0] })
})

const resampled = (cfg: number): Workflow => ({
  ...plainWith({}, { cfg }),
  "13": node("KSampler", { seed: 9, cfg, denoise: 0.4, latent_image: ["3", 0] }),
  ...changed("8", { samples: ["13", 0] })
})

layer(Layer.empty)("what differs between two runs", (it) => {
  it.effect("is one thing when a node was put in between", () =>
    Effect.sync(() => {
      const styled: Workflow = {
        ...plainWith(),
        "12": node("LoraLoader", { lora_name: "ink.safetensors", strength_model: 1, model: ["4", 0], clip: ["4", 1] }),
        ...changed("3", { model: ["12", 0] }),
        ...changed("6", { clip: ["12", 1] }),
        ...changed("7", { clip: ["12", 1] })
      }
      assert.deepStrictEqual(allTold(differences(styled, plainWith())), ["LoraLoader to nothing, read by 3+6+7"])
      assert.deepStrictEqual(differences(styled, plainWith()), [
        {
          _tag: "Nodes",
          own: [{ node: "12", classType: "LoraLoader", model: "ink.safetensors", helpers: [] }],
          other: [],
          readers: [
            { node: "3", classType: "KSampler", inputs: [{ input: "model", own: ["12", 0], other: ["4", 0] }] },
            { node: "6", classType: "CLIPTextEncode", inputs: [{ input: "clip", own: ["12", 1], other: ["4", 1] }] },
            { node: "7", classType: "CLIPTextEncode", inputs: [{ input: "clip", own: ["12", 1], other: ["4", 1] }] }
          ]
        }
      ])
    })
  )

  it.effect("is one thing when a node took the place of another", () =>
    Effect.sync(() => {
      const expected = ["VAEDecode to VAEDecodeTiled, read by 11"]
      assert.deepStrictEqual(allTold(differences({}, decoded("VAEDecodeTiled", "8"))), expected)
      assert.deepStrictEqual(allTold(differences({}, decoded("VAEDecodeTiled"))), expected)
    })
  )

  it.effect("is not that a node has another id", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(differences({}, decoded("VAEDecode")), [])
      assert.deepStrictEqual(allTold(differences({}, decoded("VAEDecode", "20", { overlap: 8 }))), [
        "8 overlap something else to 8"
      ])
      // With the ids of the run itself on both sides, a link to it is the same one.
      const again = plainWith({ "33": changed("3", {})["3"] ?? node("", {}), ...changed("8", { samples: ["33", 0] }) })
      const added = Record.filter(again, (_, key) => key !== "3")
      assert.deepStrictEqual(differences(plainWith(), added), [])
    })
  )

  it.effect("is one thing when several nodes were changed in the same way", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(allTold(differences(resampled(9), resampled(6))), ["3+13 cfg 9 to 6"])
    })
  )

  it.effect("is the value that a node was given, also when another node holds it", () =>
    Effect.sync(() => {
      // A seed is no setting, wherever it is written.
      assert.deepStrictEqual(allTold(differences(held(12, 5), held(30, 6))), ["3 steps 12 to 30"])
      assert.deepStrictEqual(differences(held(28, 5), workflow({ seed: 6 })), [])
      const [first] = troubleOf(run(20, held(12, 5), failed("9", "SaveImage")), [run(10, held(30, 6))]).fixes
      assert.deepStrictEqual(first?.patch, { "3": { inputs: { steps: 30 } } })
    })
  )

  it.effect("is what a node was given that turns it round, and not what another reads from it", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(20, sized(false), outOfMemory("3")), [run(10, sized(true))])
      assert.deepStrictEqual(trouble.why, {
        _tag: "Unclear",
        like: id(10),
        differences: [
          {
            _tag: "Inputs",
            nodes: [{ node: "21", classType: "ComfyNotNode" }],
            inputs: [{ input: "value", own: false, other: true }]
          }
        ]
      })
      assert.deepStrictEqual(
        Array.map(trouble.fixes, ({ patch }) => patch),
        [{ "21": { inputs: { value: true } } }]
      )
    })
  )
})

const unusual = (runs: ReadonlyArray<RunRecord.RunRecord>, second: number) =>
  Array.map(RunHistory.unusual(RunHistory.make(runs), id(second)), ({ among, count, difference }) => [
    told(difference),
    count,
    among
  ])

const twins = (runs: ReadonlyArray<RunRecord.RunRecord>, second: number) =>
  Array.map(RunHistory.twins(RunHistory.make(runs), id(second)), ({ difference, run: other }) => [
    other,
    told(difference)
  ])

/** It only watched the prompt of another. */
const watched = (second: number, { promptId }: RunRecord.RunRecord) =>
  run(second, {}, { promptId, workflow: undefined, queued: undefined, nodes: {}, cached: [] })

const advanced = (seed: number) =>
  plainWith({ "3": node("KSamplerAdvanced", { noise_seed: seed, steps: 28, cfg: 6, latent_image: ["5", 0] }) })

layer(Layer.empty)("what is particular about a run", (it) => {
  it.effect("is what more than half of the others did in one other way", () =>
    Effect.sync(() => {
      const runs = [
        run(10, {}),
        run(20, { cfg: 8 }),
        run(30, {}),
        run(40, { steps: 10, width: 1024, upscale: false }),
        run(50, { cfg: 8 }, failed("3"))
      ]
      assert.deepStrictEqual(unusual(runs, 40), [
        ["nothing to ImageUpscaleWithModel (UpscaleModelLoader), read by 9", 3, 3],
        ["3 steps 10 to 28", 3, 3],
        ["5 width 1024 to 1152, height 768 to 768", 3, 3]
      ])
      // Of the three others only one has another guidance.
      assert.deepStrictEqual(unusual(runs, 10), [])
      assert.deepStrictEqual(unusual(runs, 20), [["3 cfg 8 to 6", 3, 3]])
    })
  )

  it.effect("comes with the patch that would undo it, when there is one", () =>
    Effect.sync(() => {
      const history = RunHistory.make([
        ...Array.map([10, 11, 12], (second) => run(second, {})),
        run(20, { steps: 10, text: "~aaaaaaaaaaaa" })
      ])
      assert.deepStrictEqual(
        Array.map(RunHistory.unusual(history, id(20)), ({ patch }) => patch),
        [{ "3": { inputs: { steps: 28 } } }, undefined]
      )
    })
  )

  it.effect("needs three others", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(unusual([run(10, {}), run(20, {}), run(30, { steps: 10 })], 30), [])
    })
  )

  it.effect("goes by the runs with the same models, once there are three", () =>
    Effect.sync(() => {
      const quick = { model: "quick.safetensors", steps: 4 }
      const usual = Array.map([10, 11, 12, 13, 14], (second) => run(second, {}))
      const model = ["4 ckpt_name quick.safetensors to ink.safetensors", 5]
      const steps = ["3 steps 4 to 28", 5]
      assert.deepStrictEqual(unusual([...usual, run(20, quick)], 20), [
        [...model, 5],
        [...steps, 5]
      ])
      assert.deepStrictEqual(unusual([...usual, run(20, quick), run(30, quick), run(40, quick), run(50, quick)], 20), [
        [...model, 8]
      ])
    })
  )

  it.effect("shows best next to a run with the same seed and one other setting", () =>
    Effect.sync(() => {
      const runs = [
        run(10, { seed: 7 }),
        run(20, { seed: 7, cfg: 3 }),
        run(30, { seed: 7, cfg: 3, steps: 10 }),
        run(40, { seed: 8, cfg: 3 }),
        run(50, { seed: 7, model: "other.safetensors" }),
        run(51, { seed: 7, cfg: 9 }, { key: "77aa01b2" }),
        run(52, { seed: 7, cfg: 12 }, failed("3"))
      ]
      assert.deepStrictEqual(twins(runs, 10), [
        [id(50), "4 ckpt_name ink.safetensors to other.safetensors"],
        [id(20), "3 cfg 6 to 3"]
      ])
    })
  )

  it.effect("counts what several runs saw of one prompt once, and nothing of its own", () =>
    Effect.sync(() => {
      const own = run(40, { seed: 7, steps: 10 })
      const [first, second, third] = [run(10, { seed: 7 }), run(20, {}), run(30, {})]
      const steps = "3 steps 10 to 28"
      assert.deepStrictEqual(unusual([first, second, watched(21, second), own], 40), [])
      const runs = [first, second, third, watched(11, first), watched(41, own), own]
      assert.deepStrictEqual(unusual(runs, 40), [[steps, 3, 3]])
      assert.deepStrictEqual(twins(runs, 40), [[id(10), steps]])
      // The run that queued it lost contact, and the one that watched saw it end.
      const cutOff = run(10, { seed: 7 }, { outcome: { _tag: "Broken", error: "ComfyUnreachable" } })
      assert.deepStrictEqual(twins([cutOff, watched(11, cutOff), watched(12, cutOff), own], 40), [[id(11), steps]])
    })
  )

  it.effect("does not show next to a sampler that began with other noise", () =>
    Effect.sync(() => {
      const own = run(20, { seed: 5, upscale: false })
      assert.deepStrictEqual(twins([run(10, advanced(999)), own], 20), [])
      assert.deepStrictEqual(twins([run(10, advanced(5)), own], 20), [
        [id(10), "KSampler to KSamplerAdvanced, read by 8"]
      ])
    })
  )
})

const usually = Array.map([20, 21, 22], (second) => run(second, { seed: second }, took()))

const reasonTold = (reason: RunHistory.Reason): ReadonlyArray<unknown> =>
  RunHistory.Reason.match(reason, {
    Anew: ({ _tag, because, nodes }) => [_tag, idsOf(nodes), ...allTold(because)],
    Busy: ({ _tag, nodes }) => [_tag, idsOf(nodes)],
    Loading: ({ _tag, after, ms, usual }) => [_tag, ms, usual, after],
    Longer: ({ _tag, maybe, nodes }) => [_tag, idsOf(nodes), ...allTold(maybe)],
    More: ({ _tag, because, nodes }) => [_tag, idsOf(nodes), ...allTold(because)]
  })

/** Where the time of a slow run went. None when it was not slow. */
const slowness = (own: RunRecord.RunRecord, others: ReadonlyArray<RunRecord.RunRecord> = usually) =>
  Option.map(RunHistory.slow(RunHistory.make([...others, own]), own.id), ({ reasons }) =>
    Array.map(reasons, (each) => reasonTold(each))
  )

/** Runs without the upscaler, of which only the sampler and the decoder had to run. */
const sampling = (second: number, of: Settings | Workflow, sampler: RunRecord.NodeRun, more: More = {}) =>
  run(second, "4" in of ? of : { ...of, seed: second, upscale: false }, {
    ...timed({ "3": sampler, "8": 500 }),
    ...more
  })

/** Where the time went when each step took `stepMs` with one sampler, and `otherMs` with the one that the others used. */
const bySampler = (own: string, stepMs: number, other: string, otherMs: number) =>
  slowness(
    sampling(40, { sampler: own }, sampled(28, stepMs)),
    Array.map([20, 21, 22], (second) => sampling(second, { sampler: other }, sampled(28, otherMs)))
  )

const loading = took({ loading: 6000 })

/** ComfyUI finished as fast as always, and the sampler counts as busy until contact was back. */
const heardLate = (second: number) =>
  run(second, { seed: second }, { ...timed({ "3": sampled(10, 250, 20_000) }), cached: ["4", "5", "6", "7", "10"] })

/** An upscaler that does a step for each tile. */
const upscaling = (second: number, width: number, tiles: number) =>
  run(second, { seed: second, width, height: width }, timed({ "3": sampled(28, 100), "11": sampled(tiles, 1000) }))

/** A node that does its steps for each face that it finds. */
const withFaces = (second: number, width: number, faces: number) =>
  run(
    second,
    plainWith(
      {
        "80": node("FaceDetailer", { seed: second, steps: 20, image: ["8", 0], model: ["4", 0] }),
        ...changed("9", { images: ["80", 0] })
      },
      { seed: second, width, height: width }
    ),
    timed({ "3": sampled(8, 100), "80": sampled(20 * faces, 200) })
  )

/** Where the time went when a node took nine seconds with some inputs, and one with others. */
const byInputs = (classType: string, own: Inputs, other: Inputs) => {
  const made = (second: number, inputs: Inputs, ms: number) =>
    run(second, plainWith({ "60": node(classType, inputs) }, { seed: second }), timed({ "60": ms, "3": 1000 }))
  return slowness(
    made(40, own, 9000),
    Array.map([20, 21, 22], (second) => made(second, other, 1000))
  )
}

/** With an upscaler that only runs when a switch asks for it. */
const switched = (isLarge: boolean): Workflow =>
  plainWith({
    "11": node("ImageUpscaleWithModel", { image: ["8", 0] }),
    "20": node("ComfySwitchNode", { switch: isLarge, on_false: ["8", 0], on_true: ["11", 0] }),
    ...changed("9", { images: ["20", 0] })
  })

layer(Layer.empty)("why a run took long", (it) => {
  it.effect("is loading its model again, after a run that used another one", () =>
    Effect.sync(() => {
      const history = RunHistory.make([
        ...usually,
        run(40, { seed: 40, model: "oil.safetensors" }, loading),
        run(50, { seed: 50 }, loading)
      ])
      assert.deepStrictEqual(only(RunHistory.slow(history, id(50))), {
        run: id(50),
        like: id(21),
        ms: 15_400,
        usual: 9100,
        // The prompts were read again too, but that took less than a tenth of the extra time.
        reasons: [{ _tag: "Loading", ms: 6000, usual: 0, after: id(40) }]
      })
    })
  )

  it.effect("is not the run before when that one tells nothing of what was loaded", () =>
    Effect.sync(() => {
      const oil = { model: "oil.safetensors" }
      const picture: Workflow = { "4": node("LoadImage", { image: "~aaaaaaaaaaaa" }) }
      const others = [
        run(40, {}, { ...took(), workflow: undefined }),
        run(40, picture, took()),
        run(40, oil, { ...took(), outcome: { _tag: "Interrupted" } }),
        run(40, oil, { ...took(), server: { ...server, bootId: "boot-0" } }),
        run(40, oil, { ...took(), server: { ...server, url: "http://127.0.0.1:8189" } }),
        run(40, {}, took())
      ]
      assert.deepStrictEqual(
        Array.map(others, (other) => slowness(run(50, { seed: 50 }, loading), [...usually, other])),
        Array.replicate(Option.some([["Loading", 6000, 0, undefined]]), 6)
      )
    })
  )

  it.effect("is not that the run before used another model when it had most of what was loaded", () =>
    Effect.sync(() => {
      const ofGold = sampling(50, through({ "12": lora("gold") }), sampled(28, 250, 6000))
      const others = Array.map([20, 21, 22], (second) =>
        sampling(second, through({ "12": lora("oil") }), sampled(28, 250))
      )
      assert.deepStrictEqual(slowness(ofGold, others), Option.some([["Loading", 6000, 0, undefined]]))
      // The one before had no upscaler, which is small.
      const enlarging = timed({ "10": 700, "3": sampled(28, 250, 5000), "8": 500, "11": 1500, "9": 100 })
      const plain = sampling(40, {}, sampled(28, 250))
      assert.deepStrictEqual(
        slowness(run(50, { seed: 50 }, enlarging), [...usually, plain]),
        Option.some([["Loading", 5700, 0, undefined]])
      )
    })
  )

  it.effect("is loading for as long as ComfyUI's add-on noted it", () =>
    Effect.sync(() => {
      // The loader downloaded its file first, and the sampler compiled the model that it got.
      const inside = notes({
        ms: 15_400,
        nodes: {
          "4": { at: 0, ms: 3000, spent: { downloads: 2500, reads: 500 } },
          "3": { at: 3300, ms: 10_000, spent: { moves: 1000, compiles: 2000 } }
        }
      })
      assert.deepStrictEqual(
        slowness(run(10, { seed: 10 }, { ...loading, inside })),
        Option.some([
          ["Anew", "4"],
          ["Longer", "3"],
          ["Loading", 1500, 0, undefined]
        ])
      )
      // Of another library's loader the add-on can't tell what it does.
      const other = notes({ ms: 15_400, nodes: { "4": { at: 0, ms: 3000 }, "3": { at: 3300, ms: 10_000 } } })
      assert.deepStrictEqual(
        slowness(run(10, { seed: 10 }, { ...loading, inside: other })),
        Option.some([
          ["Loading", 3000, 0, undefined],
          ["Longer", "3"]
        ])
      )
      // A first step that took ten times as long is no sign of loading then.
      const quick = Array.map([20, 21, 22], (second) => sampling(second, { steps: 1 }, sampled(1, 400)))
      const inNode = notes({ ms: 15_400, nodes: { "3": { at: 0, ms: 4000, spent: { moves: 500 } } } })
      assert.deepStrictEqual(
        slowness(sampling(10, { steps: 1 }, sampled(1, 4000), { inside: inNode }), quick),
        Option.some([
          ["Longer", "3"],
          ["Loading", 500, 0, undefined]
        ])
      )
    })
  )

  it.effect("is loading its model for the first time, also one of a custom loader or for a single step", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(slowness(run(10, { seed: 10 }, loading)), Option.some([["Loading", 6000, 0, undefined]]))

      const captioned = plainWith({
        "30": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
        "40": node("DownloadAndLoadFlorence2Model", { model: "~cccccccccccc" }),
        "41": node("Florence2Run", { image: ["30", 0], florence2_model: ["40", 0] }),
        ...changed("6", { text: ["41", 2] })
      })
      const others = Array.map([20, 21, 22], (second) => sampling(second, captioned, sampled(20, 500)))
      const first = timed({ "40": 8000, "41": 1500, "6": 300, "3": sampled(20, 500), "8": 500 })
      assert.deepStrictEqual(
        slowness(run(10, captioned, first), others),
        Option.some([
          ["Loading", 8000, 0, undefined],
          ["Anew", "41"]
        ])
      )

      const quick = Array.map([20, 21, 22], (second) => sampling(second, { steps: 1 }, sampled(1, 400)))
      assert.deepStrictEqual(
        slowness(sampling(30, { steps: 1 }, sampled(1, 400, 8000)), quick),
        Option.some([["Loading", 8000, 0, undefined]])
      )
    })
  )

  it.effect("is what it had to do more than the others", () =>
    Effect.sync(() => {
      const more = { steps: 60, cfg: 9, text: "~aaaaaaaaaaaa" }
      const history = RunHistory.make([...usually, run(40, { seed: 40, ...more }, took({ steps: 60 }))])
      const { reasons } = only(RunHistory.slow(history, id(40)))
      assert.deepStrictEqual(reasons, [
        {
          _tag: "More",
          nodes: [{ node: "3", classType: "KSampler", ms: 15_000, usual: 7000 }],
          because: [
            {
              _tag: "Inputs",
              nodes: [{ node: "3", classType: "KSampler" }],
              inputs: [{ input: "steps", own: 60, other: 28 }]
            }
          ]
        }
      ])
      assert.deepStrictEqual(
        slowness(run(40, { width: 2048, height: 2048 }, took({ stepMs: 1200 }))),
        Option.some([["More", "3", "5 width 2048 to 1152, height 2048 to 768"]])
      )
    })
  )

  it.effect(
    "is a larger picture when a node does a step for each tile, but not for sure when it is one for each face",
    () =>
      Effect.sync(() => {
        const usual = Array.map([20, 21, 22], (second) => upscaling(second, 1024, 9))
        const size = "5 width 1536 to 1024, height 1536 to 1024"
        assert.deepStrictEqual(
          [
            slowness(upscaling(40, 1536, 16), usual),
            slowness(upscaling(40, 1024, 16), usual),
            slowness(
              withFaces(40, 1536, 3),
              Array.map([20, 21, 22], (second) => withFaces(second, 1024, 1))
            )
          ],
          [Option.some([["More", "11", size]]), Option.some([["Longer", "11"]]), Option.some([["Longer", "80", size]])]
        )
      })
  )

  it.effect("is an amount of pictures, and may be an amount of anything else", () =>
    Effect.sync(() => {
      const [four, one] = [{ amount: 4 }, { amount: 1 }]
      assert.deepStrictEqual(
        [byInputs("RepeatLatentBatch", four, one), byInputs("SomeEffect", four, one)],
        [Option.some([["More", "60", "60 amount 4 to 1"]]), Option.some([["Longer", "60", "60 amount 4 to 1"]])]
      )
    })
  )

  it.effect("may be a longer text, for what speaks it, but not for what only tells a model about it", () =>
    Effect.sync(() => {
      const [own, other] = [{ text: "~aaaaaaaaaaaa" }, { text: "~bbbbbbbbbbbb" }]
      assert.deepStrictEqual(
        [byInputs("SomeSpeaker", own, other), byInputs("CLIPTextEncode", own, other)],
        [Option.some([["Longer", "60", "60 text ~aaaaaaaaaaaa to ~bbbbbbbbbbbb"]]), Option.some([["Longer", "60"]])]
      )
    })
  )

  it.effect("is what a switch let it do, and the others not", () =>
    Effect.sync(() => {
      const cached = ["4", "5", "6", "7"]
      const usual = { "3": sampled(28, 250), "8": 500, "9": 100 }
      const own = run(40, switched(true), { ...timed({ ...usual, "11": 40_000, "20": 1 }), cached })
      const others = (isLarge: boolean, more: More) =>
        Array.map([20, 21, 22], (second) => run(second, switched(isLarge), more))
      assert.deepStrictEqual(
        [
          slowness(own, others(false, { ...timed({ ...usual, "20": 1 }), cached })),
          // They had what comes through the switch from an earlier run.
          slowness(own, others(true, { ...timed(usual), cached: ["20", ...cached] }))
        ],
        [Option.some([["More", "11", "20 switch true to false"]]), Option.some([["Anew", "11"]])]
      )
    })
  )

  it.effect("goes by the one in the middle when the others had different amounts to do", () =>
    Effect.sync(() => {
      const others = Array.map([10, 15, 20, 25, 30], (steps, index) =>
        sampling(20 + index, { steps }, sampled(steps, 400))
      )
      const own = sampling(40, { steps: 60 }, sampled(60, 400))
      assert.deepStrictEqual(slowness(own, others), Option.some([["More", "3", "3 steps 60 to 20"]]))
    })
  )

  it.effect("is what the others had from an earlier run", () =>
    Effect.sync(() => {
      const others = Array.map([20, 21, 22], (second) => sampling(second, {}, sampled(20, 400)))
      const words = { seed: 30, upscale: false, text: "~aaaaaaaaaaaa" }
      const own = run(30, words, timed({ "6": 9000, "3": sampled(20, 400), "8": 500 }))
      assert.deepStrictEqual(only(RunHistory.slow(RunHistory.make([...others, own]), own.id)).reasons, [
        {
          _tag: "Anew",
          nodes: [{ node: "6", classType: "CLIPTextEncode", ms: 9000, usual: 0 }],
          because: [
            {
              _tag: "Inputs",
              nodes: [{ node: "6", classType: "CLIPTextEncode" }],
              inputs: [{ input: "text", own: "~aaaaaaaaaaaa", other: "~3f2a9c01b2c3" }]
            }
          ]
        }
      ])
      // Nothing about it changed: ComfyUI had only dropped it.
      const dropped = run(30, { ...words, text: "~3f2a9c01b2c3" }, timed({ "6": 9000, "3": sampled(20, 400) }))
      assert.deepStrictEqual(slowness(dropped, others), Option.some([["Anew", "6"]]))
    })
  )

  it.effect("is a busy GPU when each step took far longer than its settings explain", () =>
    Effect.sync(() => {
      const usual = Array.map([20, 21, 22], (second) => sampling(second, {}, sampled(28, 400)))
      const busy = [
        slowness(sampling(40, { steps: 20 }, sampled(20, 1400)), usual),
        slowness(sampling(40, { width: 512, height: 512 }, sampled(28, 1400)), usual),
        // The strength of a LoRA takes no time.
        slowness(
          sampling(40, through({ "12": lora("ink", 0.8) }), sampled(28, 1400)),
          Array.map([20, 21, 22], (second) => sampling(second, through({ "12": lora("ink") }), sampled(28, 400)))
        )
      ]
      assert.deepStrictEqual(busy, Array.replicate(Option.some([["Busy", "3"]]), 3))
      const history = RunHistory.make([...usual, sampling(40, {}, sampled(28, 1400))])
      assert.deepStrictEqual(only(RunHistory.slow(history, id(40))).reasons, [
        { _tag: "Busy", nodes: [{ node: "3", classType: "KSampler", ms: 1400, usual: 400 }] }
      ])
    })
  )

  it.effect("is a busy GPU with another sampler, too, unless that asks the model more often", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          bySampler("dpmpp_2m", 1200, "euler", 400),
          bySampler("euler", 1200, "heun", 600),
          bySampler("heun", 800, "euler", 400),
          bySampler("res_5s", 2000, "euler", 400)
        ],
        [
          Option.some([["Busy", "3"]]),
          Option.some([["Busy", "3"]]),
          Option.some([["More", "3", "3 sampler_name heun to euler"]]),
          // Nobody here knows how often this one does.
          Option.some([["Longer", "3", "3 sampler_name res_5s to euler"]])
        ]
      )
    })
  )

  it.effect("is not a busy GPU when something was turned on, or when a node does another thing each time", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        slowness(
          sampling(40, posed(0.8), sampled(28, 800)),
          Array.map([20, 21, 22], (second) => sampling(second, posed(0), sampled(28, 400)))
        ),
        Option.some([["Longer", "3", "33 strength 0.8 to 0"]])
      )
      // It works on the faces that it finds.
      const detailed = plainWith({
        "80": node("FaceDetailer", { steps: 20, image: ["8", 0], model: ["4", 0] }),
        ...changed("9", { images: ["80", 0] })
      })
      const detailing = (second: number, stepMs: number) =>
        run(second, detailed, timed({ "3": sampled(8, 250), "80": sampled(20, stepMs) }))
      assert.deepStrictEqual(
        slowness(
          detailing(40, 300),
          Array.map([20, 21, 22], (second) => detailing(second, 90))
        ),
        Option.some([["Longer", "80"]])
      )
    })
  )

  it.effect("is not known when a node without steps took longer", () =>
    Effect.sync(() => {
      const { nodes = {} } = took()
      const own = run(40, { seed: 40 }, timed({ ...nodes, "11": 9000 }))
      assert.deepStrictEqual(slowness(own), Option.some([["Longer", "11"]]))
    })
  )

  it.effect("is not asked of a run that took a little longer, or failed, or was as slow as all the others", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(slowness(run(40, { seed: 40, steps: 40 }, took({ steps: 40 }))), Option.none())
      const enlarging = { ...took({ stepMs: 600 }), ...outOfMemory("11", "ImageUpscaleWithModel") }
      assert.deepStrictEqual(slowness(run(50, { seed: 50 }, enlarging)), Option.none())
      // On a small GPU the models take turns, and every run loads its own again.
      const [first, ...others] = Array.map([20, 21, 22, 23], (second) => sampling(second, {}, sampled(20, 700, 9000)))
      assert.deepStrictEqual(slowness(first ?? run(20, {}), others), Option.none())
    })
  )

  it.effect("is not asked of a run that lost contact and heard of its end late, and no other is held against it", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(slowness(heardLate(40)), Option.none())
      const long = run(50, { seed: 50 }, took({ stepMs: 600 }))
      const others = Array.map([20, 21, 22], (second) => heardLate(second))
      assert.deepStrictEqual(slowness(long, others), Option.none())
      assert.deepStrictEqual(slowness(long, [heardLate(40), ...usually]), Option.some([["Busy", "3"]]))
    })
  )

  it.effect("needs three others that did the largest part of it too, with the same models on the same GPU", () =>
    Effect.sync(() => {
      const long = run(50, { seed: 50 }, took({ stepMs: 600 }))
      // The sampler's result was there from an earlier run: only the picture was enlarged anew.
      const enlarged = timed({ "11": 1500, "9": 100 })
      const elsewhere = { ...took(), server: { ...server, devices: [{ name: "cuda:0 faster", vramTotal: 1 }] } }
      const thirds = [
        run(40, { seed: 1 }, enlarged),
        run(40, { seed: 1 }, elsewhere),
        run(40, { seed: 1, model: "oil.safetensors" }, took()),
        // It broke off at the last node.
        run(40, { seed: 1 }, { ...took(), ...failed("9", "SaveImage") }),
        // It only watched the prompt of the first, and may have come late.
        run(40, {}, { ...took(), promptId: usually[0]?.promptId, workflow: undefined })
      ]
      assert.deepStrictEqual(
        Array.map(thirds, (third) => slowness(long, [...Array.take(usually, 2), third])),
        Array.map(thirds, () => Option.none())
      )
      assert.deepStrictEqual(slowness(long), Option.some([["Busy", "3"]]))
    })
  )

  it.effect("puts the runs together that took long for the same reason, the newest first", () =>
    Effect.sync(() => {
      const switching = Array.map([40, 41, 42, 43], (second) =>
        run(
          second,
          { seed: second, model: second % 2 === 0 ? "oil.safetensors" : "ink.safetensors" },
          took({ loading: second * 150 })
        )
      )
      const oil = Array.map([44, 45, 46], (second) => run(second, { seed: second, model: "oil.safetensors" }, took()))
      const history = RunHistory.make([
        run(10, { seed: 10 }, loading),
        ...usually,
        ...switching,
        ...oil,
        run(50, { seed: 50, steps: 60 }, took({ steps: 60 }))
      ])
      assert.deepStrictEqual(
        Array.map(RunHistory.slowRuns(history), (same) => Array.map(same, (each) => each.run)),
        [[id(50)], [id(43), id(42), id(41), id(40)], [id(10)]]
      )
    })
  )
})
