/** Calls recorded over the fake ComfyUI, then replayed without it: they give the program the same. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Equal, Formatter, Queue, Stream } from "effect"
import { Cassette, FakeComfy, Samples } from "../../../src/testing/index.ts"
import { node } from "../nodes.ts"
import { call, type Program, recorded, replayed } from "./calls.ts"

const { txt2img } = Samples
const photo = new Uint8Array([...FakeComfy.imageBytes, 0, 1, 2, 255])

const unplayed = Effect.flatMap(Cassette.Player, (player) => player.unplayed)

const endOf = ({ end }: Cassette.Call) =>
  Cassette.End.match(end, {
    Succeeded: () => "succeeded",
    Failed: () => "failed",
    Died: () => "died",
    Stopped: () => "stopped"
  })

describe("A replay gives", () => {
  it.effect.each<readonly [what: string, program: Program, ends: ReadonlyArray<string>]>([
    ["a value", call((comfy) => comfy("GetSystemStats")), ["succeeded"]],
    ["nothing, where ComfyUI answers nothing", call((comfy) => comfy("ClearQueue")), ["succeeded"]],
    [
      "nothing, for an answer discarded",
      call((comfy) => comfy("GetQueue", undefined, { discard: true })),
      ["succeeded"]
    ],
    [
      "bytes",
      call((comfy) =>
        Effect.flatMap(comfy("UploadImage", { image: photo, filename: "photo.png" }), (image) =>
          comfy("GetImage", image)
        )
      ),
      ["succeeded", "succeeded"]
    ],
    ["a failed request", call((comfy) => comfy("ListModels", { folder: "nope" })), ["failed"]],
    ["a refused prompt", call((comfy) => comfy("QueuePrompt", { workflow: { "1": node("BadNode") } })), ["failed"]],
    [
      "each of the answers to one call, in their order",
      call((comfy) =>
        Effect.all([comfy("GetQueue"), comfy("QueuePrompt", { workflow: { "1": node("Waits") } }), comfy("GetQueue")])
      ),
      ["succeeded", "succeeded", "succeeded"]
    ],
    ["a stream", call((comfy) => Stream.runCollect(comfy("Run", { workflow: txt2img }))), ["succeeded"]],
    [
      "a stream as a queue",
      call((comfy) =>
        Effect.scoped(
          Effect.flatMap(comfy("Run", { workflow: txt2img }, { asQueue: true }), (events) => Queue.collect(events))
        )
      ),
      ["succeeded"]
    ],
    [
      "a stream's elements, then its failure",
      call((comfy) => Stream.runCollect(Stream.result(comfy("Run", { workflow: { "1": node("Fails") } })))),
      ["failed"]
    ],
    [
      "the part of a stream that was read",
      call((comfy) => Stream.runCollect(Stream.take(comfy("Run", { workflow: txt2img }), 2))),
      ["stopped"]
    ]
  ])("%s", ([, program, ends]) =>
    Effect.gen(function* () {
      const [seen, calls] = yield* recorded(Effect.result(program))
      assert.deepStrictEqual(
        Array.map(calls, (each) => endOf(each)),
        ends
      )
      const [again, left] = yield* replayed(Effect.zip(Effect.result(program), unplayed), calls)
      // Not `deepStrictEqual`, which reads only the name and the message of an error.
      assert.isTrue(Equal.equals(again, seen), `${Formatter.format(again)} is not ${Formatter.format(seen)}`)
      assert.deepStrictEqual(left, [])
    })
  )
})
