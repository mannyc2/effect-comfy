import { NodeSocket } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Option, Record, Stream } from "effect"
import { FetchHttpClient } from "effect/http"
import { ComfyConnection, ComfySchema } from "../../src/index.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolAffinity,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import type { ApiWorkflow } from "../../src/workflow/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const node = (classType: string, inputs: Record<string, unknown>) => ({ class_type: classType, inputs })

// A Flux workflow: a GGUF UNet, its two text encoders, a VAE, a LoRA, a
// ControlNet and an upscaler.
const inkLora = node("LoraLoaderModelOnly", { model: ["1", 0], lora_name: "ink.safetensors", strength_model: 1 })
const controlNet = node("ControlNetLoader", { control_net_name: "canny.safetensors" })
const upscaler = node("UpscaleModelLoader", { model_name: "4x-UltraSharp.pth" })
const save = node("SaveImage", { images: ["4", 0], filename_prefix: "flux" })
const flux: ApiWorkflow.ApiWorkflow = {
  "1": node("UnetLoaderGGUF", { unet_name: "flux1-dev-Q8_0.gguf" }),
  "2": node("DualCLIPLoader", { clip_name1: "clip_l.safetensors", clip_name2: "t5xxl_fp16.safetensors", type: "flux" }),
  "3": node("VAELoader", { vae_name: "ae.safetensors" }),
  "4": inkLora,
  "5": controlNet,
  "6": upscaler,
  "7": save
}

const keyOf = (workflow: ApiWorkflow.ApiWorkflow, options?: PoolAffinity.Options) =>
  PoolAffinity.workflowKey(workflow).pipe(Effect.provideService(PoolAffinity.PoolAffinity, PoolAffinity.make(options)))

const someKey = (...parts: ReadonlyArray<string>) => Option.some(Array.join(parts, "|"))

describe("PoolAffinity.workflowKey", () => {
  it.effect("keys on the diffusion model and its encoders by default, whatever else the workflow loads", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(
        yield* PoolAffinity.workflowKey(flux),
        someKey("encoder:clip_l.safetensors", "encoder:t5xxl_fp16.safetensors", "model:flux1-dev-Q8_0.gguf")
      )
      const otherAdapters = {
        ...flux,
        "4": node("LoraLoaderModelOnly", { model: ["1", 0], lora_name: "watercolor.safetensors", strength_model: 1 }),
        "8": node("LoraLoaderModelOnly", { model: ["4", 0], lora_name: "detail.safetensors", strength_model: 1 })
      }
      const otherVae = { ...flux, "3": node("VAELoader", { vae_name: "ae-fp8.safetensors" }) }
      for (const changed of [otherAdapters, otherVae]) {
        assert.deepStrictEqual(yield* PoolAffinity.workflowKey(changed), yield* PoolAffinity.workflowKey(flux))
      }
    })
  )

  it.effect("puts each tier's files in the key when asked", () =>
    Effect.gen(function* () {
      const everyTier = yield* keyOf(flux, { tiers: ["model", "encoder", "vae", "processor", "adapter"] })
      assert.deepStrictEqual(
        everyTier,
        someKey(
          "adapter:canny.safetensors",
          "adapter:ink.safetensors",
          "encoder:clip_l.safetensors",
          "encoder:t5xxl_fp16.safetensors",
          "model:flux1-dev-Q8_0.gguf",
          "processor:4x-UltraSharp.pth",
          "vae:ae.safetensors"
        )
      )
      assert.deepStrictEqual(yield* keyOf(flux, { tiers: ["vae"] }), someKey("vae:ae.safetensors"))
      assert.deepStrictEqual(
        yield* keyOf(flux, { tiers: ["adapter"] }),
        someKey("adapter:canny.safetensors", "adapter:ink.safetensors")
      )
      assert.deepStrictEqual(yield* keyOf(flux, { tiers: ["processor"] }), someKey("processor:4x-UltraSharp.pth"))
    })
  )

  it.effect("keys a workflow without the tiers asked for on the heaviest tier it loads", () =>
    Effect.gen(function* () {
      const withoutModel = Record.remove(Record.remove(flux, "1"), "2")
      assert.deepStrictEqual(yield* PoolAffinity.workflowKey(withoutModel), someKey("vae:ae.safetensors"))
      const upscaleOnly = { "6": upscaler, "7": save }
      assert.deepStrictEqual(yield* PoolAffinity.workflowKey(upscaleOnly), someKey("processor:4x-UltraSharp.pth"))
      const adaptersOnly = { "4": inkLora, "5": controlNet }
      assert.deepStrictEqual(
        yield* PoolAffinity.workflowKey(adaptersOnly),
        someKey("adapter:canny.safetensors", "adapter:ink.safetensors")
      )
      // With no tier asked for, every workflow keys on its heaviest.
      assert.deepStrictEqual(yield* keyOf(flux, { tiers: [] }), someKey("model:flux1-dev-Q8_0.gguf"))
      assert.isTrue(Option.isNone(yield* PoolAffinity.workflowKey({ "7": save })))
    })
  )

  it.effect("reads each row of a DynamicGroup of LoRAs", () =>
    Effect.gen(function* () {
      const loras = {
        "1": node("CheckpointLoaderSimple", { ckpt_name: "sdxl.safetensors" }),
        "2": node("LoadLoraModel", {
          model: ["1", 0],
          "loras.0.lora_name": "ink.safetensors",
          "loras.0.strength": 1,
          "loras.1.lora_name": "detail.safetensors",
          "loras.1.strength": 0.5,
          // Not rows: ComfyUI writes a row's index without leading zeros.
          "loras.01.lora_name": "zero.safetensors",
          "loras.x.lora_name": "x.safetensors"
        })
      }
      assert.deepStrictEqual(
        yield* keyOf(loras, { tiers: ["adapter"] }),
        someKey("adapter:detail.safetensors", "adapter:ink.safetensors")
      )
      assert.deepStrictEqual(yield* PoolAffinity.workflowKey(loras), someKey("model:sdxl.safetensors"))
    })
  )

  it.effect("gives the same key for the same files, whatever node ids, order or loader classes load them", () =>
    Effect.gen(function* () {
      const simple = {
        "4": node("CheckpointLoaderSimple", { ckpt_name: "sdxl.safetensors" }),
        "9": node("CLIPLoader", { clip_name: "clip_g.safetensors", type: "sdxl" })
      }
      const other = {
        "12": node("CLIPLoader", { clip_name: "clip_g.safetensors", type: "stable_diffusion" }),
        "30": node("CheckpointLoader", { config_name: "v1-inference.yaml", ckpt_name: "sdxl.safetensors" }),
        "31": node("CheckpointLoaderSimple", { ckpt_name: "sdxl.safetensors" })
      }
      assert.deepStrictEqual(yield* PoolAffinity.workflowKey(simple), yield* PoolAffinity.workflowKey(other))
      assert.deepStrictEqual(
        yield* PoolAffinity.workflowKey(simple),
        someKey("encoder:clip_g.safetensors", "model:sdxl.safetensors")
      )
    })
  )

  it.effect("skips values that name no file: links, empty names, numbers, and nodes it cannot read", () =>
    Effect.gen(function* () {
      const workflow = {
        "1": node("CheckpointLoaderSimple", { ckpt_name: ["9", 0] }),
        "2": node("UNETLoader", { unet_name: "", weight_dtype: "default" }),
        "3": node("VAELoader", { vae_name: 3 }),
        "4": { inputs: { ckpt_name: "orphan.safetensors" } },
        "5": node("LoraLoader", { lora_name: "ink.safetensors" })
      }
      assert.deepStrictEqual(yield* PoolAffinity.workflowKey(workflow), someKey("adapter:ink.safetensors"))
    })
  )

  it.effect("knows a custom node's loaders, and lets a caller replace a built-in one", () =>
    Effect.gen(function* () {
      const custom = {
        "1": node("NunchakuFluxDiTLoader", { model_path: "svdq-int4-flux.1-dev" }),
        "2": node("CheckpointLoaderSimple", { ckpt_name: "sdxl.safetensors" })
      }
      assert.deepStrictEqual(yield* PoolAffinity.workflowKey(custom), someKey("model:sdxl.safetensors"))
      assert.deepStrictEqual(
        yield* keyOf(custom, {
          loaders: { NunchakuFluxDiTLoader: { model_path: "model" }, CheckpointLoaderSimple: {} }
        }),
        someKey("model:svdq-int4-flux.1-dev")
      )
      assert.deepStrictEqual(PoolAffinity.make({ loaders: { NunchakuFluxDiTLoader: { model_path: "model" } } }), {
        loaders: { ...PoolAffinity.builtinLoaders, NunchakuFluxDiTLoader: { model_path: "model" } },
        tiers: ["model", "encoder"]
      })
    })
  )
})

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

const ids = Array.map(["gpu-0", "gpu-1", "gpu-2"], (id) => PoolSchema.BackendId.make(id))

// A pool of three fake backends placing writes by `router`, with `affinity`
// provided to its handlers.
const threeBackendPool = (router: Layer.Layer<ComfyRouter.ComfyRouter>, affinity: Layer.Layer<never>) =>
  Effect.gen(function* () {
    const urls = yield* Effect.forEach(ids, (id) =>
      Effect.map(
        Layer.build(FakeComfy.layer.pipe(Layer.provide(nodeHttpServer))),
        (context) =>
          [id, { connection: { baseUrl: Context.get(context, ComfyConnection.ComfyConnection).baseUrl } }] as const
      )
    )
    const ctx = yield* Layer.build(
      ComfyPool.layerClient().pipe(
        Layer.provide(affinity),
        Layer.provideMerge(
          Layer.mergeAll(
            ComfyBackends.layer(Record.fromEntries(urls), { healthCheckInterval: false }),
            PromptDirectory.layerMemory(),
            router
          )
        )
      )
    )
    const pool = Context.get(ctx, ComfyPool.PoolClient)
    const directory = Context.get(ctx, PromptDirectory.PromptDirectory)
    const ownerOf = (promptId: ComfySchema.PromptId) =>
      Effect.map(directory.get(promptId), (owner) => Option.map(owner, (entry) => entry.backendId))
    return { pool, ownerOf }
  })

// An SDXL workflow with one LoRA.
const sdxlWith = (lora: string) => ({
  "1": node("CheckpointLoaderSimple", { ckpt_name: "sdxl.safetensors" }),
  "2": node("LoraLoader", { model: ["1", 0], clip: ["1", 1], lora_name: lora, strength_model: 1, strength_clip: 1 }),
  "3": node("SaveImage", { images: ["2", 0], filename_prefix: "sdxl" })
})

const loras = Array.map(Array.range(1, 6), (n) => `style-${n}.safetensors`)

layer(PlatformLayer, { buildPerTest: true })("PoolAffinity in a pool", (pooled) => {
  pooled.effect("keeps workflows that change only their LoRA on the backend holding their model", () =>
    Effect.gen(function* () {
      const consistent = ComfyRouter.layerConsistentHash({ maxLoadFactor: Number.POSITIVE_INFINITY })
      const placeAll = (affinity: Layer.Layer<never>) =>
        Effect.gen(function* () {
          const { ownerOf, pool } = yield* threeBackendPool(consistent, affinity)
          return yield* Effect.forEach(loras, (lora) =>
            Effect.flatMap(pool("QueuePrompt", { workflow: sdxlWith(lora) }), (queued) => ownerOf(queued.promptId))
          )
        })

      const byModel = yield* placeAll(Layer.empty)
      assert.lengthOf(Array.dedupe(Array.getSomes(byModel)), 1)
      assert.lengthOf(Array.getSomes(byModel), loras.length)

      // Keyed on LoRAs too, the same workflows spread over the pool.
      const byLora = yield* placeAll(PoolAffinity.layer({ tiers: ["model", "adapter"] }))
      assert.isAbove(Array.dedupe(Array.getSomes(byLora)).length, 1)
    }).pipe(Effect.scoped)
  )

  pooled.effect("gives a RunTemplate the key its Run gets, by the PoolAffinity provided to the pool", () =>
    Effect.gen(function* () {
      const keys: Array<readonly [procedure: string, key: Option.Option<string>]> = []
      // Ranks as listed, after noting the key the consistent hash router
      // would place the write by.
      const recording = Layer.succeed(
        ComfyRouter.ComfyRouter,
        ComfyRouter.ComfyRouter.of({
          usesAffinity: true,
          route: (request, candidates) =>
            Effect.gen(function* () {
              if (request.kind === "write") {
                const key =
                  request.affinityKey === undefined
                    ? request.workflow === undefined
                      ? Option.none<string>()
                      : yield* PoolAffinity.workflowKey(request.workflow)
                    : Option.some(request.affinityKey)
                keys.push([request.procedure, key])
              }
              const eligible = yield* ComfyRouter.filterEligible(request, candidates)
              return Array.map(eligible, (snapshot) => snapshot.id)
            })
        })
      )
      // A checkpoint counted as an encoder: a key no default gives.
      const { pool } = yield* threeBackendPool(
        recording,
        PoolAffinity.layer({ loaders: { CheckpointLoaderSimple: { ckpt_name: "encoder" } } })
      )
      const workflow = Samples.txt2img
      yield* Stream.runDrain(pool("Run", { workflow }))
      yield* Stream.runDrain(
        pool("RunTemplate", { source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }) })
      )
      assert.deepStrictEqual(keys, [
        ["Run", Option.some("encoder:v1-5-pruned-emaonly.safetensors")],
        ["RunTemplate", Option.some("encoder:v1-5-pruned-emaonly.safetensors")]
      ])
    }).pipe(Effect.scoped)
  )
})
