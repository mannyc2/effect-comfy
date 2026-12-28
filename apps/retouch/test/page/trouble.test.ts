import { assert, describe, it } from "@effect/vitest"
import { ComfyError, ComfySchema } from "effect-comfy"
import { troubleOf } from "../../src/page/trouble.ts"

const failed = (message: string, exceptionType = "torch.OutOfMemoryError") =>
  troubleOf(
    new ComfyError.RunFailed({
      promptId: ComfySchema.PromptId.make("5d1c2f5e-0000-4000-8000-000000000000"),
      nodeId: "7",
      classType: "VAEEncode",
      exceptionType,
      message
    })
  )

describe("troubleOf, for a run that got no memory", () => {
  it("asks for a smaller part when the card is full", () => {
    const { help, what } = failed(
      "CUDA out of memory. Tried to allocate 2.00 GiB. GPU 0 has a total capacity of 23.52 GiB of which 512.00 MiB is free."
    )
    assert.strictEqual(what, "The graphics card ran out of memory")
    assert.include(help, "smaller part")
  })

  it("doesn't blame a card that has plenty free", () => {
    // As ComfyUI 0.48 said it on a computer that was short of memory itself.
    const { help, what } = failed(
      `Allocation on device 0 would exceed allowed memory. (out of memory)
Currently allocated     : 0 bytes
Requested               : 2.00 MiB
Device limit            : 23.52 GiB
Free (according to CUDA): 22.66 GiB`
    )
    assert.strictEqual(what, "ComfyUI got no memory from the graphics card, though 22 GB of it is free")
    assert.notInclude(help, "smaller part")
  })

  it("names the computer when that ran out", () => {
    assert.strictEqual(failed("", "MemoryError").what, "The computer ran out of memory")
  })
})
