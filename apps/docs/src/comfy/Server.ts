/** A ComfyUI of someone who reads this, as far as a page has to know it. */
import { Array, Option, Order, Schema, String } from "effect"
import type { ComfySchema } from "effect-comfy"
import { type Gpu, GpuId, gpuOf, gpus } from "../data/Gpus.ts"

export const Server = Schema.Struct({
  /** Without a slash at the end. */
  address: Schema.String,
  version: Schema.NullOr(Schema.String),
  /** What it runs on, such as `RTX 4090`. */
  card: Schema.String,
  /** In GB. */
  memory: Schema.Finite,
  /** The card of the site's own that is most like it. Estimates go by that one. */
  like: GpuId
})
export type Server = typeof Server.Type

const gibibyte = 1024 ** 3

/** What is around the name of a card, from the outside in. */
const around = [
  /^(CUDA )?[a-z]+:\d+:? /i,
  / : \S*$/,
  /^(NVIDIA|AMD|Intel\(R\)) /,
  /^(GeForce|Radeon) /,
  / (Generation|GPU|Graphics)$/
]

/**
 * The name of a card, out of how ComfyUI writes a device:
 * `cuda:0 NVIDIA GeForce RTX 4090 : cudaMallocAsync`, `mps` or `cpu`.
 */
export const cardOf = (device: string): string => {
  const name = Array.reduce(around, device, (left, each) => String.replace(left, each, ""))
  return name === "mps" ? "Mac" : name === "cpu" ? "computer" : name
}

const longestFirst = Array.sortWith(gpus, ({ name }) => -String.length(name), Order.Number)

/** One that it is called after, or else one with about as much memory. Of two, the slower one. */
export const likeOf = (card: string, memory: number): GpuId => {
  const far = ({ memory: other }: Gpu): number => Math.abs(other - memory)
  const nearest = Array.min(
    gpus,
    Order.combine(
      Order.mapInput(Order.Number, (each) => far(each)),
      Order.mapInput(Order.Number, ({ speed }: Gpu) => speed)
    )
  )
  return card === "Mac"
    ? "m3-max"
    : Option.getOrElse(
        Array.findFirst(longestFirst, ({ name }) => String.includes(card, name)),
        () => nearest
      ).id
}

export const serverOf = (
  address: string,
  { devices, system }: Pick<ComfySchema.SystemStats, "devices" | "system">
): Server => {
  const device = Array.head(devices)
  const card = cardOf(Option.match(device, { onNone: () => "cpu", onSome: ({ name }) => name }))
  const memory = Option.match(device, {
    onNone: () => 0,
    onSome: ({ vram_total: total }) => Math.round(total / gibibyte)
  })
  return { address, version: system.comfyui_version ?? null, card, memory, like: likeOf(card, memory) }
}

/** What pages reckon with, for a run there. */
export const gpuIn = ({ card, like, memory }: Server): Gpu => ({
  ...gpuOf(like),
  name: card,
  called: `your ${card}`,
  memory
})
