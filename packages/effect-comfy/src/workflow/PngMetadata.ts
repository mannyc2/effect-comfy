/**
 * Reads the text ComfyUI stores in the PNG files it saves.
 *
 * ComfyUI's SaveImage writes two `tEXt` chunks: `prompt`, the workflow in the
 * API format that produced the image, and `workflow`, the same graph in the
 * editor's format. `prompt` is what `RunTemplate` takes, so a result can be
 * run again with other values without opening the editor.
 *
 * ComfyUI writes both as `json.dumps` output, which is ASCII, so only plain
 * `tEXt` chunks are read; compressed (`zTXt`) and international (`iTXt`)
 * chunks are skipped.
 *
 * @since 0.0.0
 */
import { Array, Bytes, Effect, Record, Schema } from "effect"
import { ApiWorkflow } from "./ApiWorkflow.ts"

/**
 * The bytes are not a PNG, a chunk runs past the end, or the PNG has no
 * workflow.
 *
 * @since 0.0.0
 * @category errors
 */
export class InvalidPng extends Schema.TaggedError<InvalidPng, { readonly brand: unique symbol }>()("InvalidPng", {
  message: Schema.String
}) {}

const signature = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])

// Chunk length and type before the data, CRC after it.
const HEADER = 8
const CRC = 4

const latin1 = new TextDecoder("latin1")

/**
 * Every `tEXt` chunk, keyword to text. A keyword that appears twice keeps its
 * first text.
 *
 * **Example** (Reading the text chunks of a saved image)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { PngMetadata } from "effect-comfy/workflow"
 *
 * const image = Samples.png(Samples.pngText("prompt", "{}"), Samples.pngText("workflow", '{"nodes":[]}'))
 *
 * Effect.runSync(PngMetadata.textChunks(image)) // => { prompt: "{}", workflow: '{"nodes":[]}' }
 * Effect.runSync(Effect.flip(PngMetadata.textChunks(new Uint8Array([71, 73, 70])))).message // => "This file is not a PNG"
 * ```
 *
 * @since 0.0.0
 * @category reading
 */
export const textChunks = Effect.fnUntraced(function* (
  bytes: Uint8Array
): Effect.fn.Return<Record<string, string>, InvalidPng> {
  if (!Bytes.Equivalence(bytes.subarray(0, signature.length), signature)) {
    return yield* new InvalidPng({ message: "This file is not a PNG" })
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const texts: Array<readonly [keyword: string, text: string]> = []
  let offset = signature.length
  while (offset + HEADER <= bytes.length) {
    const length = view.getUint32(offset)
    const type = latin1.decode(bytes.subarray(offset + 4, offset + HEADER))
    const start = offset + HEADER
    const end = start + length
    if (end + CRC > bytes.length) {
      return yield* new InvalidPng({ message: `The PNG's ${type} chunk runs past the end of the file` })
    }
    if (type === "IEND") {
      break
    }
    if (type === "tEXt") {
      const data = bytes.subarray(start, end)
      const separator = data.indexOf(0)
      if (separator > 0) {
        texts.push([latin1.decode(data.subarray(0, separator)), latin1.decode(data.subarray(separator + 1))])
      }
    }
    offset = end + CRC
  }
  // `Record.fromEntries` makes each keyword an own key, so `__proto__` or
  // `constructor` is read like any other.
  return Record.fromEntries(Array.dedupeWith(texts, ([a], [b]) => a === b))
})

const decodeWorkflow = Schema.decodeUnknownEffect(Schema.fromJsonString(ApiWorkflow))

/**
 * The API-format workflow in the `prompt` chunk of a PNG that ComfyUI saved.
 *
 * **Example** (Reading the workflow an image was made with)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { PngMetadata } from "effect-comfy/workflow"
 *
 * const image = Samples.png(Samples.pngText("prompt", '{"9":{"class_type":"SaveImage","inputs":{}}}'))
 *
 * Effect.runSync(PngMetadata.workflow(image)) // => { "9": { class_type: "SaveImage", inputs: {} } }
 * ```
 *
 * @since 0.0.0
 * @category reading
 */
export const workflow = Effect.fnUntraced(function* (bytes: Uint8Array): Effect.fn.Return<ApiWorkflow, InvalidPng> {
  const texts = yield* textChunks(bytes)
  const prompt = yield* Effect.fromOption(Record.get(texts, "prompt")).pipe(
    Effect.mapError(
      () =>
        new InvalidPng({
          message: "This PNG holds no workflow. ComfyUI's SaveImage stores one unless metadata is turned off."
        })
    )
  )
  return yield* decodeWorkflow(prompt).pipe(
    Effect.mapError((error) => new InvalidPng({ message: `The PNG's workflow is not valid JSON: ${error.message}` }))
  )
})
