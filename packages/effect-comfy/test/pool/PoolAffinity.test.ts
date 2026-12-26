/** Which models of a workflow make the key that a router keeps it on one backend by. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Option } from "effect"
import { PoolAffinity } from "../../src/pool/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import { node } from "../templates.ts"

type Workflow = ApiWorkflow.ApiWorkflow

const checkpoint = (ckpt_name: unknown) => node("CheckpointLoaderSimple", { ckpt_name })
const lora = (lora_name: string) => node("LoraLoaderModelOnly", { model: ["model", 0], lora_name })

// A Flux workflow, with something of every tier.
const adapters = { lora: lora("ink.st"), control: node("ControlNetLoader", { control_net_name: "canny.st" }) }
const upscaler = { upscaler: node("UpscaleModelLoader", { model_name: "4x.pth" }) }
const vae = { vae: node("VAELoader", { vae_name: "ae.st" }) }
const encoders = { clip: node("DualCLIPLoader", { clip_name1: "clip_l.st", clip_name2: "t5.st", type: "flux" }) }
const flux: Workflow = {
  model: node("UnetLoaderGGUF", { unet_name: "flux.gguf" }),
  ...encoders,
  ...vae,
  ...upscaler,
  ...adapters,
  save: node("SaveImage", { images: ["vae", 0], filename_prefix: "flux" })
}
const ofFlux = ["encoder:clip_l.st", "encoder:t5.st", "model:flux.gguf"]

const custom = { model: node("NunchakuLoader", { path: "svdq.st" }), base: checkpoint("sdxl.st") }

describe("PoolAffinity.workflowKey", () => {
  it.effect.each<
    readonly [of: string, workflow: Workflow, key: ReadonlyArray<string>, options?: PoolAffinity.Options | undefined]
  >([
    ["the diffusion model and its encoders", flux, ofFlux],
    [
      "the same for another LoRA and VAE",
      { ...flux, lora: lora("oil.st"), vae: node("VAELoader", { vae_name: "fp8.st" }) },
      ofFlux
    ],
    [
      "the files of every tier asked for",
      flux,
      ["adapter:canny.st", "adapter:ink.st", ...ofFlux, "processor:4x.pth", "vae:ae.st"],
      { tiers: ["model", "encoder", "vae", "processor", "adapter"] }
    ],
    ["those of one tier", flux, ["vae:ae.st"], { tiers: ["vae"] }],

    ["the heaviest tier there is, a VAE", { ...vae, ...upscaler, ...adapters }, ["vae:ae.st"]],
    ["the heaviest tier there is, an upscaler", { ...adapters, ...upscaler }, ["processor:4x.pth"]],
    ["the heaviest tier there is, of adapters", adapters, ["adapter:canny.st", "adapter:ink.st"]],
    ["the heaviest tier when none is asked for", flux, ["model:flux.gguf"], { tiers: [] }],
    ["nothing without a model", { save: node("SaveImage", { filename_prefix: "x" }) }, []],

    [
      "each file once, whatever loads it, under whatever id",
      {
        "9": node("CheckpointLoader", { config_name: "v1.yaml", ckpt_name: "sdxl.st" }),
        "1": checkpoint("sdxl.st"),
        "3": node("CLIPLoader", { clip_name: "clip_g.st", type: "sdxl" })
      },
      ["encoder:clip_g.st", "model:sdxl.st"]
    ],
    [
      // ComfyUI writes the number of a row without leading zeros.
      "each row of a group of LoRAs",
      {
        loras: node("LoadLoraModel", {
          "loras.0.lora_name": "ink.st",
          "loras.0.strength": 1,
          "loras.10.lora_name": "oil.st",
          "loras.01.lora_name": "zero.st",
          "loras.x.lora_name": "x.st"
        })
      },
      ["adapter:ink.st", "adapter:oil.st"]
    ],
    [
      "no link, empty name, number or node without a class",
      {
        link: checkpoint(["9", 0]),
        empty: checkpoint(""),
        number: checkpoint(3),
        classless: { inputs: { ckpt_name: "orphan.st" } },
        lora: lora("ink.st")
      },
      ["adapter:ink.st"]
    ],

    ["no file of a loader it doesn't know", custom, ["model:sdxl.st"]],
    [
      "the files of a loader it is told of",
      custom,
      ["model:sdxl.st", "model:svdq.st"],
      { loaders: { NunchakuLoader: { path: "model" } } }
    ],
    [
      "what it is told of a loader it knows",
      custom,
      ["encoder:sdxl.st"],
      { loaders: { CheckpointLoaderSimple: { ckpt_name: "encoder" } } }
    ]
  ])("is of %s", ([, workflow, key, options]) =>
    Effect.gen(function* () {
      const made = yield* Effect.provideService(
        PoolAffinity.workflowKey(workflow),
        PoolAffinity.PoolAffinity,
        PoolAffinity.make(options)
      )
      assert.strictEqual(
        Option.getOrElse(made, () => ""),
        Array.join(key, "|")
      )
    })
  )
})
