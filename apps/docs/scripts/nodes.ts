/** Writes `samples/nodes.ts`: the classes that the samples and guides use, as ComfyUI has them. Run it after you use one more. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, String } from "effect"
import { NodeCodegen } from "effect-comfy/graph"
import { nodeSpecs } from "./specs.ts"

const classes = String.split(
  "CheckpointLoaderSimple CLIPTextEncode EmptyLatentImage EmptySD3LatentImage KSampler VAEDecode VAEEncode SaveImage PreviewImage LoadImage LoraLoader ControlNetLoader ControlNetApplyAdvanced ImageScaleBy ImageScaleToTotalPixels ImageUpscaleWithModel UpscaleModelLoader UNETLoader DualCLIPLoader CLIPLoader VAELoader EmptyFlux2LatentImage Flux3LayoutPrompt MOSSImageLayoutPrompt BuildJsonPromptIdeogram ConvertDictionaryToString CreateBoundingBoxes PrimitiveStringMultiline Canny",
  " "
)

NodeRuntime.runMain(
  Effect.gen(function* () {
    const { specs, version } = yield* nodeSpecs
    yield* NodeCodegen.sync("samples/nodes.ts", yield* NodeCodegen.selectClasses(specs, classes), { comfyui: version })
  }).pipe(Effect.provide(NodeServices.layer))
)
