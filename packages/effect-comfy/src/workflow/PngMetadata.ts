/**
 * Reads the text ComfyUI stores in the PNG files it saves.
 *
 * ComfyUI's SaveImage writes two `tEXt` chunks: `prompt`, the workflow in the
 * API format that produced the image, and `workflow`, the same graph in the
 * editor's format. SaveAnimatedPNG writes the same two as `comf` chunks, laid
 * out as `tEXt` but after the frames. `prompt` is what `RunTemplate` takes, so
 * a result can be run again with other values without opening the editor.
 *
 * Text that other tools store is read in the other forms PNG gives it too:
 * `zTXt`, compressed, and `iTXt`, UTF-8 and compressed or not, which PIL
 * writes for text that Latin-1 cannot hold. Compressed text is inflated with
 * the platform's `DecompressionStream`, so reading it needs an asynchronous
 * run (`Effect.runPromise`, not `Effect.runSync`).
 *
 * @since 0.0.0
 */
import { Array, Bytes, Effect, Option, Record, Ref, Result, Schema, Stream } from "effect"
import { ApiWorkflow } from "./ApiWorkflow.ts"

/**
 * The bytes are not a PNG, a chunk runs past the end, the file ends before
 * its `IEND` chunk, a text chunk cannot be read, or the PNG has no workflow.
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

// The most that the compressed text of one file inflates to, so that a small
// file cannot fill memory: zlib packs a run of one byte a thousand times over.
// PIL allows as much for all the text of a file; a workflow is far smaller.
const MAX_INFLATED_MIB = 64

const latin1 = new TextDecoder("latin1")
const utf8 = new TextDecoder("utf-8", { fatal: true })

const decodeUtf8 = (bytes: Uint8Array): Effect.Effect<string, string> =>
  Effect.try({
    try: () => utf8.decode(bytes),
    catch: () => "it is not valid UTF-8"
  })

// One chunk that holds text: its keyword, and its text, which a compressed
// chunk inflates only when it is read, into the bytes `room` has left.
interface TextChunk {
  readonly keyword: string
  readonly text: (room: Ref.Ref<number>) => Effect.Effect<string, InvalidPng>
}

// The bytes before the first NUL, and those after it.
const splitAtNul = (data: Uint8Array): Option.Option<readonly [before: Uint8Array, after: Uint8Array]> => {
  const nul = data.indexOf(0)
  return nul < 0 ? Option.none() : Option.some([data.subarray(0, nul), data.subarray(nul + 1)])
}

// Text compressed with zlib, the one method PNG defines (number 0), which the
// Compression Streams standard names "deflate"; or why it cannot be read.
const inflate = (compressed: Uint8Array, room: Ref.Ref<number>): Effect.Effect<Uint8Array, string> =>
  Stream.fromReadableStream({
    // The standard gives the inflated text in `Uint8Array` chunks, which
    // Node's typings leave as `any`.
    evaluate: (): ReadableStream<Uint8Array> =>
      Stream.toReadableStream(Stream.make(compressed.slice())).pipeThrough(new DecompressionStream("deflate")),
    onError: () => "its compressed text is corrupt"
  }).pipe(
    Stream.tap((inflated) =>
      Effect.flatMap(
        Ref.updateAndGet(room, (left) => left - inflated.length),
        (left) =>
          left < 0
            ? Effect.fail(`the file's compressed text inflates to more than ${MAX_INFLATED_MIB} MiB`)
            : Effect.void
      )
    ),
    Stream.mkUint8Array
  )

// The text that `data` holds compressed with `method`, or why it cannot be read.
const inflatedText = (
  data: Uint8Array,
  method: number,
  decode: (inflated: Uint8Array) => Effect.Effect<string, string>,
  room: Ref.Ref<number>
): Effect.Effect<string, string> =>
  method === 0
    ? Effect.flatMap(inflate(data, room), (inflated) => decode(inflated))
    : Effect.fail(`it is compressed with method ${method}, which PNG does not define`)

// The text in the data after a chunk's keyword and its NUL, as the chunk's
// type lays it out, or why it cannot be read.
const readText = (type: string, rest: Uint8Array): ((room: Ref.Ref<number>) => Effect.Effect<string, string>) => {
  // A compression method, then the compressed text.
  if (type === "zTXt") {
    return (room) =>
      Option.match(Option.fromUndefinedOr(rest[0]), {
        onNone: () => Effect.fail("it ends before its text"),
        onSome: (method) =>
          inflatedText(rest.subarray(1), method, (inflated) => Effect.succeed(latin1.decode(inflated)), room)
      })
  }
  // A compression flag and method, then a language tag and a translated
  // keyword, each ended by a NUL, then the text, in UTF-8.
  if (type === "iTXt") {
    const [flag = 0, method = 0] = rest
    const text = Option.flatMap(splitAtNul(rest.subarray(2)), ([, translated]) =>
      Option.map(splitAtNul(translated), ([, after]) => after)
    )
    return (room) =>
      Option.match(text, {
        onNone: () => Effect.fail("it ends before its text"),
        onSome: (bytes) =>
          flag === 0
            ? decodeUtf8(bytes)
            : flag === 1
              ? inflatedText(bytes, method, (inflated) => decodeUtf8(inflated), room)
              : Effect.fail(`it has compression flag ${flag}, which PNG does not define`)
      })
  }
  // `tEXt`, and ComfyUI's `comf`, laid out the same way.
  return () => Effect.succeed(latin1.decode(rest))
}

const textTypes = ["tEXt", "comf", "zTXt", "iTXt"]

// The chunk of `type` with `data` when it is a text chunk: a readable keyword
// and lazy text decoder, or why its keyword header cannot be read.
const textChunkOf = (type: string, data: Uint8Array): Option.Option<Result.Result<TextChunk, InvalidPng>> => {
  if (!Array.contains(textTypes, type)) {
    return Option.none()
  }
  return Option.some(
    Option.match(splitAtNul(data), {
      onNone: () =>
        Result.fail(new InvalidPng({ message: `The PNG's ${type} chunk cannot be read: it has no keyword separator` })),
      onSome: ([name, rest]) => {
        if (name.length === 0) {
          return Result.fail(
            new InvalidPng({ message: `The PNG's ${type} chunk cannot be read: its keyword is empty` })
          )
        }
        const keyword = latin1.decode(name)
        const read = readText(type, rest)
        return Result.succeed<TextChunk>({
          keyword,
          text: (room) =>
            Effect.mapError(
              read(room),
              (reason) => new InvalidPng({ message: `The PNG's ${type} chunk "${keyword}" cannot be read: ${reason}` })
            )
        })
      }
    })
  )
}

// Every text chunk, in file order, up to the IEND chunk.
const textChunksOf = Effect.fnUntraced(function* (
  bytes: Uint8Array
): Effect.fn.Return<ReadonlyArray<Result.Result<TextChunk, InvalidPng>>, InvalidPng> {
  if (!Bytes.Equivalence(bytes.subarray(0, signature.length), signature)) {
    return yield* new InvalidPng({ message: "This file is not a PNG" })
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const chunks: Array<Result.Result<TextChunk, InvalidPng>> = []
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
      return chunks
    }
    const chunk = textChunkOf(type, bytes.subarray(start, end))
    if (Option.isSome(chunk)) {
      chunks.push(chunk.value)
    }
    offset = end + CRC
  }
  return yield* new InvalidPng({ message: "The PNG ends before its IEND chunk, so the file is cut short" })
})

const roomToInflate = Ref.make(MAX_INFLATED_MIB * 1024 * 1024)

/**
 * Every text chunk, keyword to text: `tEXt`, ComfyUI's `comf`, and `zTXt` and
 * `iTXt`, whose compressed text may inflate to 64 MiB for the whole file. A
 * keyword that appears twice keeps its last text, and a text chunk that
 * cannot be read fails the whole read.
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
  const valid = yield* Effect.forEach(yield* textChunksOf(bytes), (chunk) => Effect.fromResult(chunk))
  const chunks = Record.values(Record.fromIterableBy(valid, (chunk) => chunk.keyword))
  const room = yield* roomToInflate
  const texts = yield* Effect.forEach(chunks, (chunk) =>
    Effect.map(chunk.text(room), (text) => [chunk.keyword, text] as const)
  )
  // `Record.fromEntries` makes each keyword an own key, so `__proto__` or
  // `constructor` is read like any other.
  return Record.fromEntries(texts)
})

const decodeWorkflow = Schema.decodeUnknownEffect(Schema.fromJsonString(ApiWorkflow))

/**
 * The API-format workflow in the `prompt` chunk of a PNG that ComfyUI saved
 * (the last one when the file holds several). Only that chunk's text is read,
 * so another chunk that cannot be read does not stop it.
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
  const chunk = yield* Effect.fromOption(
    Array.findLast(yield* textChunksOf(bytes), (each) =>
      Result.isSuccess(each) && each.success.keyword === "prompt" ? Option.some(each.success) : Option.none()
    )
  ).pipe(
    Effect.mapError(
      () =>
        new InvalidPng({
          message: "This PNG holds no workflow. ComfyUI's SaveImage stores one unless metadata is turned off."
        })
    )
  )
  const prompt = yield* chunk.text(yield* roomToInflate)
  return yield* decodeWorkflow(prompt).pipe(
    Effect.mapError((error) => new InvalidPng({ message: `The PNG's workflow is not valid JSON: ${error.message}` }))
  )
})
