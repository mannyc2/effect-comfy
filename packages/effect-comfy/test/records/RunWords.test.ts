/** What `RunWords` says of the findings of `RunHistory`. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, type Schema } from "effect"
import { RunHistory, type RunRecord, RunWords } from "../../src/records/index.ts"
import {
  changed,
  failed,
  type More,
  node,
  outOfMemory,
  plainWith,
  refused,
  run,
  sampled,
  type Settings,
  timed,
  took,
  unheard,
  type Workflow,
  workflow
} from "./pictures.ts"

/** What is said of the last of the runs, which went wrong, and what it offers. */
const said = (runs: ReadonlyArray<RunRecord.RunRecord>, isBlack = false): ReadonlyArray<string> => {
  const last = Array.last(runs)
  const history = RunHistory.make(runs, { isBlack: (each) => isBlack && Option.contains(last, each) })
  return Option.match(
    Option.flatMap(last, ({ id }) => RunHistory.trouble(history, id)),
    {
      onNone: () => [],
      onSome: (trouble) => [
        `It ${RunWords.what(trouble)}. ${RunWords.why(trouble)}`,
        ...Array.map(trouble.fixes, (fix) => `Make it ${RunWords.fix(fix)}`)
      ]
    }
  )
}

const large: Settings = { width: 1536, height: 1024 }

/** With a picture to begin with. */
const editing = (image: string, model = "ink.safetensors"): Workflow => ({
  ...workflow({ model }),
  "12": node("LoadImage", { image }),
  "5": node("VAEEncode", { pixels: ["12", 0] })
})

/** With a node of someone's own, whose name the record hides. */
const grouped = (name: string): Workflow => plainWith({ "8": node(name, { samples: ["3", 0] }) })
const upscaler = "ImageUpscaleWithModel"

/** With another decoder, or one that reads from another node. */
const decoded = (classType: string, from: string): Workflow =>
  plainWith({ "8": node(classType, { samples: [from, 0], vae: ["4", 2] }) })

/** With a LoRA, and with a picture to begin with. */
const pictured: Workflow = plainWith({
  "12": node("LoraLoaderModelOnly", { lora_name: "gold.safetensors", model: ["4", 0] }),
  ...changed("3", { model: ["12", 0] }),
  "13": node("LoadImage", { image: "~aaaaaaaaaaaa" }),
  "5": node("VAEEncode", { pixels: ["13", 0], vae: ["4", 2] })
})

layer(Layer.empty)("what is said of a run that went wrong", (it) => {
  it.effect("for want of memory", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(said([run(10, {}), run(20, large, outOfMemory("11", upscaler))]), [
        "It ran out of memory. It happened in the upscaler, and everything before it was done. 1536 \u{d7} 1024 is most likely too large: 1152 \u{d7} 768 worked.",
        "Make it without the upscaler",
        "Make it at 1152 \u{d7} 768"
      ])
      assert.deepStrictEqual(said([run(10, large), run(20, large, outOfMemory("3"))]), [
        "It ran out of memory. It happened in the sampler. The same settings had enough memory there in another run, so something else most likely used it.",
        "Make it again"
      ])
      assert.deepStrictEqual(said([run(10, large), run(20, {}, outOfMemory("3"))]), [
        "It ran out of memory. It happened in the sampler. Another run at 1536 \u{d7} 1024 had enough memory, so something else most likely used it.",
        "Make it again"
      ])
      // How large a picture is that the record hides is not known.
      const [first, second] = [run(10, editing("~aaaaaaaaaaaa")), run(20, editing("~bbbbbbbbbbbb"), outOfMemory("3"))]
      assert.deepStrictEqual(said([first, second]), [
        "It ran out of memory. It happened in the sampler. The run most like it that worked was made with another image."
      ])
    })
  )

  it.effect("for a node that others did without", () =>
    Effect.sync(() => {
      const tiled = decoded("VAEDecodeTiled", "3")
      // Two nodes that go by one name are told apart by their classes.
      assert.deepStrictEqual(said([run(10, tiled), run(20, plainWith(), outOfMemory("8", "VAEDecode"))]), [
        "It ran out of memory. It happened in the decoder. With VAEDecodeTiled in its place, it worked."
      ])
      const branched: Workflow = plainWith({
        "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
        "11": node(upscaler, { upscale_model: ["10", 0], image: ["8", 0] }),
        "12": node("SaveImage", { images: ["11", 0] })
      })
      assert.deepStrictEqual(said([run(10, plainWith()), run(20, branched, outOfMemory("11", upscaler))]), [
        "It ran out of memory. It happened in the upscaler. Without the upscaler and the extra save node, it worked."
      ])
      // A node that is only there for another one is part of it.
      const loader = failed("10", "UpscaleModelLoader")
      assert.deepStrictEqual(said([run(10, plainWith()), run(20, workflow(), loader)]), [
        "It stopped with an error. It happened in UpscaleModelLoader. Without the upscaler, it worked.",
        "Make it without the upscaler"
      ])
      assert.deepStrictEqual(
        said([run(10, grouped("~aaaaaaaaaaaa")), run(20, grouped("~bbbbbbbbbbbb"), failed("9", "SaveImage"))]),
        [
          "It stopped with an error. It happened in the save node. It is most likely a node of your own: it worked with another one."
        ]
      )
    })
  )

  it.effect("for nodes in the place of others", () =>
    Effect.sync(() => {
      const [plain, tiled] = [plainWith(), decoded("VAEDecodeTiled", "3")]
      assert.deepStrictEqual(said([run(10, plain), run(20, tiled, outOfMemory("8", "VAEDecodeTiled"))]), [
        "It ran out of memory. It happened in the decoder. Another run with VAEDecode instead of VAEDecodeTiled had enough memory, so something else most likely used it.",
        "Make it again"
      ])
      const second: Workflow = {
        ...decoded("VAEDecode", "21"),
        "20": node("LatentUpscaleBy", { samples: ["3", 0], scale_by: 2 }),
        "21": node("KSampler", { seed: 1, model: ["4", 0], latent_image: ["20", 0] })
      }
      assert.deepStrictEqual(said([run(10, tiled), run(20, second, outOfMemory("8", "VAEDecode"))]), [
        "It ran out of memory. It happened in the decoder. It is most likely LatentUpscaleBy, KSampler and VAEDecode: it worked with VAEDecodeTiled."
      ])
      assert.deepStrictEqual(said([run(10, tiled), run(20, second, outOfMemory("21"))]), [
        "It ran out of memory. It happened in the sampler. The run most like it that worked was made with VAEDecodeTiled instead of LatentUpscaleBy, KSampler and VAEDecode."
      ])
      assert.deepStrictEqual(said([run(10, plain), run(20, pictured, outOfMemory("3"))]), [
        "It ran out of memory. It happened in the sampler. The run most like it that worked was made with EmptyLatentImage instead of LoadImage and VAEEncode and without the LoRA."
      ])
    })
  )

  it.effect("for a setting", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(said([run(10, { cfg: 7 }), run(20, { cfg: 11 })], true), [
        "It came out black. ComfyUI counts it as a success. Guidance 11 is most likely too high: 7 worked.",
        "Make it with guidance 7"
      ])
      assert.deepStrictEqual(
        said([run(10, { steps: 28 }), run(20, { steps: 1 })], true)[0],
        "It came out black. ComfyUI counts it as a success. 1 step is most likely too few: 28 worked."
      )
      assert.deepStrictEqual(said([run(10, {}), run(20, { seed: 5 })], true), [
        "It came out black. ComfyUI counts it as a success. The same settings gave a picture with another seed in another run."
      ])
    })
  )

  it.effect("with an error", () =>
    Effect.sync(() => {
      const shapes = failed("3", "KSampler", {
        message: "mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320)"
      })
      assert.deepStrictEqual(said([run(10, {}), run(20, { model: "people/ghost.safetensors" }, shapes)]), [
        "It stopped with an error. It happened in the sampler: mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320). It is most likely the model ghost: ink worked.",
        "Make it with ink"
      ])
      // What a record hides stays hidden: here the error, and the prompt.
      assert.deepStrictEqual(said([run(10, {}), run(20, { text: "~aaaaaaaaaaaa" }, failed("6", "SomeEncoder"))]), [
        "It stopped with an error. It happened in SomeEncoder. The run most like it that worked was made with other words."
      ])
      assert.deepStrictEqual(said([run(10, { cfg: 4 }), run(20, {}, failed("3"))]), [
        "It stopped with an error. It happened in the sampler. Another run with guidance 4 worked, so the reason is most likely not in the settings.",
        "Make it again"
      ])
      assert.deepStrictEqual(said([run(10, { model: "ghost.safetensors", steps: 4 }), run(20, {}, failed("3"))]), [
        "It stopped with an error. It happened in the sampler. The run most like it that worked was made with 4 steps and ghost.",
        "Make it with 4 steps and ghost"
      ])
      const far = { model: "ghost.safetensors", steps: 4, sampler: "lcm", upscale: false }
      assert.deepStrictEqual(said([run(10, far), run(20, {}, failed("9", "SaveImage"))]), [
        "It stopped with an error. It happened in the save node. It is too different from the runs that worked to tell the reason."
      ])
    })
  )

  it.effect("for something around it", () =>
    Effect.sync(() => {
      const [full, offline, closed] = [
        { message: "No space left on device" },
        { exceptionType: "requests.exceptions.ConnectionError" },
        { exceptionType: "PermissionError" }
      ]
      assert.deepStrictEqual(
        Array.map([full, offline, closed], (error) => said([run(20, {}, failed("9", "SaveImage", error))])[0]),
        [
          "It stopped with an error. It happened in the save node. The disk of ComfyUI's computer is full.",
          "It stopped with an error. It happened in the save node. Something that the node needs did not answer.",
          "It stopped with an error. It happened in the save node. ComfyUI may not open or write one of the files that it needs."
        ]
      )
    })
  )
})

const lacks = (id: string, classType: string, input: string, code = "value_not_in_list"): RunRecord.Problem => ({
  code,
  node: id,
  classType,
  input
})

const broken = (error: string, status?: number, more: More = {}) =>
  said([run(20, {}, { outcome: { _tag: "Broken", error, status }, ...unheard, ...more })])

layer(Layer.empty)("what is said of a run that did not start", (it) => {
  const noModel = lacks("4", "CheckpointLoaderSimple", "ckpt_name")

  it.effect("for a file or a value that ComfyUI does not have or take", () =>
    Effect.sync(() => {
      const gone = run(20, { model: "gone.safetensors" }, refused(noModel))
      assert.deepStrictEqual(said([run(10, {}), gone]), [
        "It did not start. ComfyUI does not have the model gone: ink worked.",
        "Make it with ink"
      ])
      assert.deepStrictEqual(said([gone]), ["It did not start. ComfyUI does not have the model gone."])

      const both = refused(lacks("12", "LoadImage", "image", "custom_validation_failed"), noModel)
      assert.deepStrictEqual(
        said([run(10, editing("~aaaaaaaaaaaa")), run(20, editing("~bbbbbbbbbbbb", "gone.safetensors"), both)]),
        [
          "It did not start. ComfyUI does not have the image that was asked for: another image worked. ComfyUI does not have the model gone: ink worked."
        ]
      )
      const tooHigh = refused(lacks("3", "KSampler", "cfg", "value_bigger_than_max"))
      assert.deepStrictEqual(said([run(10, {}), run(20, { cfg: 400 }, tooHigh)]), [
        "It did not start. ComfyUI does not take the guidance 400: 6 worked.",
        "Make it with guidance 6"
      ])
      assert.deepStrictEqual(said([run(10, { cfg: 400 }), run(20, { cfg: 400 }, tooHigh)]), [
        "It did not start. ComfyUI does not take the guidance 400, though it did for another run."
      ])
      assert.deepStrictEqual(said([run(10, {}), run(20, { model: "" }, refused(noModel))]), [
        "It did not start. The model loader got no model: ink worked.",
        "Make it with ink"
      ])
    })
  )

  it.effect("for several things, each with what another run says of it", () =>
    Effect.sync(() => {
      const picture = "~aaaaaaaaaaaa"
      const added: Workflow = {
        ...editing(picture),
        "14": node("UpscaleModelLoader", { model_name: "8x.pth" }),
        "15": node(upscaler, { upscale_model: ["14", 0], image: ["11", 0] }),
        ...changed("9", { images: ["15", 0] })
      }
      const problems = refused(
        lacks("14", "UpscaleModelLoader", "model_name"),
        lacks("12", "LoadImage", "image", "custom_validation_failed")
      )
      assert.deepStrictEqual(said([run(10, editing(picture)), run(20, added, problems)]), [
        "It did not start. ComfyUI does not have the upscaler 8x. ComfyUI does not have the image that was asked for, though it did for another run."
      ])
    })
  )

  it.effect("for a node that ComfyUI does not have, or that lacks something", () =>
    Effect.sync(() => {
      const missing = { code: "missing_node_type", node: "30", classType: "SomeNode" }
      const added = plainWith({ "30": node("SomeNode", { image: ["8", 0] }), ...changed("9", { images: ["30", 0] }) })
      assert.deepStrictEqual(said([run(10, plainWith()), run(20, added, refused(missing))]), [
        "It did not start. ComfyUI does not have the node SomeNode."
      ])
      assert.deepStrictEqual(said([run(10, added), run(20, added, refused(missing))]), [
        "It did not start. ComfyUI does not have the node SomeNode, though it did for another run."
      ])
      assert.deepStrictEqual(said([run(20, {}, refused({ code: "missing_node_type" }))]), [
        "It did not start. ComfyUI does not have one of the workflow's nodes."
      ])
      const loose = plainWith({ "9": node("SaveImage", { filename_prefix: "~5f0c1ab2c3d4" }) })
      const noImages = refused(lacks("9", "SaveImage", "images", "required_input_missing"))
      assert.deepStrictEqual(said([run(10, plainWith()), run(20, loose, noImages)]), [
        "It did not start. The save node got no images.",
        "Make it with another source for the images"
      ])
    })
  )

  it.effect("for the workflow as a whole", () =>
    Effect.sync(() => {
      const codes = ["prompt_no_outputs", "dependency_cycle", "UnknownName", "something_new"]
      assert.deepStrictEqual(
        Array.flatMap(codes, (code) => said([run(20, {}, refused({ code }))])),
        [
          "It did not start. The workflow has no node that saves or shows what it makes.",
          "It did not start. Some nodes of the workflow read from each other in a circle.",
          "It did not start. The workflow has no input with a name that was given.",
          "It did not start. ComfyUI did not take the workflow."
        ]
      )
      const unknown: More = { outcome: { _tag: "Refused", error: "WorkflowNotFound", problems: [] } }
      assert.deepStrictEqual(said([run(20, {}, unknown)]), ["It did not start. ComfyUI does not have this workflow."])
    })
  )

  it.effect("or whose end is not known", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(broken("ComfyUnreachable", undefined, { server: { url: "http://127.0.0.1:8188" } }), [
        "It did not start. ComfyUI did not answer, so it was most likely never queued.",
        "Make it again"
      ])
      const lost = run(10, {}, { outcome: { _tag: "Broken", error: "ComfyUnreachable" } })
      const after = (error: string, status?: number) =>
        said([lost, run(20, {}, { outcome: { _tag: "Broken", error, status }, ...unheard, server: {} })])
      const other = "Another run may have made the same already, or may still be making it."
      assert.deepStrictEqual(after("ComfyUnreachable"), [`It did not start. ComfyUI did not answer. ${other}`])
      assert.deepStrictEqual(after("ErrorStatus", 503), [`It did not start. ComfyUI answered with 503. ${other}`])
      assert.deepStrictEqual(after("PlatformError"), [
        `It did not start. It failed before ComfyUI said that it had it. ${other}`
      ])
      // The program gave the prompt its id, and may have sent it before.
      const told = { server: {}, promptId: "0a0b0c0d-0000-4000-8000-000000000001" }
      const before = "ComfyUI may have the prompt from before."
      assert.deepStrictEqual(broken("ComfyUnreachable", undefined, told), [
        `It did not start. ComfyUI did not answer. ${before}`
      ])
      assert.deepStrictEqual(broken("ErrorStatus", 503, told), [
        `It did not start. ComfyUI answered with 503. ${before}`
      ])
      assert.deepStrictEqual(broken("PlatformError", undefined, told), [
        `It did not start. It failed before ComfyUI said that it had it. ${before}`
      ])
      // It had answered when the run started.
      assert.deepStrictEqual(broken("ComfyUnreachable"), [
        "It lost contact with ComfyUI. ComfyUI stopped answering, so it is not known how it ended: it may have finished, or still run."
      ])
      assert.deepStrictEqual(broken("ErrorStatus", 401), [
        "It did not start. ComfyUI answered with 401, so it was most likely never queued."
      ])
      assert.deepStrictEqual(broken("PlatformError"), [
        "It did not start. It failed before ComfyUI said that it had it."
      ])
      assert.deepStrictEqual(broken("ComfyUnreachable", undefined, { queued: 200 }), [
        "It lost contact with ComfyUI. ComfyUI stopped answering, so it is not known how it ended: it may have finished, or still run."
      ])
      assert.deepStrictEqual(broken("ErrorStatus", 502, { queued: 200 }), [
        "It lost contact with ComfyUI. A server in front of ComfyUI answered with 502, so it is not known how it ended: it may have finished, or still run."
      ])
      // It was never told that it is queued, but it can be.
      assert.deepStrictEqual(broken("ErrorStatus", 504), [
        "It lost contact with ComfyUI. A server in front of ComfyUI answered with 504, so it is not known how it ended: it may have finished, or still run."
      ])
      assert.deepStrictEqual(broken("PromptNotFound", undefined, { queued: 200, running: 210 }), [
        "It lost contact with ComfyUI. ComfyUI no longer has it, so it is not known how it ended: it may have finished, or ComfyUI was restarted."
      ])
      assert.deepStrictEqual(broken("RpcClientError", undefined, { queued: 200 }), [
        "It lost contact with ComfyUI. It is not known how it ended: it may have finished, or still run."
      ])
      assert.deepStrictEqual(broken("PromptNotFound", undefined, { queued: 200 }), [
        "It disappeared from the queue. Most likely someone took it out, or ComfyUI was restarted. It may also have finished while the connection was gone."
      ])
      assert.deepStrictEqual(broken("InvalidAnswer", 200), [
        "It lost contact with ComfyUI. What ComfyUI answered could not be read, so it is not known how it ended: it may have finished, or still run."
      ])
    })
  )
})

const instead = (input: string, own: Schema.Json, other: Schema.Json) =>
  RunWords.instead({
    _tag: "Inputs",
    nodes: [{ node: "1", classType: "SomeNode" }],
    inputs: [{ input, own, other }]
  })

const row = (strength: number) => ({ on: true, lora: "ink.safetensors", strength })

const nodesOf = (classTypes: ReadonlyArray<string>): ReadonlyArray<RunHistory.NodeWithHelpers> =>
  Array.map(classTypes, (classType, index) => ({ node: `${index}`, classType, helpers: [] }))

/** What both runs are said to have when only one of them has these nodes, or each has its own. */
const having = (own: ReadonlyArray<string>, other: ReadonlyArray<string> = []): ReadonlyArray<string> => {
  const difference: RunHistory.Difference = { _tag: "Nodes", own: nodesOf(own), other: nodesOf(other), readers: [] }
  return [RunWords.own(difference), RunWords.other(difference)]
}

const enlarge = (from: string) => node("ImageScaleBy", { image: [from, 0], scale_by: 2 })
const sharpen = (from: string) => node("ImageSharpen", { image: [from, 0] })

layer(Layer.empty)("what is said of a difference", (it) => {
  it.effect("names settings and values as people do", () =>
    Effect.sync(() => {
      const usual = Array.map([10, 11, 12], (second) => run(second, {}))
      const odd = run(20, {
        ...large,
        steps: 10,
        upscale: false,
        model: "a/flux-3-dev.safetensors",
        text: "~aaaaaaaaaaaa",
        sampler: "dpmpp_2m"
      })
      const [first, ...others] = Array.map(
        RunHistory.unusual(RunHistory.make([...usual, odd]), odd.id),
        ({ difference }) => difference
      )
      assert.isDefined(first)
      assert.deepStrictEqual(
        Array.map([first, ...others], (each) => [RunWords.instead(each), RunWords.own(each), RunWords.other(each)]),
        [
          ["flux-3-dev instead of ink", "flux-3-dev", "ink"],
          ["without the upscaler", "without the upscaler", "with the upscaler"],
          ["10 steps instead of 28", "10 steps", "28 steps"],
          ["DPM++ 2M instead of Euler", "DPM++ 2M", "Euler"],
          ["1536 \u{d7} 1024 instead of 1152 \u{d7} 768", "1536 \u{d7} 1024", "1152 \u{d7} 768"],
          ["other words", "other words", "other words"]
        ]
      )
      assert.strictEqual(
        RunWords.fix({ _tag: "Change", changes: [first, ...others], patch: {}, because: odd.id }),
        "at 1152 \u{d7} 768 with ink, 28 steps, Euler, other words and the upscaler"
      )
    })
  )

  it.effect("names every node that only one of the runs has, those of one kind together", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(having(["LoraLoader", "LatentUpscaleBy", "KSampler"]), [
        "with the LoRA, LatentUpscaleBy and an extra sampler",
        "without the LoRA, LatentUpscaleBy and the extra sampler"
      ])
      assert.deepStrictEqual(having(["KSampler", "LoraLoader", "KSamplerAdvanced", "LoraLoaderModelOnly"]), [
        "with 2 extra samplers and 2 LoRAs",
        "without the 2 extra samplers and the 2 LoRAs"
      ])
      assert.deepStrictEqual(having(["ImageBlur", "ImageSharpen", "ImageInvert", "ImageCrop"]), [
        "with ImageBlur, ImageSharpen and 2 more nodes",
        "without ImageBlur, ImageSharpen and 2 more nodes"
      ])
    })
  )

  it.effect("tells two nodes of one name apart by their classes, unless the record hides them", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(having(["KSampler"], ["KSamplerAdvanced"]), ["KSampler", "KSamplerAdvanced"])
      // Every workflow has a sampler, so `with the sampler` would say nothing.
      assert.deepStrictEqual(having(["KSampler"], ["FluxSampler"]), ["KSampler", "FluxSampler"])
      assert.deepStrictEqual(having(["LoraLoader"], ["ModelSamplingFlux"]), ["the LoRA", "ModelSamplingFlux"])
      assert.deepStrictEqual(having(["~aaaaaaaaaaaa"], ["~bbbbbbbbbbbb"]), ["a node of your own", "another one"])
    })
  )

  it.effect("shows small numbers and rows of a list, and hides what the record hides", () =>
    Effect.sync(() => {
      assert.strictEqual(instead("lora_1", row(1), row(0.8)), "ink at 1 instead of ink at 0.8")
      assert.strictEqual(instead("learning_rate", 0.0005, 0.0001), "learning rate 0.0005 instead of 0.0001")
      assert.strictEqual(instead("denoise", 0.30000000000000004, 1), "denoise 0.3 instead of 1")
      assert.strictEqual(instead("image", "~aaaaaaaaaaaa", "~bbbbbbbbbbbb"), "another image")
    })
  )

  it.effect("shows in full what would look the same", () =>
    Effect.sync(() => {
      assert.strictEqual(
        instead("ckpt_name", "photos/ink.safetensors", "ink.safetensors"),
        "photos/ink.safetensors instead of ink.safetensors"
      )
      assert.strictEqual(instead("cfg", 3.0004, 3.0001), "guidance 3.0004 instead of 3.0001")
    })
  )

  it.effect("says that there is none of what is empty", () =>
    Effect.sync(() => {
      assert.strictEqual(instead("text", "", "~aaaaaaaaaaaa"), "no words instead of other words")
      assert.strictEqual(instead("text", "~aaaaaaaaaaaa", ""), "other words")
      assert.strictEqual(instead("ckpt_name", "", "ink.safetensors"), "no model instead of ink")
    })
  )

  it.effect("names a source that several nodes have instead only once", () =>
    Effect.sync(() => {
      const own = plainWith({ "11": enlarge("8"), "12": sharpen("11"), ...changed("9", { images: ["12", 0] }) })
      const other = plainWith({ "11": enlarge("12"), "12": sharpen("8"), ...changed("9", { images: ["11", 0] }) })
      assert.deepStrictEqual(said([run(10, other), run(20, own, outOfMemory("12", "ImageSharpen"))]), [
        "It ran out of memory. It happened in ImageSharpen, and everything before it was done. The run most like it that worked was made with another source for the image.",
        "Make it without ImageSharpen"
      ])
    })
  )
})

layer(Layer.empty)("why a run took long, in words", (it) => {
  const usual = Array.map([20, 21, 22], (second) => run(second, { upscale: false }, took()))
  const slow = (...runs: ReadonlyArray<RunRecord.RunRecord>): ReadonlyArray<string> => {
    const history = RunHistory.make([...usual, ...runs])
    return Array.flatMap(RunHistory.slowRuns(history), ([first]) => [RunWords.took(first), RunWords.whySlow(first)])
  }

  it.effect("for its model", () =>
    Effect.sync(() => {
      const loading = took({ loading: 6000 })
      assert.deepStrictEqual(slow(run(10, { upscale: false }, loading)), [
        "took 15 seconds instead of 9",
        "Loading the model took 6 seconds."
      ])
      const oil = run(30, { upscale: false, model: "oil.safetensors" }, loading)
      assert.strictEqual(
        slow(oil, run(40, { upscale: false }, loading))[1],
        "The run before used another model, and loading this one took 6 seconds."
      )
      const slowly = run(30, { upscale: false }, took({ loading: 16_000 }))
      const loaded = Array.map([10, 11, 12], (second) => run(second, { upscale: false }, took({ loading: 3000 })))
      const history = RunHistory.make([...loaded, slowly])
      assert.deepStrictEqual(
        Option.map(RunHistory.slow(history, slowly.id), (each) => RunWords.whySlow(each)),
        Option.some("Loading the model took 16 seconds instead of 3.")
      )
    })
  )

  it.effect("for what it had to do more", () =>
    Effect.sync(() => {
      const steps = { steps: 60 }
      assert.deepStrictEqual(slow(run(30, { ...steps, upscale: false }, took(steps))), [
        "took 17 seconds instead of 9",
        "It was made with 60 steps instead of 28."
      ])
      const larger = run(30, { ...steps, ...large, upscale: false }, took({ ...steps, loading: 9000, stepMs: 500 }))
      assert.deepStrictEqual(slow(larger), [
        "took 41 seconds instead of 9",
        "It was made at 1536 \u{d7} 1024 instead of 1152 \u{d7} 768 with 60 steps instead of 28. Loading the model took 9 seconds."
      ])
    })
  )

  it.effect("for what it did with nodes of its own", () =>
    Effect.sync(() => {
      assert.strictEqual(
        slow(run(30, pictured, timed({ "3": sampled(28, 1250), "8": 500 })))[1],
        "The sampler took 35 seconds instead of 7, maybe because it was made with the LoRA and with LoadImage and VAEEncode instead of EmptyLatentImage."
      )
      // The second sampler has its model from the LoRA too, which is not why there is one.
      const twice: Workflow = plainWith({
        "12": node("LoraLoaderModelOnly", { lora_name: "gold.safetensors", model: ["4", 0] }),
        ...changed("3", { model: ["12", 0] }),
        "20": node("LatentUpscaleBy", { samples: ["3", 0], scale_by: 1.5 }),
        "21": node("KSampler", { seed: 1, model: ["12", 0], latent_image: ["20", 0] }),
        ...changed("8", { samples: ["21", 0] })
      })
      assert.strictEqual(
        slow(run(30, twice, timed({ "3": sampled(28, 250), "21": sampled(20, 1000), "8": 500 })))[1],
        "It was made with LatentUpscaleBy and an extra sampler."
      )
    })
  )

  it.effect("for what had to run again", () =>
    Effect.sync(() => {
      const words = run(
        30,
        { upscale: false, text: "~aaaaaaaaaaaa" },
        timed({ "6": 9000, "3": sampled(28, 250), "8": 500 })
      )
      assert.deepStrictEqual(slow(words), [
        "took 17 seconds instead of 9",
        "The text encoder had to run again with other words, which took 9 seconds."
      ])
    })
  )

  it.effect("for nothing that shows in its settings", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(slow(run(30, { upscale: false }, took({ stepMs: 5000 }))), [
        "took 2 minutes instead of 9 seconds",
        "Each step of the sampler took 20 times as long as usual, so something else most likely used the GPU."
      ])
      const { nodes = {} } = took()
      assert.deepStrictEqual(slow(run(30, { upscale: false }, timed({ ...nodes, "8": 10_000 }))), [
        "took 19 seconds instead of 9",
        "The decoder took 10 seconds instead of 1."
      ])
      // How often this sampler asks the model is not known.
      const other = run(30, { upscale: false, sampler: "res_5s" }, took({ stepMs: 1250 }))
      assert.deepStrictEqual(slow(other), [
        "took 37 seconds instead of 9",
        "The sampler took 35 seconds instead of 7, maybe because it was made with Res 5S instead of Euler."
      ])
      assert.strictEqual(RunWords.whySlow({ reasons: [] }), "No part of it stands out.")
    })
  )

  it.effect("tells two times apart that round to the same", () =>
    Effect.sync(() => {
      assert.strictEqual(RunWords.took({ ms: 135_100, usual: 90_000 }), "took 135 seconds instead of 90")
      assert.strictEqual(RunWords.took({ ms: 5_460_000, usual: 5_420_000 }), "took 91 minutes instead of 90")
    })
  )
})
