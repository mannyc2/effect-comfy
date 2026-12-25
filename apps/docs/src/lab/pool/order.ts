/** What the program asks for, and the servers that make it. */
import { Array, Option, Record, String } from "effect"
import { prompts } from "../../../samples/draw.ts"
import { all } from "../../program/pictures.ts"

/** What people call the checkpoints. */
const names: Readonly<Record<string, string>> = {
  "flux1-dev-fp8.safetensors": "FLUX.1",
  "sd3.5_large_fp8_scaled.safetensors": "SD 3.5",
  "v1-5-pruned-emaonly-fp16.safetensors": "SD 1.5"
}

export interface Order {
  readonly text: string
  /** The checkpoint that makes it, and what people call that. */
  readonly file: string
  readonly model: string
  /** One word for what is on the picture, which its file is called by too. */
  readonly word: string
}
export const orders: ReadonlyArray<Order> = Array.map(prompts, ({ model: file, text }) => {
  const picture = Option.getOrThrow(Array.findFirst(all, ({ prompt }) => prompt === text))
  return {
    text,
    file,
    model: Option.getOrElse(Record.get(names, file), () => String.replace(file, ".safetensors", "")),
    word: picture.name
  }
})

export interface Machine {
  readonly name: string
  /** How long it takes, next to the fastest. */
  readonly slow: number
}
export const machines: ReadonlyArray<Machine> = [
  { name: "gpu-0", slow: 1 },
  { name: "gpu-1", slow: 1.5 },
  { name: "gpu-2", slow: 1.5 }
]

/** What the fastest of them takes, in milliseconds. No one has measured these. */
export const pace = { loads: 1200, step: 42, saves: 60 }
