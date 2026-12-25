/** Twelve pictures to make, each with one of three models, and how to make one. */
import { Effect, Predicate, Schedule } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "effect-comfy"
import { Graph } from "effect-comfy/graph"
import * as Nodes from "./nodes.ts"

export interface Prompt {
  readonly text: string
  /** The checkpoint that makes it. */
  readonly model: string
}

const flux = "flux1-dev-fp8.safetensors"
const sd35 = "sd3.5_large_fp8_scaled.safetensors"
const sd15 = "v1-5-pruned-emaonly-fp16.safetensors"

export const prompts: ReadonlyArray<Prompt> = [
  { text: "a lighthouse on a cliff in a storm, lightning, night", model: flux },
  { text: "a red sailboat on the sea at sunset", model: sd35 },
  { text: "a log cabin in the snow under the northern lights", model: sd15 },
  { text: "hot air balloons over a meadow at dawn", model: flux },
  { text: "a cactus in the desert under a crescent moon, dusk", model: sd15 },
  { text: "a pink cherry blossom by a lake in the morning mist", model: sd35 },
  { text: "a ringed planet over the mountains, starry night", model: sd35 },
  { text: "palm trees on an island at dusk, full moon", model: flux },
  { text: "a galaxy in a glass bottle on the beach, night", model: sd15 },
  { text: "an autumn forest by a river, fog", model: sd15 },
  { text: "a field of red flowers on a sunny day, clouds", model: sd35 },
  { text: "a rainbow over the mountains, rain", model: flux }
]

export const steps = 14

const workflowOf = ({ model: file, text }: Prompt) => {
  const [model, clip, vae] = Nodes.CheckpointLoaderSimple({ ckpt_name: file })
  const samples = Nodes.KSampler({
    model,
    seed: 7,
    steps,
    cfg: 6,
    sampler_name: "euler",
    scheduler: "normal",
    positive: Nodes.CLIPTextEncode({ text, clip }),
    negative: Nodes.CLIPTextEncode({ text: "", clip }),
    latent_image: Nodes.EmptyLatentImage({ width: 1024, height: 1024 })
  })
  return Graph.compile({ picture: Nodes.SaveImage({ images: Nodes.VAEDecode({ samples, vae }) }) }).workflow
}

const run = (prompt: Prompt, promptId: ComfySchema.PromptId) =>
  Effect.gen(function* () {
    const comfy = yield* ComfyClient.ComfyClient
    const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: workflowOf(prompt), promptId }))
    return yield* Effect.forEach(ComfySchema.imagesOf(outputs), (image) => comfy("GetImage", image))
  })
type Failure = Effect.Error<ReturnType<typeof run>>

/** A prompt keeps its id, so asking for it again never makes it twice. */
export const draw = (prompt: Prompt) =>
  Effect.gen(function* () {
    const promptId = yield* ComfySchema.randomPromptId
    return yield* Effect.retry(run(prompt, promptId), {
      while: (error: Failure) => Predicate.isTagged(error, "ComfyRequestError") && ComfyError.isTransient(error),
      schedule: Schedule.upTo(Schedule.spaced("500 millis"), { duration: "10 minutes" })
    })
  })
