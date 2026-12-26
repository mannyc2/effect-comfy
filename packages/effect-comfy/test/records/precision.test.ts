/** How much of a model a file or an option says that it keeps, and which of two models is the smaller one. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option } from "effect"
import {
  isNoMore,
  isSameModel,
  isSmallerByName,
  type Kept,
  keptAs,
  keptIn,
  type Weight
} from "../../src/records/internal/precision.ts"

const shown = ({ bits, extra }: Kept): string => (extra === "" ? `${bits}` : `${bits} ${extra}`)

type Pair = readonly [own: string, other: string]

const weight = (file: string): Weight => ({ file, kept: keptIn(file) })

/** What is said of each pair, and of the same with its files the other way round. */
const bothWays = (pairs: ReadonlyArray<Pair>, isIt: (own: string, other: string) => boolean) =>
  Array.map(pairs, ([own, other]) => [isIt(own, other), isIt(other, own)])

layer(Layer.empty)("how much a model keeps of each number", (it) => {
  it.effect("is in the name of its file, or in that of a folder", () =>
    Effect.sync(() => {
      const files: ReadonlyArray<Pair> = [
        ["flux1-dev-fp8.safetensors", "8"],
        ["wan2.2_t2v_high_noise_14B_fp8_e4m3fn_scaled.safetensors", "8 scaled"],
        ["wan2.2_i2v_fp8_e5m2_scaled_KJ.safetensors", "8 scaled"],
        ["qwen_image_fp8mixed.safetensors", "8 mixed"],
        ["qwen_image_fp8_mixed.safetensors", "8 mixed"],
        ["flux1-dev-bnb-nf4.safetensors", "4"],
        ["ltx-2_nvfp4_awq.safetensors", "4 nv_awq"],
        ["flux1-dev-Q4_K_S.gguf", "4 q_k_s"],
        ["Qwen-Image.IQ3_XXS.gguf", "3 iq_xxs"],
        ["flux1-dev-F16.gguf", "16"],
        ["svdq-int4_r32-flux.1-dev.safetensors", "4 r32"],
        ["gemma_int8_convrot.safetensors", "8 convrot"],
        ["Florence-2-8bit.safetensors", "8"],
        ["sdxl/fp8/ink.safetensors", "8"],
        ["fp8/ink-fp32.safetensors", "32"]
      ]
      assert.deepStrictEqual(
        Array.map(files, ([file]) => [file, shown(keptIn(file))]),
        files
      )
    })
  )

  it.effect("is what most files keep when no name says it", () =>
    Effect.sync(() => {
      const files = ["sd_xl_base_1.0.safetensors", "qwen_3_4b.safetensors", "dc-ae-f32c32.safetensors", undefined]
      assert.deepStrictEqual(
        Array.map(files, (file) => keptIn(file)),
        Array.replicate({ bits: 16, extra: "", isTold: false }, 4)
      )
    })
  )

  it.effect("can be said by an option, but by none that the record hides", () =>
    Effect.sync(() => {
      const options = ["fp8_e4m3fn_fast", "bnb_4bit", "int8", "bf16", "default", "disabled", "~4bf16a01b2c3"]
      assert.deepStrictEqual(
        Array.map(options, (option) => Option.getOrUndefined(Option.map(keptAs(option), (kept) => shown(kept)))),
        ["8", "4", "8", "16", undefined, undefined, undefined]
      )
    })
  )

  it.effect("is surely no more with fewer bits, with nothing on top of them, or with a lower grade of a kind", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<Pair> = [
        ["ink-fp8.safetensors", "ink.safetensors"],
        ["ink-fp8.safetensors", "ink-fp8_scaled.safetensors"],
        ["ink-fp8.safetensors", "ink-Q8_0.gguf"],
        ["ink-Q4_K_S.gguf", "ink-Q4_K_M.gguf"],
        ["ink-Q5_0.gguf", "ink-Q5_1.gguf"]
      ]
      assert.deepStrictEqual(
        bothWays(pairs, (own, other) => isNoMore(keptIn(own), keptIn(other))),
        Array.replicate([true, false], 5)
      )
      // These are not grades of one kind.
      const kinds: ReadonlyArray<Pair> = [
        ["ink-Q4_K_S.gguf", "ink-Q4_0.gguf"],
        ["ink-IQ4_XS.gguf", "ink-Q4_K_S.gguf"]
      ]
      assert.deepStrictEqual(
        bothWays(kinds, (own, other) => isNoMore(keptIn(own), keptIn(other))),
        Array.replicate([false, false], 2)
      )
    })
  )
})

layer(Layer.empty)("two files", (it) => {
  it.effect("are the same model when only that tells their names apart", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<Pair> = [
        ["flux1-dev.safetensors", "gguf/Flux1_dev-Q4_K_S.gguf"],
        ["t5xxl_fp16.safetensors", "t5xxl_fp8_e4m3fn_scaled.safetensors"],
        ["flux/transformer/fp8/model.safetensors", "flux/transformer/model.safetensors"]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => isSameModel(own, other)),
        [true, true, true]
      )
    })
  )

  it.effect("are not when a name says something else, or a folder when the name says nothing", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<Pair> = [
        ["flux1-dev.safetensors", "flux1-schnell-fp8.safetensors"],
        ["qwen_2.5_vl_7b/model.safetensors", "qwen_3_vl_4b/model.safetensors"],
        ["Union-Pro\\diffusion_pytorch_model.safetensors", "Upscaler\\diffusion_pytorch_model.safetensors"],
        ["wan/14B/t2v.safetensors", "wan/5B/t2v.safetensors"]
      ]
      assert.deepStrictEqual(
        Array.map(pairs, ([own, other]) => isSameModel(own, other)),
        [false, false, false, false]
      )
    })
  )
})

const isSmaller = (own: string, other: string): boolean => isSmallerByName(weight(own), weight(other))

layer(Layer.empty)("another model", (it) => {
  it.effect("is the smaller one when the names say so", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<Pair> = [
        ["wan2.1_t2v_1.3B_fp16.safetensors", "wan2.1_t2v_14B_fp16.safetensors"],
        ["qwen_3_06b.safetensors", "qwen_3_4b.safetensors"],
        ["wan2.2_ti2v_5B_fp16.safetensors", "wan2.2_t2v_A14B_fp8.safetensors"],
        // The other has a third of the numbers, each four times as long.
        ["wan2.2_t2v_A14B_Q4_K_S.gguf", "wan2.2_ti2v_5B_fp16.safetensors"],
        ["krea-nf4.safetensors", "flux1-dev-fp8.safetensors"],
        ["v1-5-pruned.safetensors", "v1-5-inpainting.safetensors"],
        ["depth-small/diffusion_pytorch_model.safetensors", "union/diffusion_pytorch_model.safetensors"]
      ]
      assert.deepStrictEqual(
        bothWays(pairs, (own, other) => isSmaller(own, other)),
        Array.replicate([true, false], 7)
      )
    })
  )

  it.effect("can be either when only one of the names says something, both do or a folder does", () =>
    Effect.sync(() => {
      const pairs: ReadonlyArray<Pair> = [
        ["krea-fp8.safetensors", "flux1-dev.safetensors"],
        ["krea-mini.safetensors", "flux1-lite.safetensors"],
        ["pruned/krea.safetensors", "flux1-dev.safetensors"]
      ]
      assert.deepStrictEqual(
        bothWays(pairs, (own, other) => isSmaller(own, other)),
        Array.replicate([false, false], 3)
      )
    })
  )
})
