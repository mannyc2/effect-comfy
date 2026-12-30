/** What `RunWords` says of the findings of `RunHistory`. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, type Schema } from "effect"
import { RunHistory, type RunRecord, RunWords } from "../../src/records/index.ts"
import {
  changed,
  failed,
  lora,
  type More,
  node,
  outOfMemory,
  plainWith,
  posed,
  refused,
  run,
  sampled,
  type Settings,
  through,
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
        "It ran out of memory. It happened in the upscaler, once the picture itself was made. 1536 \u{d7} 1024 is most likely too large: 1152 \u{d7} 768 worked.",
        "Make it without the upscaler",
        "Make it at 1152 \u{d7} 768"
      ])
      assert.deepStrictEqual(said([run(10, large), run(20, large, outOfMemory("3"))]), [
        "It ran out of memory. It happened in the sampler. The same settings had enough memory there in another run, so something else most likely used it.",
        "Make it again"
      ])
      assert.deepStrictEqual(said([run(10, large), run(20, {}, outOfMemory("3"))]), [
        "It ran out of memory. It happened in the sampler. A run that needs as much or more had enough memory there, so something else most likely used it.",
        "Make it again"
      ])
      // How large a picture is that the record hides is not known.
      const [first, second] = [run(10, editing("~aaaaaaaaaaaa")), run(20, editing("~bbbbbbbbbbbb"), outOfMemory("3"))]
      assert.deepStrictEqual(said([first, second]), [
        "It ran out of memory. It happened in the sampler. It may be the image: another image worked."
      ])
      // The recorder was not given `comfy`, so nobody knows which runs were on the same GPU.
      const unknown = { server: undefined }
      assert.deepStrictEqual(said([run(10, {}, unknown), run(20, large, { ...outOfMemory("3"), ...unknown })]), [
        "It ran out of memory. It happened in the sampler. Its record doesn't say which GPU it ran on, so it can't be compared with other runs."
      ])
    })
  )

  it.effect("for a node that others did without", () =>
    Effect.sync(() => {
      const tiled = decoded("VAEDecodeTiled", "3")
      // Two nodes that go by one name are told apart by their classes.
      assert.deepStrictEqual(said([run(10, tiled), run(20, plainWith(), outOfMemory("8", "VAEDecode"))]), [
        "It ran out of memory. It happened in the decoder. A run with VAEDecodeTiled in its place worked."
      ])
      const branched: Workflow = plainWith({
        "10": node("UpscaleModelLoader", { model_name: "4x.pth" }),
        "11": node(upscaler, { upscale_model: ["10", 0], image: ["8", 0] }),
        "12": node("SaveImage", { images: ["11", 0] })
      })
      assert.deepStrictEqual(said([run(10, plainWith()), run(20, branched, outOfMemory("11", upscaler))]), [
        "It ran out of memory. It happened in the upscaler. A run without the upscaler and the extra save node worked."
      ])
      // A node that is only there for another one is part of it.
      const loader = failed("10", "UpscaleModelLoader")
      assert.deepStrictEqual(said([run(10, plainWith()), run(20, workflow(), loader)]), [
        "It stopped with an error. It happened in UpscaleModelLoader. ComfyUI's log has the message. A run without the upscaler worked.",
        "Make it without the upscaler"
      ])
      assert.deepStrictEqual(
        said([run(10, grouped("~aaaaaaaaaaaa")), run(20, grouped("~bbbbbbbbbbbb"), failed("9", "SaveImage"))]),
        [
          "It stopped with an error. It happened in the save node. ComfyUI's log has the message. It is most likely a node of your own: a run with another one worked."
        ]
      )
    })
  )

  it.effect("for one of several LoRAs or ControlNets, which go by their files", () =>
    Effect.sync(() => {
      const styled = through({ "12": lora("gold"), "13": lora("styles/ink") })
      const inSampler = "It stopped with an error. It happened in the sampler. ComfyUI's log has the message."
      assert.deepStrictEqual(saidBeside(through({ "12": lora("gold") }), styled), [
        `${inSampler} It may be the LoRA ink: a run without it worked.`,
        "Make it without the LoRA ink"
      ])
      assert.deepStrictEqual(saidBeside(plainWith(), styled), [
        `${inSampler} It may be the 2 LoRAs: a run without them worked.`,
        "Make it without the 2 LoRAs"
      ])
      // One node can load several, and leave out those that are switched off.
      const listed = (isGoldOn: boolean) =>
        saidBeside(
          plainWith(),
          through({
            "12": node("Power Lora Loader (rgthree)", {
              lora_1: listedLora("gold", isGoldOn),
              lora_2: listedLora("ink", true)
            })
          })
        )[1]
      assert.deepStrictEqual(
        [listed(true), listed(false)],
        ["Make it without the LoRA", "Make it without the LoRA ink"]
      )
      const loaded: Workflow = {
        ...posed(1),
        "32": node("ControlNetLoader", { control_net_name: "sd15/openpose.pth" })
      }
      const held = { ...loaded, "33": node("ControlNetApply", { ...loaded["33"]?.inputs, control_net: ["32", 0] }) }
      assert.deepStrictEqual(saidBeside(plainWith(), held), [
        `${inSampler} It is most likely the ControlNet openpose: a run without it worked.`,
        "Make it without the ControlNet openpose"
      ])
    })
  )

  it.effect("for nodes in the place of others", () =>
    Effect.sync(() => {
      const [plain, tiled] = [plainWith(), decoded("VAEDecodeTiled", "3")]
      assert.deepStrictEqual(said([run(10, plain), run(20, tiled, outOfMemory("8", "VAEDecodeTiled"))]), [
        "It ran out of memory. It happened in the decoder. A run that needs as much or more had enough memory there, so something else most likely used it.",
        "Make it again"
      ])
      const second: Workflow = {
        ...decoded("VAEDecode", "21"),
        "20": node("LatentUpscaleBy", { samples: ["3", 0], scale_by: 2 }),
        "21": node("KSampler", { seed: 1, model: ["4", 0], latent_image: ["20", 0] })
      }
      assert.deepStrictEqual(said([run(10, tiled), run(20, second, outOfMemory("8", "VAEDecode"))]), [
        "It ran out of memory. It happened in the decoder. It is most likely LatentUpscaleBy, KSampler and VAEDecode: a run with VAEDecodeTiled worked."
      ])
      assert.deepStrictEqual(said([run(10, tiled), run(20, second, outOfMemory("21"))]), [
        "It ran out of memory. It happened in the sampler. It may be LatentUpscaleBy, KSampler and VAEDecode: a run with VAEDecodeTiled worked."
      ])
      assert.deepStrictEqual(said([run(10, plain), run(20, pictured, outOfMemory("3"))]), [
        "It ran out of memory. It happened in the sampler. The most similar run that worked was made with EmptyLatentImage instead of LoadImage and VAEEncode, and without the LoRA gold, which may be the reason."
      ])
    })
  )

  it.effect("for a setting", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(said([run(10, { cfg: 7 }), run(20, { cfg: 11 })], true), [
        "It came out black. ComfyUI reported no error. Guidance 11 is most likely too high: 7 worked.",
        "Make it with guidance 7"
      ])
      assert.deepStrictEqual(
        said([run(10, { steps: 28 }), run(20, { steps: 1 })], true)[0],
        "It came out black. ComfyUI reported no error. 1 step is most likely too few: 28 worked."
      )
      assert.deepStrictEqual(said([run(10, {}), run(20, { seed: 5 })], true), [
        "It came out black. ComfyUI reported no error. The same settings gave a picture with another seed, so another seed may help."
      ])
    })
  )

  it.effect("with an error", () =>
    Effect.sync(() => {
      const shapes = failed("3", "KSampler", {
        message: "mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320)"
      })
      assert.deepStrictEqual(said([run(10, {}), run(20, { model: "people/ghost.safetensors" }, shapes)]), [
        "It stopped with an error. It happened in the sampler: mat1 and mat2 shapes cannot be multiplied (77x768 and 1024x320). It is most likely the checkpoint ghost: ink worked.",
        "Make it with checkpoint ink"
      ])
      // An empty prompt is none.
      const empty = run(20, { text: "" }, failed("6", "SomeEncoder"))
      assert.deepStrictEqual(said([run(10, {}), empty]), [
        "It stopped with an error. It happened in SomeEncoder. ComfyUI's log has the message. A run with another prompt worked, so that may be the reason."
      ])
      // What a record hides stays hidden: here the error, and the prompt.
      assert.deepStrictEqual(said([run(10, {}), run(20, { text: "~aaaaaaaaaaaa" }, failed("6", "SomeEncoder"))]), [
        "It stopped with an error. It happened in SomeEncoder. ComfyUI's log has the message. It may be the prompt: another prompt worked."
      ])
      assert.deepStrictEqual(said([run(10, { cfg: 4 }), run(20, {}, failed("3"))]), [
        "It stopped with an error. It happened in the sampler. ComfyUI's log has the message. A run that differs in nothing that matters here worked there, so the reason is most likely not in the settings.",
        "Make it again"
      ])
      assert.deepStrictEqual(said([run(10, { model: "ghost.safetensors", steps: 4 }), run(20, {}, failed("3"))]), [
        "It stopped with an error. It happened in the sampler. ComfyUI's log has the message. The most similar run that worked was made with 4 steps instead of 28 and checkpoint ghost instead of ink, which may be the reason.",
        "Make it with 4 steps and checkpoint ghost"
      ])
      const far = { model: "ghost.safetensors", steps: 4, sampler: "lcm", upscale: false }
      assert.deepStrictEqual(said([run(10, far), run(20, {}, failed("9", "SaveImage"))]), [
        "It stopped with an error. It happened in the save node. ComfyUI's log has the message. It is too different from the runs that worked to tell the reason."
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
          "It stopped with an error. It happened in the save node. The node tried to reach something over the network and got no answer.",
          "It stopped with an error. It happened in the save node. ComfyUI isn't allowed to read or write a file that it needs."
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

/** A line of a list of LoRAs. */
const listedLora = (file: string, on: boolean) => ({ on, lora: `${file}.safetensors`, strength: 1 })

/** What is said of a run whose sampler failed, when one with another workflow worked. */
const saidBeside = (other: Workflow, own: Workflow) => said([run(10, other), run(20, own, failed("3"))])

const broken = (error: string, status?: number, more: More = {}) =>
  said([run(20, {}, { outcome: { _tag: "Broken", error, status }, ...unheard, ...more })])

layer(Layer.empty)("what is said of a run that did not start", (it) => {
  const noModel = lacks("4", "CheckpointLoaderSimple", "ckpt_name")

  it.effect("for a file or a value that ComfyUI does not have or take", () =>
    Effect.sync(() => {
      const gone = run(20, { model: "gone.safetensors" }, refused(noModel))
      assert.deepStrictEqual(said([run(10, {}), gone]), [
        'It did not start. ComfyUI does not have the checkpoint "gone": ink worked.',
        "Make it with checkpoint ink"
      ])
      assert.deepStrictEqual(said([gone]), ['It did not start. ComfyUI does not have the checkpoint "gone".'])
      const found = refused(lacks("4", "CheckpointLoaderSimple", "ckpt_name", "MissingModel"))
      assert.deepStrictEqual(said([run(20, { model: "gone.safetensors" }, found)]), said([gone]))

      const both = refused(lacks("12", "LoadImage", "image", "custom_validation_failed"), noModel)
      assert.deepStrictEqual(
        said([run(10, editing("~aaaaaaaaaaaa")), run(20, editing("~bbbbbbbbbbbb", "gone.safetensors"), both)]),
        [
          'It did not start. ComfyUI does not have the requested image: another image worked. ComfyUI does not have the checkpoint "gone": ink worked.'
        ]
      )
      const tooHigh = refused(lacks("3", "KSampler", "cfg", "value_bigger_than_max"))
      assert.deepStrictEqual(said([run(10, {}), run(20, { cfg: 400 }, tooHigh)]), [
        "It did not start. ComfyUI does not take guidance 400: 6 worked.",
        "Make it with guidance 6"
      ])
      assert.deepStrictEqual(said([run(10, { cfg: 400 }), run(20, { cfg: 400 }, tooHigh)]), [
        "It did not start. ComfyUI does not take guidance 400, though it did for another run."
      ])
      assert.deepStrictEqual(said([run(10, {}), run(20, { model: "" }, refused(noModel))]), [
        "It did not start. The model loader got no checkpoint: ink worked.",
        "Make it with checkpoint ink"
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
        'It did not start. ComfyUI does not have the upscaler "8x". ComfyUI does not have the requested image, though it did for another run.'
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
        "Make it with the images from another node"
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
      const silent: More = { server: { url: "http://127.0.0.1:8188", answered: false } }
      assert.deepStrictEqual(broken("ComfyUnreachable", undefined, silent), [
        "It most likely did not start. ComfyUI did not answer.",
        "Make it again"
      ])
      const lost = run(10, {}, { outcome: { _tag: "Broken", error: "ComfyUnreachable" } })
      const after = (error: string, status?: number) =>
        said([lost, run(20, {}, { outcome: { _tag: "Broken", error, status }, ...unheard, ...silent })])
      const lookFirst = "Look in ComfyUI's queue and output folder before you make it again."
      const other = `Another run may be making it already, or may have made it. ${lookFirst}`
      assert.deepStrictEqual(after("ComfyUnreachable"), [
        `It most likely did not start. ComfyUI did not answer. ${other}`
      ])
      assert.deepStrictEqual(after("ErrorStatus", 503), [
        `It most likely did not start. ComfyUI had an error of its own (503). ${other}`
      ])
      assert.deepStrictEqual(after("PlatformError"), [
        `It most likely did not start. Something went wrong on the way to ComfyUI. ${other}`
      ])
      const own = run(20, large, outOfMemory("3"))
      const tooLarge =
        "It ran out of memory. It happened in the sampler. 1536 \u{d7} 1024 is most likely too large: 1152 \u{d7} 768 worked."
      assert.deepStrictEqual(said([run(5, { seed: 2 }), lost, own]), [`${tooLarge} ${other}`])
      // The program gave the prompt its id, and may have sent it before.
      const told = { ...silent, promptId: "0a0b0c0d-0000-4000-8000-000000000001" }
      const before = `ComfyUI may have it from an earlier try. ${lookFirst}`
      assert.deepStrictEqual(broken("ComfyUnreachable", undefined, told), [
        `It most likely did not start. ComfyUI did not answer. ${before}`
      ])
      assert.deepStrictEqual(broken("ErrorStatus", 503, told), [
        `It most likely did not start. ComfyUI had an error of its own (503). ${before}`
      ])
      assert.deepStrictEqual(broken("PlatformError", undefined, told), [
        `It most likely did not start. Something went wrong on the way to ComfyUI. ${before}`
      ])
      // It had answered when the run started.
      assert.deepStrictEqual(broken("ComfyUnreachable"), [
        `It lost the connection to ComfyUI. ComfyUI did not answer, so the run may have finished, or may still be going on. ${lookFirst}`
      ])
      assert.deepStrictEqual(broken("ErrorStatus", 401), ["It most likely did not start. ComfyUI wants a login (401)."])
      assert.deepStrictEqual(broken("PlatformError"), [
        "It most likely did not start. Something went wrong on the way to ComfyUI."
      ])
      assert.deepStrictEqual(broken("ComfyUnreachable", undefined, { queued: 200 }), [
        `It lost the connection to ComfyUI. ComfyUI did not answer, so the run may have finished, or may still be going on. ${lookFirst}`
      ])
      assert.deepStrictEqual(broken("ErrorStatus", 502, { queued: 200 }), [
        `It lost the connection to ComfyUI. A server in front of ComfyUI got no answer from it (502), so the run may have finished, or may still be going on. ${lookFirst}`
      ])
      // It was never told that it is queued, but it can be.
      assert.deepStrictEqual(broken("ErrorStatus", 504), [
        `It lost the connection to ComfyUI. A server in front of ComfyUI got no answer from it (504), so the run may have finished, or may still be going on. ${lookFirst}`
      ])
      assert.deepStrictEqual(broken("PromptNotFound", undefined, { queued: 200, running: 210 }), [
        `It lost the connection to ComfyUI. ComfyUI no longer knows it, so it may have finished, or ComfyUI was restarted. ${lookFirst}`
      ])
      assert.deepStrictEqual(broken("RpcClientError", undefined, { queued: 200 }), [
        `It lost the connection to ComfyUI. Something went wrong on the way to ComfyUI, so the run may have finished, or may still be going on. ${lookFirst}`
      ])
      assert.deepStrictEqual(broken("PromptNotFound", undefined, { queued: 200 }), [
        `It disappeared from ComfyUI. Someone may have taken it out of the queue, or ComfyUI was restarted, or it finished before that. ${lookFirst}`
      ])
      assert.deepStrictEqual(broken("InvalidAnswer", 200), [
        `It lost the connection to ComfyUI. What ComfyUI answered could not be read, so the run may have finished, or may still be going on. ${lookFirst}`
      ])
    })
  )
})

const instead = (input: string, own: Schema.Json, other: Schema.Json, classType = "SomeNode") =>
  RunWords.instead({ _tag: "Inputs", nodes: [{ node: "1", classType }], inputs: [{ input, own, other }] })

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
          ["checkpoint flux-3-dev instead of ink", "checkpoint flux-3-dev", "checkpoint ink"],
          ["without the upscaler", "without the upscaler", "with the upscaler"],
          ["10 steps instead of 28", "10 steps", "28 steps"],
          ["DPM++ 2M instead of Euler", "DPM++ 2M", "Euler"],
          ["1536 \u{d7} 1024 instead of 1152 \u{d7} 768", "1536 \u{d7} 1024", "1152 \u{d7} 768"],
          ["another prompt", "another prompt", "another prompt"]
        ]
      )
      assert.strictEqual(
        RunWords.fix({ _tag: "Change", changes: [first, ...others], patch: {}, because: odd.id }),
        "at 1152 \u{d7} 768, with checkpoint ink, 28 steps, Euler and another prompt, and with the upscaler"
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
      assert.deepStrictEqual(having(["~aaaaaaaaaaaa"], ["~bbbbbbbbbbbb"]), ["a node of your own", "a node of your own"])
    })
  )

  it.effect("shows small numbers and rows of a list, and hides what the record hides", () =>
    Effect.sync(() => {
      assert.strictEqual(instead("lora_1", row(1), row(0.8)), "the LoRA ink at 1 instead of ink at 0.8")
      assert.strictEqual(instead("learning_rate", 0.0005, 0.0001), "learning rate 0.0005 instead of 0.0001")
      assert.strictEqual(instead("denoise", 0.30000000000000004, 1, "KSampler"), "denoise 0.3 instead of 1")
      assert.strictEqual(instead("image", "~aaaaaaaaaaaa", "~bbbbbbbbbbbb"), "another image")
    })
  )

  it.effect("speaks of a LoRA that only one run has on as of a node", () =>
    Effect.sync(() => {
      const off = { ...row(1), on: false }
      const none = "~aaaaaaaaaaaa"
      assert.deepStrictEqual(
        [
          instead("lora_1", row(1), off),
          instead("lora_1", off, row(1)),
          instead("lora_1", row(1), none),
          instead("lora_name", "ink.safetensors", none),
          instead("lora_name", none, "ink.safetensors")
        ],
        ["with the LoRA ink", "without the LoRA ink", "with the LoRA ink", "with the LoRA ink", "without the LoRA ink"]
      )
    })
  )

  it.effect("names the node that has a setting which every sampler has, and what a model is for", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(
        [
          instead("denoise", 0.5, 0.4, "FaceDetailer"),
          instead("steps", 20, 8, "BasicScheduler"),
          instead("guidance", 3.5, 4, "FluxGuidance"),
          instead("clip_name", "h.safetensors", "g.safetensors", "CLIPVisionLoader"),
          instead("clip_name", "h.safetensors", "g.safetensors", "CLIPLoader"),
          instead("model_name", "h.safetensors", "g.safetensors", "SomeLoader")
        ],
        [
          "denoise 0.5 instead of 0.4 in FaceDetailer",
          "20 steps instead of 8",
          "Flux guidance 3.5 instead of 4",
          "CLIP vision model h instead of g",
          "text encoder h instead of g",
          "model h instead of g"
        ]
      )
    })
  )

  it.effect("shows in full what would look the same", () =>
    Effect.sync(() => {
      assert.strictEqual(
        instead("ckpt_name", "photos/ink.safetensors", "ink.safetensors"),
        "checkpoint photos/ink.safetensors instead of ink.safetensors"
      )
      assert.strictEqual(instead("cfg", 3.0004, 3.0001, "KSampler"), "guidance 3.0004 instead of 3.0001")
    })
  )

  it.effect("says that there is none of what is empty", () =>
    Effect.sync(() => {
      assert.strictEqual(instead("text", "", "~aaaaaaaaaaaa"), "no prompt")
      assert.strictEqual(instead("text", "~aaaaaaaaaaaa", ""), "another prompt")
      assert.strictEqual(instead("ckpt_name", "", "ink.safetensors"), "no checkpoint instead of ink")
    })
  )

  it.effect("names a source that several nodes have instead only once", () =>
    Effect.sync(() => {
      const own = plainWith({ "11": enlarge("8"), "12": sharpen("11"), ...changed("9", { images: ["12", 0] }) })
      const other = plainWith({ "11": enlarge("12"), "12": sharpen("8"), ...changed("9", { images: ["11", 0] }) })
      assert.deepStrictEqual(said([run(10, other), run(20, own, outOfMemory("12", "ImageSharpen"))]), [
        "It ran out of memory. It happened in ImageSharpen, once the picture itself was made. The most similar run that worked was made with the image from another node, which may be the reason.",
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
        "took 15 seconds instead of the usual 9",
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
        Option.some("Loading the model took 16 seconds instead of the usual 3.")
      )
    })
  )

  it.effect("for what it had to do more", () =>
    Effect.sync(() => {
      const steps = { steps: 60 }
      assert.deepStrictEqual(slow(run(30, { ...steps, upscale: false }, took(steps))), [
        "took 17 seconds instead of the usual 9",
        "It had more to do: it was made with 60 steps instead of 28."
      ])
      // Of more than three it names those that come first. Here it leaves out that there were two pictures.
      const more = plainWith(changed("5", { ...large, batch_size: 2 }), { ...steps, sampler: "dpmpp_2s_ancestral" })
      assert.strictEqual(
        slow(run(30, more, took({ ...steps, stepMs: 900 })))[1],
        "It had more to do: it was made at 1536 \u{d7} 1024 instead of 1152 \u{d7} 768, and with 60 steps instead of 28 and DPM++ 2S ancestral instead of Euler, among other things."
      )
      const larger = run(30, { ...steps, ...large, upscale: false }, took({ ...steps, loading: 9000, stepMs: 500 }))
      assert.deepStrictEqual(slow(larger), [
        "took 41 seconds instead of the usual 9",
        "It had more to do: it was made at 1536 \u{d7} 1024 instead of 1152 \u{d7} 768 and with 60 steps instead of 28. Loading the model took 9 seconds."
      ])
    })
  )

  it.effect("for what it did with nodes of its own", () =>
    Effect.sync(() => {
      assert.strictEqual(
        slow(run(30, pictured, timed({ "3": sampled(28, 1250), "8": 500 })))[1],
        "The sampler took 35 seconds instead of the usual 7, maybe because it was made with LoadImage and VAEEncode instead of EmptyLatentImage, and with the LoRA gold."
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
        "It had more to do: it was made with LatentUpscaleBy and an extra sampler."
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
        "took 17 seconds instead of the usual 9",
        "The text encoder had to run again, which took 9 seconds: it was made with another prompt."
      ])
    })
  )

  it.effect("for nothing that shows in its settings", () =>
    Effect.sync(() => {
      assert.deepStrictEqual(slow(run(30, { upscale: false }, took({ stepMs: 5000 }))), [
        "took 2 minutes instead of the usual 9 seconds",
        "Each step of the sampler took 20 times as long as it should, so something else most likely used the GPU or its memory."
      ])
      const { nodes = {} } = took()
      assert.deepStrictEqual(slow(run(30, { upscale: false }, timed({ ...nodes, "8": 10_000 }))), [
        "took 19 seconds instead of the usual 9",
        "The decoder took 10 seconds instead of the usual 1, and the other runs don't show why."
      ])
      // How often this sampler asks the model is not known.
      const other = run(30, { upscale: false, sampler: "res_5s" }, took({ stepMs: 1250 }))
      assert.deepStrictEqual(slow(other), [
        "took 37 seconds instead of the usual 9",
        "The sampler took 35 seconds instead of the usual 7, maybe because it was made with Res 5S instead of Euler."
      ])
      assert.strictEqual(RunWords.whySlow({ reasons: [] }), "The other runs don't show why.")
    })
  )

  it.effect("tells two times apart that round to the same", () =>
    Effect.sync(() => {
      assert.strictEqual(RunWords.took({ ms: 135_100, usual: 90_000 }), "took 135 seconds instead of the usual 90")
      assert.strictEqual(RunWords.took({ ms: 5_460_000, usual: 5_420_000 }), "took 91 minutes instead of the usual 90")
    })
  )
})
