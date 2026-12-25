import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { sizeOf, sizesIn } from "../../scripts/collection/sizes.ts"
import { summaryOf } from "../../scripts/collection/sources.ts"

const model = (file: string) => ({ file, folder: "diffusion_models" })

describe("sizesIn", () => {
  const sizes = sizesIn(
    "- [flux1-dev.safetensors](https://huggingface.co/a/flux1-dev.safetensors) (22.2 GB)\n" +
      "- [ae.safetensors](https://huggingface.co/a/ae.safetensors) - 320 MB\n" +
      "- [without.safetensors](https://huggingface.co/a/without.safetensors)"
  )

  it("reads what the notes say of the size of a file", () => {
    assert.deepStrictEqual(sizes, { "flux1-dev.safetensors": 22.2 * 2 ** 30, "ae.safetensors": 320 * 2 ** 20 })
  })

  it("adds them up only when each of them is known", () => {
    assert.deepStrictEqual(sizeOf([model("FLUX/ae.safetensors")], sizes), Option.some(320 * 2 ** 20))
    assert.deepStrictEqual(sizeOf([model("ae.safetensors"), model("without.safetensors")], sizes), Option.none())
  })
})

describe("summaryOf", () => {
  it("is the first sentence, which a number with a point in it doesn't end", () => {
    assert.strictEqual(
      summaryOf("Generate videos from text with Wan 2.2, at 720p. It needs 24 GB."),
      "Generate videos from text with Wan 2.2, at 720p."
    )
  })

  it("goes on where the first sentence says next to nothing, or only what to give it", () => {
    assert.strictEqual(
      summaryOf("Upload a picture. It comes back larger. Quickly."),
      "Upload a picture. It comes back larger."
    )
    assert.strictEqual(summaryOf("Text to image."), "Text to image.")
  })
})
