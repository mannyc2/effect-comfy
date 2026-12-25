/**
 * Reads the text ComfyUI stores in the PNG files it saves, and stores it in
 * others.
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
 * `embed` writes the chunks SaveImage does into any PNG, which ComfyUI's
 * editor then opens as the workflow.
 *
 * @since 0.0.0
 */
import { Array, Bytes, Effect, Option, Predicate, Record, Ref, Result, Schema, String, Struct } from "effect"
import { escapeMatches } from "../internal/invisible.ts"
import * as Png from "../internal/png.ts"
import { ApiWorkflow } from "./ApiWorkflow.ts"
import type { EditorWorkflow } from "./EditorWorkflow.ts"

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

// The most that the compressed text of one file inflates to. PIL allows as much
// for all the text of a file; a workflow is far smaller.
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

// The text that `data` holds compressed with `method`, of which PNG defines one,
// zlib (number 0); or why it cannot be read.
const inflatedText = (
  data: Uint8Array,
  method: number,
  decode: (inflated: Uint8Array) => Effect.Effect<string, string>,
  room: Ref.Ref<number>
): Effect.Effect<string, string> =>
  method === 0
    ? Png.inflate(data, room).pipe(
        Effect.mapError((reason) =>
          reason === "Corrupt"
            ? "its compressed text is corrupt"
            : `the file's compressed text inflates to more than ${MAX_INFLATED_MIB} MiB`
        ),
        Effect.flatMap((inflated) => decode(inflated))
      )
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

const chunksOf = (bytes: Uint8Array): Effect.Effect<ReadonlyArray<Png.Chunk>, InvalidPng> =>
  Effect.mapError(Png.chunksOf(bytes), (message) => new InvalidPng({ message }))

// Every text chunk, in file order.
const textChunksOf = (
  bytes: Uint8Array
): Effect.Effect<ReadonlyArray<Result.Result<TextChunk, InvalidPng>>, InvalidPng> =>
  Effect.map(chunksOf(bytes), (chunks) =>
    Array.getSomes(Array.map(chunks, ({ data, type }) => textChunkOf(type, data)))
  )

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

/**
 * The text stored under one keyword, the last when the file holds several, or
 * none. Only that chunk's text is read, so another chunk that cannot be read
 * does not stop it.
 *
 * **Example** (Reading the graph an image has for the editor)
 *
 * ```ts import.meta.vitest
 * import { Effect, Option } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { PngMetadata } from "effect-comfy/workflow"
 *
 * const image = Samples.png(Samples.pngText("workflow", '{"nodes":[]}'))
 *
 * Effect.runSync(PngMetadata.text(image, "workflow")) // => Option.some('{"nodes":[]}')
 * Effect.runSync(PngMetadata.text(image, "prompt")) // => Option.none()
 * ```
 *
 * @since 0.0.5
 * @category reading
 */
export const text = Effect.fnUntraced(function* (
  bytes: Uint8Array,
  keyword: string
): Effect.fn.Return<Option.Option<string>, InvalidPng> {
  const chunk = Array.findLast(yield* textChunksOf(bytes), (each) =>
    Option.filter(Result.getSuccess(each), (own) => own.keyword === keyword)
  )
  return yield* Option.match(chunk, {
    onNone: () => Effect.succeedNone,
    onSome: (own) => Effect.asSome(Effect.flatMap(roomToInflate, (room) => own.text(room)))
  })
})

const decodeWorkflow = Schema.decodeUnknownEffect(Schema.fromJsonString(ApiWorkflow))

// What Python's `json.dumps` writes for the floats that JSON has no word for.
const floatWords = ["NaN", "Infinity", "-Infinity"]

// JSON with `null` for each of them that is not part of a string.
const withoutFloatWords = (json: string): string => {
  let isInString = false
  return Array.join(
    Array.map(String.split(json, /(\\[^]|"|NaN|-?Infinity)/), (part) => {
      isInString = part === '"' ? !isInString : isInString
      return !isInString && Array.contains(floatWords, part) ? "null" : part
    }),
    ""
  )
}

// What a node's `IS_CHANGED` gave, which ComfyUI adds to the node as it runs it.
// It is often `NaN`, for a node that has to run each time. A prompt that comes
// with it is not asked again, so the node would count as unchanged.
const withoutIsChanged = (workflow: ApiWorkflow): ApiWorkflow =>
  Record.map(workflow, (node) => (Predicate.isReadonlyObject(node) ? Struct.omit(node, ["is_changed"]) : node))

/**
 * The API-format workflow in the `prompt` chunk of a PNG that ComfyUI saved
 * (the last one when the file holds several). Only that chunk's text is read,
 * so another chunk that cannot be read does not stop it. A picture of the
 * workflow itself, from `effect-comfy/draw` or the editor's own export, has none:
 * it holds the editor's graph alone, which `text(bytes, "workflow")` gives.
 *
 * It is the workflow as it was queued: the `is_changed` that ComfyUI adds to
 * some nodes as it runs them is left out, so that they run again when the
 * workflow does. A `NaN` or an infinity, which Python writes though JSON has
 * neither, is read as `null`.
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
  const prompt = yield* text(bytes, "prompt")
  if (Option.isNone(prompt)) {
    return yield* new InvalidPng({
      message: Option.isSome(yield* text(bytes, "workflow"))
        ? "This PNG holds a workflow in the editor's format alone, and not what ComfyUI ran."
        : "This PNG holds no workflow. ComfyUI's SaveImage stores one unless metadata is turned off."
    })
  }
  return yield* decodeWorkflow(withoutFloatWords(prompt.value)).pipe(
    Effect.mapBoth({
      onFailure: (error) => new InvalidPng({ message: `The PNG's workflow is not valid JSON: ${error.message}` }),
      onSuccess: (read) => withoutIsChanged(read)
    })
  )
})

const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// JSON as Python's `json.dumps` writes it, with an escape for whatever is not
// ASCII, so that `tEXt`, which is Latin-1, holds any workflow.
const asciiJson = (value: unknown): Effect.Effect<string, Schema.SchemaError> =>
  Effect.map(encodeJson(value), (json) => escapeMatches(json, /([^ -~]+)/))

/**
 * What SaveImage stores in an image: `workflow`, the graph in the editor's
 * format, which the editor opens, and `prompt`, the workflow in the API
 * format.
 *
 * @since 0.0.5
 * @category models
 */
export interface Metadata {
  readonly prompt?: ApiWorkflow | undefined
  readonly workflow?: EditorWorkflow | undefined
}

/**
 * Stores workflows in a PNG the way SaveImage does, so that the image opens as
 * its workflow when it is dropped on ComfyUI's editor. They take the place of
 * any the PNG holds already, and the rest of the file is kept as it is.
 *
 * Many sites strip such text from the images people upload, so share the file
 * itself where the workflow has to come along.
 *
 * **Example** (Storing a workflow in an image)
 *
 * ```ts import.meta.vitest
 * import { Effect } from "effect"
 * import { Samples } from "effect-comfy/testing"
 * import { PngMetadata } from "effect-comfy/workflow"
 *
 * const prompt = { "9": { class_type: "SaveImage", inputs: {} } }
 * const image = Effect.runSync(PngMetadata.embed(Samples.png(Samples.pngChunk("IHDR", new Uint8Array(13))), { prompt }))
 *
 * Effect.runSync(PngMetadata.workflow(image)) // => { "9": { class_type: "SaveImage", inputs: {} } }
 * ```
 *
 * @since 0.0.5
 * @category writing
 */
export const embed = Effect.fnUntraced(function* (
  bytes: Uint8Array,
  metadata: Metadata
): Effect.fn.Return<Uint8Array, InvalidPng> {
  const texts = Record.filter({ prompt: metadata.prompt, workflow: metadata.workflow }, (value) =>
    Predicate.isNotUndefined(value)
  )
  const chunks = yield* chunksOf(bytes)
  const written = yield* Effect.forEach(Record.toEntries(texts), ([keyword, value]) =>
    // Only what no JSON file holds, such as a cycle, has no JSON.
    Effect.map(Effect.orDie(asciiJson(value)), (json) =>
      Png.pngChunk("tEXt", new TextEncoder().encode(`${keyword}\0${json}`))
    )
  )
  const kept = Array.filter(chunks, ({ data, type }) =>
    Option.match(textChunkOf(type, data), {
      onNone: () => true,
      onSome: (chunk) => Result.isFailure(chunk) || !Record.has(texts, chunk.success.keyword)
    })
  )
  // The header has to stay the first chunk.
  const [header, rest] = Array.splitAt(
    Array.map(kept, (chunk) => chunk.bytes),
    1
  )
  return Bytes.concat([Png.signature, ...header, ...written, ...rest, Png.pngChunk("IEND", new Uint8Array(0))])
})
