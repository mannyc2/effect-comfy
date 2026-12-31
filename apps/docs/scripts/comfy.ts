/** What is in the ComfyUI that the site's programs and commands call. All of it is made up but its classes. */
import { Array, Effect, FileSystem, Option, Path, Record, Schema, String } from "effect"
import { EditorWorkflow, type NodeSpec } from "effect-comfy/workflow"
import { Contents } from "../src/program/comfy.ts"
import { publishData } from "./files.ts"
import { nodeSpecs } from "./specs.ts"

const classes = String.split(
  "CheckpointLoaderSimple UNETLoader DualCLIPLoader CLIPLoader VAELoader LoraLoader ControlNetLoader ControlNetApplyAdvanced CLIPTextEncode EmptyLatentImage EmptySD3LatentImage EmptyFlux2LatentImage Flux3LayoutPrompt KSampler VAEDecode VAEEncode LoadImage SaveImage PreviewImage ImageScaleBy ImageScaleToTotalPixels UpscaleModelLoader ImageUpscaleWithModel Canny TextGenerateV2 PreviewAny",
  " "
)

const models = {
  checkpoints: ["dreamshaper_8.safetensors", "flux1-schnell-fp8.safetensors", "sd_xl_base_1.0.safetensors"],
  controlnet: ["controlnet-canny-sdxl-1.0.safetensors"],
  diffusion_models: [
    "flux1-dev.safetensors",
    "flux3-image-klein-int8-convrot.safetensors",
    "ideogram_4.6_int8_convrot.safetensors",
    "krea2_turbo_int8_convrot.safetensors"
  ],
  loras: ["ink-wash.safetensors", "paper-cut.safetensors"],
  text_encoders: ["clip_l.safetensors", "qwen3vl_4b_int8_convrot.safetensors", "t5xxl_fp8_e4m3fn.safetensors"],
  upscale_models: ["RealESRGAN_x4plus.pth"],
  vae: ["ae.safetensors", "flux2-vae.safetensors", "sdxl_vae.safetensors"]
} as const
const input = { "sail.webp": "/pictures/sail.webp" }

/** The inputs that take a file, and those there are. */
const lists: Record.ReadonlyRecord<string, ReadonlyArray<string>> = {
  ckpt_name: models.checkpoints,
  control_net_name: models.controlnet,
  unet_name: models.diffusion_models,
  clip_name: models.text_encoders,
  lora_name: models.loras,
  clip_name1: models.text_encoders,
  clip_name2: models.text_encoders,
  model_name: models.upscale_models,
  vae_name: models.vae,
  image: Record.keys(input)
}

// A node's `image` is a file's name in LoadImage, and a link in every other class.
const isPicture = Schema.is(Schema.TupleWithRest(Schema.Tuple([Schema.Literal("IMAGE")]), [Schema.Unknown]))
const readRaw = Schema.decodeUnknownOption(Schema.TupleWithRest(Schema.Tuple([Schema.Unknown]), [Schema.Unknown]))

/** An input as the recording has it, with the files that this ComfyUI has. */
const withFiles = (inputs: Record.ReadonlyRecord<string, unknown>): Record.ReadonlyRecord<string, unknown> =>
  Record.map(inputs, (raw, name) =>
    Option.match(isPicture(raw) ? Option.none() : Option.all([Record.get(lists, name), readRaw(raw)]), {
      onNone: () => raw,
      onSome: ([files, [type, ...rest]]) => (type === "COMBO" ? ["COMBO", { options: files }] : [files, ...rest])
    })
  )

const withLists = (definition: NodeSpec.NodeDefinition): NodeSpec.NodeDefinition => ({
  ...definition,
  input: { ...definition.input, required: withFiles(definition.input.required ?? {}) }
})

const readWorkflow = Schema.decodeEffect(Schema.fromJsonString(EditorWorkflow.EditorWorkflow))

const savedWorkflows = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const names = Array.filter(yield* fs.readDirectory("samples/saved", { recursive: true }), (name) =>
    String.endsWith(name, ".json")
  )
  const files = yield* Effect.forEach(names, (name) =>
    Effect.map(
      Effect.flatMap(fs.readFileString(path.join("samples/saved", name)), (text) => readWorkflow(text)),
      (workflow) => [name, workflow] as const
    )
  )
  return Record.fromEntries(files)
})

/** The files that programs find beside them, each at `/data/files/<name>`. */
const files = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  yield* fs.makeDirectory(".generated/public/data/files", { recursive: true })
  yield* fs.copy("samples/files", ".generated/public/data/files", { overwrite: true })
})

/** Writes it where programs find it, in the page and in the build. */
export const contents = Effect.gen(function* () {
  yield* files
  const { definitions } = yield* nodeSpecs
  const own = Array.getSomes(
    Array.map(classes, (name) => Option.map(Record.get(definitions, name), (each) => [name, withLists(each)] as const))
  )
  yield* publishData("comfy", Contents, {
    classes: Record.fromEntries(own),
    models,
    saved: yield* savedWorkflows,
    input
  })
})
