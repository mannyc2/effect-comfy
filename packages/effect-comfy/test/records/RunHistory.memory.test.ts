/** What `RunHistory` takes for the reason that a run was out of memory. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer } from "effect"
import type { RunRecord } from "../../src/records/index.ts"
import {
  changed,
  editing,
  type Inputs,
  lora,
  node,
  outOfMemory,
  plainWith,
  posed,
  run,
  through,
  type Workflow
} from "./pictures.ts"
import { fixesOf, fixTold, troubleOf, whyOf, whyTold } from "./telling.ts"

const large = { width: 1536, height: 1024 }
const toUsualSize = "5 width 1536 to 1152, height 1024 to 768"

/** Why a workflow was out of memory in this node, when another had worked. */
const memory = (own: Workflow, other: Workflow, at = "3") =>
  whyOf(run(20, own, outOfMemory(at, own[at]?.class_type)), run(10, other))

/** With a second sampler that works on what the first made, enlarged by this node. */
const twice = (enlarge: RunRecord.RecordedNode): Workflow =>
  plainWith({
    "20": enlarge,
    "21": node("KSampler", { seed: 1, steps: 20, cfg: 6, denoise: 0.5, model: ["4", 0], latent_image: ["20", 0] }),
    "8": node("VAEDecode", { samples: ["21", 0], vae: ["4", 2] })
  })
const twiceBy = (scale: number) => twice(node("LatentUpscaleBy", { samples: ["3", 0], scale_by: scale }))

const empty = (inputs: Inputs, classType = "EmptyLatentImage") => plainWith({ "5": node(classType, inputs) })

// Workflows in which one thing varies.
const wide = (width: number, height = 0) => twice(node("LatentUpscale", { samples: ["3", 0], width, height }))
const audio = (seconds: number) => empty({ seconds, batch_size: 1 }, "EmptyLatentAudio")
const video = (width: number, height: number, length: number) =>
  empty({ width, height, length }, "EmptyHunyuanLatentVideo")
const batch = (edge: number, size: number) => empty({ width: edge, height: edge, batch_size: size })
const tiled = (tile: number) =>
  plainWith({ "8": node("VAEDecodeTiled", { samples: ["3", 0], vae: ["4", 2], tile_size: tile }) })
const until = (step: number) => plainWith(changed("3", { start_at_step: 0, end_at_step: step }))
const picked = (size: string) =>
  plainWith({
    "30": node("SDXL Resolutions", { size }),
    ...changed("5", { width: ["30", 0], height: ["30", 1] })
  })
const quantized = (how: string) =>
  plainWith({ "4": node("WanVideoModelLoader", { model: "wan.safetensors", quantization: how }) })
const written = (prompt: string) =>
  plainWith({ "40": node("OllamaGenerate", { prompt }), ...changed("6", { text: ["40", 0] }) })
const encoded = (text: string) => plainWith(changed("6", { text }))
const shifted = (most: number) => through({ "14": node("ModelSamplingFlux", { max_shift: most, width: 1024 }) })
const perturbed = (scale: number) => through({ "14": node("PerturbedAttentionGuidance", { scale }) })
// One node that loads the model, and samples and decodes with it.
const allInOne = (inputs: Inputs): Workflow => ({
  "3": node("LoadAndSample", inputs),
  "9": node("SaveImage", { images: ["3", 0], filename_prefix: "all" })
})
const fixesInOne = (own: Inputs, other: Inputs) =>
  fixesOf(run(20, allInOne(own), outOfMemory("3")), run(10, allInOne(other)))
const styledAt = (file: string, size: Inputs) => ({ ...through({ "12": lora(file) }), ...changed("5", size) })

layer(Layer.empty)("what a run can have been out of memory for", (it) => {
  it.effect("is more than another run asked for", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(memory(empty({ width: 2048, height: 2048 }), empty({ width: 1152, height: 768 })), [
        "Setting",
        "5 width 2048 to 1152, height 2048 to 768"
      ])
      assert.deepStrictEqual(memory(twiceBy(2), twiceBy(1.5), "21"), ["Setting", "20 scale_by 2 to 1.5"])
      // ComfyUI works out the one that is 0 from the picture.
      assert.deepStrictEqual(memory(wide(4096), wide(1536), "21"), ["Setting", "20 width 4096 to 1536, height 0 to 0"])
    })
  )

  it.effect("is no size when one as large worked, nor what asked for less", () =>
    Effect.sync(() => {
      const others = [
        run(10, {}),
        run(20, { ...large, seed: 2, steps: 40, sampler: "dpmpp_2m", text: "~aaaaaaaaaaaa", cfg: 1 })
      ]
      const own = run(30, large, outOfMemory("3"))
      assert.strictEqual(whyOf(own, ...others)[0], "NotSettings")
      assert.deepStrictEqual(fixesOf(own, ...others), ["again"])

      assert.deepStrictEqual(
        [
          memory(twiceBy(1.5), twiceBy(2), "21"),
          memory(audio(120), audio(240)),
          memory(tiled(512), tiled(1024), "8"),
          memory(video(832, 480, 121), video(1280, 720, 81)),
          memory(batch(512, 3), batch(1024, 1))
        ],
        [
          ["NotSettings", "20 scale_by 1.5 to 2"],
          ["NotSettings", "5 seconds 120 to 240"],
          ["NotSettings", "8 tile_size 512 to 1024"],
          ["NotSettings", "5 width 832 to 1280, height 480 to 720", "5 length 121 to 81"],
          ["NotSettings", "5 width 512 to 1024, height 512 to 1024", "5 batch_size 3 to 1"]
        ]
      )
    })
  )

  it.effect("depends on both when more of one thing and less of another was asked for", () =>
    Effect.sync(() => {
      const other = empty({ width: 1152, height: 768, batch_size: 2 })
      assert.deepStrictEqual(memory(empty({ width: 2048, height: 2048, batch_size: 1 }), other), [
        "Unclear",
        "5 width 2048 to 1152, height 2048 to 768",
        "5 batch_size 1 to 2"
      ])
    })
  )

  it.effect("is nothing that takes no memory", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          memory(through({ "12": lora("ink", 0.8) }), through({ "12": lora("ink", 0.7) })),
          memory(shifted(1.15), shifted(1)),
          memory(until(24), until(20)),
          // It worked with one more LoRA.
          memory(plainWith(), through({ "12": lora("ink") }))
        ],
        [
          ["NotSettings", "12 strength_model 0.8 to 0.7"],
          ["NotSettings", "14 max_shift 1.15 to 1"],
          ["NotSettings", "3 end_at_step 24 to 20"],
          ["NotSettings", "nothing to LoraLoaderModelOnly, read by 3"]
        ]
      )
    })
  )

  it.effect("may be anything that is not known, such as how large another picture is", () =>
    Effect.sync(() => {
      const [one, two] = ["~aaaaaaaaaaaa", "~bbbbbbbbbbbb"]
      const readings = [
        memory(editing(one), editing(two)),
        memory(picked(one), picked(two)),
        memory(quantized(one), quantized(two)),
        // How wide the picture gets then goes by the one before.
        memory(wide(0, 1536), wide(1536, 1536), "21")
      ]
      assert.deepStrictEqual(readings, [
        ["Unclear", `12 image ${one} to ${two}`],
        ["Unclear", `30 size ${one} to ${two}`],
        ["Unclear", `4 quantization ${one} to ${two}`],
        ["Unclear", "20 width 0 to 1536, height 1536 to 1536"]
      ])
    })
  )

  it.effect("may be what the one that worked had turned off", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [memory(posed(0.8), posed(0)), memory(posed(0.8), posed(0.7)), memory(perturbed(3), perturbed(0))],
        [
          ["Unclear", "33 strength 0.8 to 0"],
          ["NotSettings", "33 strength 0.8 to 0.7"],
          ["Unclear", "14 scale 3 to 0"]
        ]
      )
    })
  )

  it.effect("is not for sure a size when it is hardly larger, or when it is of fewer pictures", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          memory(empty({ width: 1024, height: 1024 }), empty({ width: 1152, height: 896 })),
          // The decoder takes what a single picture needs.
          memory(batch(1536, 1), batch(768, 4), "8"),
          // It works on what the size was given to, not on the picture that the ControlNet reads.
          memory(batch(768, 4), batch(1536, 1), "8")
        ],
        [
          ["Unclear", "5 width 1024 to 1152, height 1024 to 896"],
          ["Unclear", "5 width 1536 to 768, height 1536 to 768", "5 batch_size 1 to 4"],
          ["NotSettings", "5 width 768 to 1536, height 768 to 1536", "5 batch_size 4 to 1"]
        ]
      )
    })
  )

  it.effect("is a size that changed together with the node that has it, and not that node", () =>
    Effect.sync(() => {
      const usual = empty({ width: 1024, height: 1024 })
      const swapped = "EmptySD3LatentImage to EmptyLatentImage, read by 3"
      assert.deepStrictEqual(
        Array.map([2048, 1024, 512], (edge) =>
          memory(empty({ width: edge, height: edge }, "EmptySD3LatentImage"), usual)
        ),
        [
          ["Setting", "5 width 2048 to 1024, height 2048 to 1024"],
          ["NotSettings", swapped],
          ["NotSettings", "5 width 512 to 1024, height 512 to 1024", swapped]
        ]
      )
    })
  )

  it.effect("may be a node that makes a picture in the place of another, unless both say how large", () =>
    Effect.sync(() => {
      const square = { width: 1024, height: 1024 }
      // Both runs have the picture, and one of them goes by its size.
      const beside = (inputs: Inputs, classType?: string): Workflow => ({
        ...empty(inputs, classType),
        "40": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
        "41": node("GetImageSize", { image: ["40", 0] })
      })
      const measured: Inputs = { width: ["41", 0], height: ["41", 1] }
      const preset = (size: string, classType: string) => empty({ preset: size }, classType)
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [beside(measured, "EmptySD3LatentImage"), beside(square)],
        [beside(square, "EmptySD3LatentImage"), beside(measured)],
        [empty({ ...square, layers: 7 }, "EmptyQwenImageLayeredLatentImage"), empty(square)],
        [preset("1536 x 640", "EmptyLatentFromPresets"), preset("512 x 512", "EmptyLatentFromPresetsSD15")]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 4)
      )
    })
  )

  it.effect("may be the text that a language model ran out of memory with", () =>
    Effect.sync(() => {
      const [one, two] = ["~aaaaaaaaaaaa", "~bbbbbbbbbbbb"]
      assert.deepStrictEqual(
        [memory(written(one), written(two), "40"), memory(encoded(one), encoded(two), "6")],
        [
          ["Unclear", `40 prompt ${one} to ${two}`],
          ["NotSettings", `6 text ${one} to ${two}`]
        ]
      )
    })
  )

  it.effect("is nothing that had worked with something else", () =>
    Effect.sync(() => {
      const trouble = troubleOf(run(20, styledAt("x", large), outOfMemory("3")), [
        run(10, styledAt("y", large)),
        run(11, styledAt("x", {}))
      ])
      assert.deepStrictEqual(whyTold(trouble.why), ["Unclear", toUsualSize])
      assert.deepStrictEqual(
        Array.map(trouble.fixes, (each) => fixTold(each)),
        [toUsualSize, "12 lora_name x.safetensors to y.safetensors"]
      )
    })
  )
})

const given = "~aaaaaaaaaaaa"

/** With a node that the picture to begin with goes through on its way to the sampler. */
const prepared = (classType: string, inputs: Inputs = {}): Workflow => ({
  ...editing(given),
  "13": node(classType, { ...inputs, image: ["12", 0] }),
  "5": node("VAEEncode", { pixels: ["13", 0], vae: ["4", 2] })
})

/** With a pose for the picture, and the ControlNet that reads it. */
const controlled: Workflow = {
  ...posed(1),
  "35": node("ControlNetLoader", { control_net_name: "pose.safetensors" }),
  "33": node("ControlNetApply", { strength: 1, conditioning: ["6", 0], control_net: ["35", 0], image: ["34", 0] })
}

/** With the picture to begin with enlarged by a model of its own, and then made smaller. */
const reworked: Workflow = {
  ...prepared("ImageUpscaleWithModel", { upscale_model: ["16", 0] }),
  "14": node("ImageScaleBy", { image: ["13", 0], scale_by: 0.5 }),
  "16": node("UpscaleModelLoader", { model_name: "4x.pth" }),
  "5": node("VAEEncode", { pixels: ["14", 0], vae: ["4", 2] })
}

/** Where a picture is shown, and where another one is enlarged. */
const seen = (shown: string, enlarged: string): Workflow => ({
  "15": node("PreviewImage", { images: [shown, 0] }),
  "11": node("ImageUpscaleWithModel", { image: [enlarged, 0] }),
  ...changed("9", { images: ["11", 0] })
})

/** What is said of each workflow when it was out of memory, and the other had enough without these nodes. */
const added = (others: Workflow, owns: ReadonlyArray<Workflow>, at?: string) =>
  Array.map(owns, (own) => memory(own, others, at)[0])

layer(Layer.empty)("a node that only the run that was out of memory has", (it) => {
  it.effect("is not the reason when the picture gets no larger by it", () =>
    Effect.sync(() => {
      const owns = [
        prepared("ImageScaleBy", { scale_by: 0.5 }),
        prepared("ImageScaleBy", { scale_by: 1 }),
        prepared("ImageCrop", { width: 512, height: 512 }),
        prepared("ImageSharpen")
      ]
      assert.deepStrictEqual(added(editing(given), owns), Array.replicate("NotSettings", 4))
      assert.deepStrictEqual(added(plainWith(), [twiceBy(0.5)], "8"), ["NotSettings"])
    })
  )

  it.effect("is the reason when it enlarges the picture, ran out itself or brings a model that is used there", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(added(editing(given), [prepared("ImageScaleBy", { scale_by: 2 })]), ["Setting"])
      assert.deepStrictEqual(added(editing(given), [prepared("ImageSharpen")], "13"), ["Setting"])
      assert.deepStrictEqual(added(plainWith(), [controlled]), ["Setting"])
    })
  )

  it.effect("may be the reason when it brings a picture of its own, however small", () =>
    Effect.sync(() => {
      const second = plainWith({
        "12": node("LoadImage", { image: given }),
        "13": node("ImageScaleBy", { image: ["12", 0], scale_by: 0.5 }),
        ...changed("3", { image2: ["13", 0] })
      })
      assert.deepStrictEqual(added(plainWith(), [second]), ["Unclear"])
      const smaller = node("ImageScaleBy", { image: ["12", 0], scale_by: 0.5 })
      const both: Workflow = { ...editing(given), "13": smaller, ...changed("3", { image2: ["13", 0] }) }
      assert.deepStrictEqual(added(editing(given), [both]), ["Unclear"])
    })
  )

  it.effect("may be the reason when more than one picture goes through it, in or out", () =>
    Effect.sync(() => {
      // Blended with an enlarged copy of itself, a picture stays as large as it was.
      const blended: Workflow = {
        ...prepared("ImageScaleBy", { scale_by: 2 }),
        "14": node("ImageBlend", { image1: ["12", 0], image2: ["13", 0] }),
        "5": node("VAEEncode", { pixels: ["14", 0], vae: ["4", 2] })
      }
      assert.deepStrictEqual(added(editing(given), [blended]), ["Unclear"])

      // The sampler gets it as large as before, and the upscaler twice as large.
      const usual = { ...editing(given), ...seen("12", "12") }
      const enlarged = (classType: string, from: number): Workflow => ({
        ...prepared(classType, { scale_by: 2 }),
        "14": node("ImageScaleBy", { image: ["13", from], scale_by: 0.5 }),
        "5": node("VAEEncode", { pixels: ["14", 0], vae: ["4", 2] }),
        ...seen("13", "13")
      })
      assert.deepStrictEqual(memory(enlarged("ImageScaleBy", 0), usual, "11"), [
        "Setting",
        "ImageScaleBy to nothing, read by 11+14+15"
      ])
      // It gives two pictures, so what the one that is made smaller would be without it is not known.
      assert.deepStrictEqual(memory(enlarged("SomeScale", 1), usual, "11"), [
        "Unclear",
        "SomeScale+ImageScaleBy to nothing, read by 5+11+15"
      ])
    })
  )

  it.effect("may be the reason when nobody knows what it does", () =>
    Effect.sync(() => {
      const resized = [
        prepared("ImageScaleToTotalPixels", { megapixels: 0.25 }),
        prepared("ImageUpscaleWithModel"),
        prepared("SomeNode"),
        // Which of its two pictures it makes smaller is not known.
        prepared("SomeBlend", { image2: ["12", 0], scale_by: 0.5 })
      ]
      assert.deepStrictEqual(added(editing(given), resized), Array.replicate("Unclear", 4))
      const models = [
        through({ "14": node("FreeU_V2", { b1: 1.3 }) }),
        through({ "14": node("EasyCache", {}) }),
        // It makes a picture smaller, but that is not what the sampler gets from it.
        {
          ...through({ "14": node("SomePatch", { image: ["12", 0], scale_by: 0.5 }) }),
          "12": node("LoadImage", { image: given })
        }
      ]
      assert.deepStrictEqual(added(plainWith(), models), Array.replicate("Unclear", 3))
    })
  )

  it.effect("is not the reason when it only tells the sampler something", () =>
    Effect.sync(() => {
      const told = [through({ "14": node("ModelSamplingFlux", { max_shift: 1.15 }) })]
      assert.deepStrictEqual(added(plainWith(), told), ["NotSettings"])
    })
  )
})

layer(Layer.empty)("a node that a run which was out of memory did without", (it) => {
  it.effect("is not the reason when it only takes more", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(memory(plainWith(), controlled)[0], "NotSettings")
      assert.deepStrictEqual(memory(editing(given), prepared("ImageScaleBy", { scale_by: 2 }))[0], "NotSettings")
      assert.deepStrictEqual(memory(editing(given), prepared("ImageScaleBy", { scale_by: 0.5 }))[0], "Unclear")
      // It brings a model, but the picture can end up smaller.
      assert.deepStrictEqual(memory(editing(given), reworked)[0], "Unclear")
      const shift = through({ "14": node("ModelSamplingFlux", { max_shift: 1.15 }) })
      assert.deepStrictEqual(memory(plainWith(), shift)[0], "NotSettings")
    })
  )

  it.effect("may be the reason when it made the picture from another one", () =>
    Effect.sync(() => {
      // Both show the empty picture that only this one begins with.
      const shown: Workflow = { "14": node("PreviewLatent", { samples: ["5", 0] }) }
      const other = plainWith({
        ...shown,
        "12": node("LoadImage", { image: given }),
        "13": node("VAEEncode", { pixels: ["12", 0], vae: ["4", 2] }),
        ...changed("3", { latent_image: ["13", 0] })
      })
      assert.deepStrictEqual(memory(plainWith(shown), other)[0], "Unclear")
    })
  )

  it.effect("is one that works in tiles, and not the other way round", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(memory(plainWith(), tiled(512), "8"), [
        "Setting",
        "VAEDecode to VAEDecodeTiled, read by 9"
      ])
      assert.deepStrictEqual(memory(tiled(512), plainWith(), "8"), [
        "NotSettings",
        "VAEDecodeTiled to VAEDecode, read by 9"
      ])
    })
  )

  it.effect("may be one in the place of another that says more, or that does not say how large its picture is", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(memory(video(1152, 768, 121), plainWith()), [
        "Unclear",
        "EmptyHunyuanLatentVideo to EmptyLatentImage, read by 3"
      ])
      const drawn: Workflow = { ...editing(given), "12": node("EmptyImage", { width: 1152, height: 768 }) }
      assert.deepStrictEqual(memory(editing(given), drawn), ["Unclear", "LoadImage to EmptyImage, read by 5"])
    })
  )

  it.effect("may be one that works at once, or in tiles, when more than that differs", () =>
    Effect.sync(() => {
      const second: Workflow = {
        ...twiceBy(2),
        "8": node("VAEDecodeTiled", { samples: ["21", 0], vae: ["4", 2], tile_size: 512 })
      }
      const swapped = "LatentUpscaleBy+KSampler+VAEDecodeTiled to VAEDecode, read by 9"
      assert.deepStrictEqual(memory(second, plainWith(), "21"), ["Unclear", swapped])
      assert.deepStrictEqual(memory(second, plainWith(), "8"), ["Unclear", swapped])
      assert.deepStrictEqual(memory(twiceBy(2), tiled(512), "8")[0], "Setting")
      assert.deepStrictEqual(memory(twiceBy(2), tiled(512), "21")[0], "Unclear")
      const smaller = plainWith({
        "20": node("LatentUpscaleBy", { samples: ["3", 0], scale_by: 0.5 }),
        ...changed("8", { samples: ["20", 0] })
      })
      assert.deepStrictEqual(memory(tiled(512), smaller, "8"), [
        "Unclear",
        "VAEDecodeTiled to LatentUpscaleBy+VAEDecode, read by 9"
      ])
    })
  )
})

/** With the model from a loader of its own. */
const loading = (classType: string, inputs: Inputs): Workflow =>
  plainWith({ "30": node(classType, inputs), ...changed("3", { model: ["30", 0] }) })
const flux = (file: string, how = "default") => loading("UNETLoader", { unet_name: file, weight_dtype: how })
const gguf = (file: string) => loading("UnetLoaderGGUF", { unet_name: file })

/** With a model for each half of the steps, both loaded with the same option. The second sampler is 32. */
const halves = (how: string, [high, low]: readonly [high: string, low: string]): Workflow =>
  plainWith({
    "30": node("UNETLoader", { unet_name: high, weight_dtype: how }),
    "31": node("UNETLoader", { unet_name: low, weight_dtype: how }),
    ...changed("3", { model: ["30", 0] }),
    "32": node("KSampler", { seed: 1, steps: 20, cfg: 6, denoise: 0.5, model: ["31", 0], latent_image: ["3", 0] }),
    ...changed("8", { samples: ["32", 0] })
  })

/** With this model merged into the one of the checkpoint. */
const merged = (file: string): Workflow =>
  plainWith({
    "30": node("UNETLoader", { unet_name: file }),
    "31": node("ModelMergeSimple", { model1: ["4", 0], model2: ["30", 0], ratio: 0.5 }),
    ...changed("3", { model: ["31", 0] })
  })

/** With one more node that this model goes through. */
const patched = (of: Workflow, { class_type, inputs }: RunRecord.RecordedNode): Workflow => ({
  ...of,
  "31": node(class_type, { ...inputs, model: ["30", 0] }),
  ...changed("3", { model: ["31", 0] })
})

/** With a loader that says in two ways how much of the model it keeps. */
const kept = (base: string): Workflow =>
  plainWith({
    "4": node("WanVideoModelLoader", { model: "wan.safetensors", base_precision: base, quantization: "fp8_e4m3fn" })
  })

/** With a loader that has an option for something else, with bits in its name. */
const attending = (file: string): Workflow =>
  plainWith({
    "4": node("WanVideoModelLoader", {
      model: file,
      base_precision: "default",
      attention_mode: "sageattn_qk_int8_pv_fp8_cuda"
    })
  })

/** With a file that is loaded as it is, whatever the option for others says. */
const packed = (file: string): Workflow =>
  plainWith({ "4": node("WanVideoModelLoader", { model: file, base_precision: "fp16" }) })

/** With a pose that this model reads from a picture. */
const read = (file: string): Workflow => ({
  ...controlled,
  "34": node("DepthAnythingV2Preprocessor", { image: ["36", 0], ckpt_name: file }),
  "36": node("LoadImage", { image: given })
})

/** With the words read by a model of their own. */
const wordedBy = (classType: string, inputs: Inputs): Workflow =>
  plainWith({
    "31": node(classType, inputs),
    ...changed("6", { clip: ["31", 0] }),
    ...changed("7", { clip: ["31", 0] })
  })
const worded = (file: string, how = "default") => wordedBy("CLIPLoader", { clip_name: file, weight_dtype: how })

/** With a LoRA for this model, and for the text encoder of the checkpoint. */
const styled = (of: Workflow): Workflow => ({
  ...of,
  "31": node("LoraLoader", { lora_name: "gold.safetensors", model: ["30", 0], clip: ["4", 1] }),
  ...changed("3", { model: ["31", 0] }),
  ...changed("6", { clip: ["31", 1] }),
  ...changed("7", { clip: ["31", 1] })
})

layer(Layer.empty)("a model that a run was out of memory with", (it) => {
  const [full, small] = ["flux.safetensors", "flux-fp8.safetensors"]

  it.effect("is the reason when more of it was kept, or it is known to be larger", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [flux("wan-14B.safetensors"), flux("wan-5B.safetensors")],
        [flux(full), flux(small)],
        [flux(full), flux(full, "fp8_e4m3fn")],
        [flux(full), gguf("flux-Q4_K_S.gguf")],
        [quantized("disabled"), quantized("fp8_e4m3fn")],
        [attending("wan.safetensors"), attending("wan-fp8.safetensors")],
        [packed("wan-Q8_0.gguf"), packed("wan-Q4_K_S.gguf")],
        // It comes on top of the one that both have, though it is smaller.
        [merged("ink-fp8.safetensors"), plainWith()]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Setting", 8)
      )
    })
  )

  it.effect("may be the reason when it is another one, since no record tells which is the larger", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [flux("krea.safetensors"), flux(full)],
        [flux("krea.safetensors"), flux(small)],
        [flux("krea/model.safetensors"), flux("flux/model.safetensors")],
        // The other one is in the checkpoint that both have.
        [flux(full), plainWith()]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 4)
      )
    })
  )

  it.effect("is not the reason when as much of it had worked", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [flux(small), flux(full)],
        [flux(full, "fp8_e4m3fn"), flux(full)],
        [gguf("flux-Q4_K_S.gguf"), flux(full)],
        // The file has more, but no more of it is kept.
        [flux(full, "fp8_e4m3fn"), flux(small)],
        [flux(small), flux(full, "fp8_e4m3fn")],
        [flux(`old/${full}`), flux(full)],
        [gguf("flux-Q4_K_S.gguf"), gguf("flux-Q4_K_M.gguf")]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("NotSettings", 7)
      )
    })
  )

  it.effect("is replaced by another one with no more of it kept than there", () =>
    Effect.sync(() => {
      const other = run(10, flux("krea.safetensors", "fp8_e4m3fn"))
      assert.deepStrictEqual(fixesOf(run(20, flux(small), outOfMemory("3")), other), [
        "30 unet_name flux-fp8.safetensors to krea.safetensors and 30 weight_dtype default to fp8_e4m3fn"
      ])
      // As little of that one is kept by the option that the run has.
      const scaled = run(10, flux("krea-fp8_scaled.safetensors"))
      assert.deepStrictEqual(fixesOf(run(20, flux(full, "fp8_e4m3fn"), outOfMemory("3")), scaled), [
        "30 unet_name flux.safetensors to krea-fp8_scaled.safetensors"
      ])
      // The text encoder is another node's, and no more of it is kept than there. So it stays as it is.
      const beside = (file: string, encoder: string, how: string): Workflow => ({
        ...flux(file),
        "31": node("CLIPLoader", { clip_name: encoder, weight_dtype: how }),
        ...changed("6", { clip: ["31", 0] }),
        ...changed("7", { clip: ["31", 0] })
      })
      const own = run(20, beside("krea.safetensors", "t5-fp8.safetensors", "default"), outOfMemory("3"))
      assert.deepStrictEqual(fixesOf(own, run(10, beside(small, "t5.safetensors", "fp8_e4m3fn"))), [
        "30 unet_name krea.safetensors to flux-fp8.safetensors"
      ])
    })
  )

  it.effect("is looked at in each loader that has the same option", () =>
    Effect.sync(() => {
      const [all, eight] = ["default", "fp8_e4m3fn"]
      const option = `weight_dtype ${all} to ${eight}`
      // The option keeps less of only one of them, or of both. The second sampler needs the second.
      const [first, second, both] = [
        ["high.safetensors", "low-fp8.safetensors"],
        ["high-fp8.safetensors", "low.safetensors"],
        ["high.safetensors", "low.safetensors"]
      ] as const
      assert.deepStrictEqual(
        [
          memory(halves(all, first), halves(eight, first), "3"),
          memory(halves(all, first), halves(eight, first), "32"),
          memory(halves(all, second), halves(eight, second), "3"),
          memory(halves(all, second), halves(eight, second), "32"),
          memory(halves(all, both), halves(eight, both), "32"),
          memory(halves(eight, second), halves(all, second), "32")
        ],
        [
          ["Setting", `30 ${option}`],
          ["Unclear", `30+31 ${option}`],
          ["NotSettings", `30 ${option}`],
          ["Setting", `30+31 ${option}`],
          ["Setting", `30+31 ${option}`],
          ["NotSettings", `30+31 weight_dtype ${eight} to ${all}`]
        ]
      )
      // Others in their place come with the option when it keeps less of either.
      const own = run(20, halves(all, ["high-fp8.safetensors", "low-fp8.safetensors"]), outOfMemory("32"))
      const pairs = [
        ["krea-fp8.safetensors", "wan.safetensors", ` and 30+31 ${option}`],
        ["krea.safetensors", "wan-fp8.safetensors", ` and 30+31 ${option}`],
        ["krea-fp8.safetensors", "wan-fp8.safetensors", ""]
      ] as const
      assert.deepStrictEqual(
        Array.map(pairs, ([high, low]) => fixesOf(own, run(10, halves(eight, [high, low])))),
        Array.map(pairs, ([high, low, more]) => [
          `30 unet_name high-fp8.safetensors to ${high}${more} and 31 unet_name low-fp8.safetensors to ${low}`
        ])
      )
    })
  )

  it.effect("is replaced with nothing else that its node was asked for", () =>
    Effect.sync(() => {
      const loaded = { model: small, weight_dtype: "default" }
      assert.deepStrictEqual(
        [
          fixesInOne({ ...loaded, steps: 30 }, { model: "krea.safetensors", weight_dtype: "fp8_e4m3fn", steps: 20 }),
          // It is the size here, so the model stays, and what is kept of it.
          fixesInOne(
            { ...loaded, width: 2048, height: 2048 },
            { model: full, weight_dtype: "fp8_e4m3fn", width: 1024, height: 1024 }
          )
        ],
        [
          ["3 model flux-fp8.safetensors to krea.safetensors and 3 weight_dtype default to fp8_e4m3fn"],
          ["3 width 2048 to 1024, height 2048 to 1024"]
        ]
      )
    })
  )

  it.effect("may be the reason when it is called the smaller one, or only seems to be as large", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [flux("wan_1.3B.safetensors"), flux("wan_14B.safetensors")],
        [flux("krea-nf4.safetensors"), flux(small)],
        [gguf("flux-Q8_0.gguf"), flux(small)],
        [gguf("flux-Q4_K_M.gguf"), gguf("flux-Q4_K_S.gguf")]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 4)
      )
    })
  )

  it.effect("may be the reason when the one in the checkpoint that both have is the larger one", () =>
    Effect.sync(() => {
      const light = gguf("ink-Q4_K_S.gguf")
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [light, plainWith()],
        [light, through({ "12": lora("gold") })],
        [styled(light), plainWith()],
        [plainWith(), styled(light)]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 4)
      )
    })
  )

  it.effect("may be the reason when the record hides which one it is, or what an option does is not known", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [flux("~aaaaaaaaaaaa"), flux(full)],
        [flux(full), flux("~aaaaaaaaaaaa")],
        [gguf("~aaaaaaaaaaaa"), flux(full)],
        [flux(full, "~aaaaaaaaaaaa"), flux(full, "fp8_e4m3fn")],
        // As much of the model is kept, but it is worked with in another way.
        [kept("fp32"), kept("fp16")]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 5)
      )
    })
  )

  it.effect("may be the reason when the model is not all that differs, or not known to be lighter", () =>
    Effect.sync(() => {
      const light = gguf("flux-Q4_K_S.gguf")
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [patched(light, node("EasyCache", {})), flux(full)],
        [patched(light, lora("ink")), flux(full)],
        // The one in the checkpoint was used here, which the other run only had its decoder from.
        [plainWith(), flux(small)],
        // The same file, of which another loader can keep less.
        [flux(full), loading("UNETLoaderNF4", { unet_name: full })],
        // It can keep a part of the larger one elsewhere.
        [light, loading("UnetLoaderGGUFDisTorchMultiGPU", { unet_name: "flux-Q8_0.gguf" })]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 5)
      )
      const words = wordedBy("CLIPLoaderGGUF", { clip_name: "t5-Q4_K_S.gguf" })
      assert.deepStrictEqual(
        Array.map(["default", "cpu"], (device) =>
          memory(words, wordedBy("CLIPLoader", { clip_name: "t5.safetensors", device }), "6")
        ),
        [
          ["NotSettings", "CLIPLoaderGGUF to CLIPLoader, read by 6+7"],
          ["Unclear", "CLIPLoaderGGUF to CLIPLoader, read by 6+7"]
        ]
      )
    })
  )

  it.effect("may be the reason when another node than the one that failed uses it", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<readonly [own: Workflow, other: Workflow]> = [
        [worded("t5.safetensors"), worded("umt5.safetensors")],
        [worded("t5.safetensors"), worded("t5.safetensors", "fp8_e4m3fn")],
        [read("large.pth"), read("small.pth")]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => memory(own, other)[0]),
        Array.replicate("Unclear", 3)
      )
      const less = worded("t5.safetensors", "fp8_e4m3fn")
      assert.deepStrictEqual(memory(worded("t5.safetensors"), less, "6")[0], "Setting")
    })
  )
})
