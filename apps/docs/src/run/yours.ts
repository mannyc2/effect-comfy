/** Runs workflows on a ComfyUI that someone connected. */
import { Effect, Layer, Stream } from "effect"
import { ComfyClient } from "effect-comfy"
import { Comfys } from "../comfy/Comfys.ts"
import { follow, Pictures } from "./follow.ts"
import type { Plan } from "./Heard.ts"

/** Gives what runs a plan at an address. */
export const start = Effect.gen(function* () {
  const comfys = yield* Comfys
  const pictures = yield* Layer.build(Pictures.layer)
  return ({ workflow }: Plan, at: string) =>
    Stream.unwrap(
      Effect.map(ComfyClient.ComfyClient, (comfy) => follow(comfy, workflow, { by: "model", isTimed: true }))
    ).pipe(Stream.provide(comfys.get(at)), Stream.provideContext(pictures))
})
