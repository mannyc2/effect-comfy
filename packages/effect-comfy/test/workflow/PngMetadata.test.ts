import { assert, describe, it } from "@effect/vitest"
import { Array, Bytes, Effect, Option, Record, Stream } from "effect"
import { EditorWorkflow, PngMetadata } from "../../src/workflow/index.ts"
import { png, pngChunk, pngText } from "../../src/testing/Samples.ts"

const prompt = '{"9":{"class_type":"SaveImage","inputs":{"filename_prefix":"ComfyUI"}}}'
const promptWorkflow = { "9": { class_type: "SaveImage", inputs: { filename_prefix: "ComfyUI" } } }

const encode = (text: string) => new TextEncoder().encode(text)

// A chunk's data from its parts, each bytes or byte values.
const join = (...parts: ReadonlyArray<Uint8Array | ReadonlyArray<number>>) =>
  Bytes.concat(Array.map(parts, (part) => Uint8Array.from(part)))

// What PIL writes for compressed text, `zlib.compress`, which the Compression
// Streams standard names "deflate".
const deflate = (bytes: Uint8Array) =>
  Stream.fromReadableStream({
    evaluate: (): ReadableStream<Uint8Array> =>
      Stream.toReadableStream(Stream.make(bytes)).pipeThrough(new CompressionStream("deflate")),
    onError: (error) => error
  }).pipe(Stream.mkUint8Array, Effect.orDie)

// The type and the data of each chunk, in the file's order.
const chunksOf = (image: Uint8Array): ReadonlyArray<readonly [type: string, data: Uint8Array]> => {
  const view = new DataView(image.buffer, image.byteOffset)
  const chunks: Array<readonly [string, Uint8Array]> = []
  for (let at = 8; at < image.length; at += 12 + view.getUint32(at)) {
    const start = at + 8
    chunks.push([
      new TextDecoder().decode(image.subarray(at + 4, start)),
      image.slice(start, start + view.getUint32(at))
    ])
  }
  return chunks
}

describe("PngMetadata", () => {
  it.effect("reads the API-format workflow ComfyUI stores in a saved image", () =>
    Effect.gen(function* () {
      const image = png(
        pngChunk("IHDR", new Uint8Array(13)),
        pngText("prompt", prompt),
        pngText("workflow", '{"nodes":[]}')
      )
      assert.deepStrictEqual(yield* PngMetadata.textChunks(image), { prompt, workflow: '{"nodes":[]}' })
      assert.deepStrictEqual(yield* PngMetadata.workflow(image), promptWorkflow)
    })
  )

  // Only `tEXt` was read, so an animated PNG, whose text SaveAnimatedPNG
  // writes as `comf` chunks after the frames, held no workflow.
  it.effect("reads the comf chunks SaveAnimatedPNG writes after the frames", () =>
    Effect.gen(function* () {
      const image = png(
        pngChunk("IHDR", new Uint8Array(13)),
        pngChunk("IDAT", new Uint8Array(4)),
        pngChunk("comf", encode(`prompt\0${prompt}`)),
        pngChunk("comf", encode('workflow\0{"nodes":[]}'))
      )
      assert.deepStrictEqual(yield* PngMetadata.textChunks(image), { prompt, workflow: '{"nodes":[]}' })
      assert.deepStrictEqual(yield* PngMetadata.workflow(image), promptWorkflow)
    })
  )

  // `zTXt` and `iTXt` were skipped, so a workflow a tool had compressed, or
  // stored as UTF-8, was not there.
  it.effect("reads compressed and UTF-8 text as PIL writes it", () =>
    Effect.gen(function* () {
      const editor = '{"nodes":[],"extra":{"note":"caf\u{E9} \u{1F98A}"}}'
      const image = png(
        // The keyword, then compression method 0 and the compressed text.
        pngChunk("zTXt", join(encode("prompt\0"), [0], yield* deflate(encode(prompt)))),
        // The keyword, then a compression flag and method, a language tag
        // and a translated keyword, and the text: as it is, then compressed.
        pngChunk("iTXt", join(encode("workflow\0"), [0, 0], encode("en\0Workflow\0"), encode(editor))),
        pngChunk("iTXt", join(encode("note\0"), [1, 0], encode("\0\0"), yield* deflate(encode("\u{1F98A}"))))
      )
      assert.deepStrictEqual(yield* PngMetadata.textChunks(image), { prompt, workflow: editor, note: "\u{1F98A}" })
      assert.deepStrictEqual(yield* PngMetadata.workflow(image), promptWorkflow)
    })
  )

  // Texts were kept in a plain object, which already "has" `constructor` and
  // `__proto__`, so a chunk with such a keyword was dropped.
  it.effect("reads a keyword Object.prototype has like any other, and keeps the last of two", () =>
    Effect.gen(function* () {
      const image = png(
        pngText("__proto__", "a"),
        pngText("constructor", "b"),
        pngText("toString", "c"),
        pngText("toString", "d")
      )
      const texts = yield* PngMetadata.textChunks(image)
      assert.deepStrictEqual(
        Array.map(["__proto__", "constructor", "toString"], (keyword) => Record.get(texts, keyword)),
        [Option.some("a"), Option.some("b"), Option.some("d")]
      )
    })
  )

  it.effect("keeps the last prompt chunk when a file holds several, even if an earlier one is invalid", () =>
    Effect.gen(function* () {
      const image = png(pngText("prompt", "{not valid json"), pngText("prompt", prompt))
      assert.deepStrictEqual(yield* PngMetadata.workflow(image), promptWorkflow)
    })
  )

  // ComfyUI v0.48.0: `IsChangedCache.get` (execution.py) sets a node's
  // `is_changed` to what its class gives, or `NaN` when that fails, in the
  // prompt that SaveImage writes with `json.dumps`.
  it.effect("reads the workflow of an image made with a node that has to run each time", () =>
    Effect.gen(function* () {
      const inputs = String.raw`"inputs": {"text": "NaN, \"-Infinity\" \\", "scale": -Infinity, "seed": 1}`
      const image = png(
        pngText(
          "prompt",
          `{"1": {${inputs}, "class_type": "Random", "is_changed": [NaN]}, "2": {${inputs}, "class_type": "Broken", "is_changed": NaN}}`
        )
      )
      const read = { text: 'NaN, "-Infinity" \\', scale: null, seed: 1 }
      assert.deepStrictEqual(yield* PngMetadata.workflow(image), {
        "1": { inputs: read, class_type: "Random" },
        "2": { inputs: read, class_type: "Broken" }
      })
    })
  )

  it.effect("says why it cannot read a file", () =>
    Effect.gen(function* () {
      const notPng = yield* Effect.flip(PngMetadata.workflow(new TextEncoder().encode("GIF89a")))
      assert.strictEqual(notPng.message, "This file is not a PNG")
      const drawing = yield* Effect.flip(PngMetadata.workflow(png(pngText("workflow", '{"nodes":[]}'))))
      assert.include(drawing.message, "in the editor's format alone")
      const noWorkflow = yield* Effect.flip(PngMetadata.workflow(png(pngText("Software", "x"))))
      assert.include(noWorkflow.message, "holds no workflow")
      const cut = png(pngText("prompt", prompt)).subarray(0, 30)
      assert.include((yield* Effect.flip(PngMetadata.textChunks(cut))).message, "runs past the end")
    })
  )

  // A file cut between two chunks read as a whole one: cut before its text,
  // it "held no workflow".
  it.effect("says when the file ends before its IEND chunk", () =>
    Effect.gen(function* () {
      const header = pngChunk("IHDR", new Uint8Array(13))
      const whole = png(header, pngText("prompt", prompt))
      const cuts = [8 + header.length, whole.length - 12, whole.length - 7]
      for (const cut of cuts) {
        const error = yield* Effect.flip(PngMetadata.workflow(whole.subarray(0, cut)))
        assert.strictEqual(error.message, "The PNG ends before its IEND chunk, so the file is cut short")
      }
    })
  )

  it.effect("says which text it cannot read, and still reads the workflow beside it", () =>
    Effect.gen(function* () {
      const unreadable = [
        [
          pngChunk("zTXt", join(encode("workflow\0"), [0], [1, 2, 3])),
          `The PNG's zTXt chunk "workflow" cannot be read: its compressed text is corrupt`
        ],
        [
          pngChunk("zTXt", join(encode("notes\0"), [8], yield* deflate(encode("x")))),
          `The PNG's zTXt chunk "notes" cannot be read: it is compressed with method 8, which PNG does not define`
        ],
        [pngChunk("zTXt", encode("notes\0")), `The PNG's zTXt chunk "notes" cannot be read: it ends before its text`],
        [
          pngChunk("iTXt", join(encode("parameters\0"), [0, 0], encode("en"))),
          `The PNG's iTXt chunk "parameters" cannot be read: it ends before its text`
        ],
        [
          pngChunk("iTXt", join(encode("parameters\0"), [2, 0], encode("\0\0"), encode("x"))),
          `The PNG's iTXt chunk "parameters" cannot be read: it has compression flag 2, which PNG does not define`
        ],
        [
          pngChunk("iTXt", join(encode("parameters\0"), [0, 0], encode("\0\0"), [0xff, 0xfe])),
          `The PNG's iTXt chunk "parameters" cannot be read: it is not valid UTF-8`
        ],
        [
          pngChunk(
            "iTXt",
            join(encode("parameters\0"), [1, 0], encode("\0\0"), yield* deflate(Uint8Array.from([0xff])))
          ),
          `The PNG's iTXt chunk "parameters" cannot be read: it is not valid UTF-8`
        ],
        [pngChunk("tEXt", encode("without-nul")), `The PNG's tEXt chunk cannot be read: it has no keyword separator`],
        [pngChunk("tEXt", encode("\0value")), `The PNG's tEXt chunk cannot be read: its keyword is empty`],
        [pngChunk("zTXt", encode("without-nul")), `The PNG's zTXt chunk cannot be read: it has no keyword separator`],
        [
          pngChunk("zTXt", join([0, 0], yield* deflate(encode("x")))),
          `The PNG's zTXt chunk cannot be read: its keyword is empty`
        ]
      ] as const
      for (const [chunk, message] of unreadable) {
        const image = png(pngText("prompt", prompt), chunk)
        assert.strictEqual((yield* Effect.flip(PngMetadata.textChunks(image))).message, message)
        assert.deepStrictEqual(yield* PngMetadata.workflow(image), promptWorkflow)
        assert.deepStrictEqual(yield* PngMetadata.text(image, "prompt"), Option.some(prompt))
        assert.deepStrictEqual(yield* PngMetadata.text(image, "missing"), Option.none())
      }
    })
  )

  it.effect("reads one text, the last of its keyword, and says why it cannot", () =>
    Effect.gen(function* () {
      const image = png(
        pngText("workflow", "{}"),
        pngChunk("zTXt", join(encode("workflow\0"), [0], yield* deflate(encode('{"nodes":[]}')))),
        pngChunk("zTXt", encode("notes\0"))
      )
      assert.deepStrictEqual(yield* PngMetadata.text(image, "workflow"), Option.some('{"nodes":[]}'))
      const cut = yield* Effect.flip(PngMetadata.text(image, "notes"))
      assert.strictEqual(cut.message, `The PNG's zTXt chunk "notes" cannot be read: it ends before its text`)
      const other = yield* Effect.flip(PngMetadata.text(encode("GIF89a"), "workflow"))
      assert.strictEqual(other.message, "This file is not a PNG")
    })
  )

  it.effect("stores workflows right after the header, where SaveImage does, and keeps the rest", () =>
    Effect.gen(function* () {
      const pixels = Uint8Array.from([1, 2, 3])
      const image = png(
        pngChunk("IHDR", new Uint8Array(13)),
        pngText("parameters", "a cat"),
        pngChunk("IDAT", pixels),
        pngChunk("IEND", new Uint8Array(0))
      )
      const workflow = yield* EditorWorkflow.decode({ nodes: [], links: [] })
      const stored = yield* PngMetadata.embed(image, { prompt: promptWorkflow, workflow })
      const chunks = chunksOf(stored)
      assert.deepStrictEqual(
        Array.map(chunks, ([type]) => type),
        ["IHDR", "tEXt", "tEXt", "tEXt", "IDAT", "IEND"]
      )
      assert.deepStrictEqual(chunks[4]?.[1], pixels)
      const texts = yield* PngMetadata.textChunks(stored)
      assert.deepStrictEqual(texts, { prompt, workflow: '{"nodes":[],"links":[]}', parameters: "a cat" })
      assert.deepStrictEqual(yield* PngMetadata.workflow(stored), promptWorkflow)
      // The bytes every PNG ends with, its CRC-32 among them.
      assert.deepStrictEqual(
        stored.slice(-12),
        Uint8Array.from([0, 0, 0, 0, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82])
      )
    })
  )

  it.effect("puts a workflow in the place of the one an image holds, whatever chunk that is in", () =>
    Effect.gen(function* () {
      const image = png(
        pngChunk("IHDR", new Uint8Array(13)),
        pngChunk("zTXt", join(encode("prompt\0"), [0], yield* deflate(encode("{}")))),
        pngText("workflow", '{"nodes":[]}'),
        pngChunk("IDAT", new Uint8Array(4)),
        pngChunk("comf", encode("prompt\0{}"))
      )
      const stored = yield* PngMetadata.embed(image, { prompt: promptWorkflow })
      // The one that was not given stays.
      assert.deepStrictEqual(
        Array.map(chunksOf(stored), ([type]) => type),
        ["IHDR", "tEXt", "tEXt", "IDAT", "IEND"]
      )
      assert.deepStrictEqual(yield* PngMetadata.textChunks(stored), { prompt, workflow: '{"nodes":[]}' })
    })
  )

  // A tEXt chunk is Latin-1, so text beyond ASCII is escaped, as Python's
  // `json.dumps` does for SaveImage.
  it.effect("stores text in any language as ASCII", () =>
    Effect.gen(function* () {
      const text = "caf\u{E9} \u{732B} \u{1F98A}\n"
      const workflow = { "6": { class_type: "CLIPTextEncode", inputs: { text } } }
      const stored = yield* PngMetadata.embed(png(pngChunk("IHDR", new Uint8Array(13))), { prompt: workflow })
      const written = Array.flatMap(chunksOf(stored), ([, data]) => Array.fromIterable(data))
      assert.isTrue(Array.every(written, (byte) => byte < 0x80))
      assert.deepStrictEqual(yield* PngMetadata.workflow(stored), workflow)
    })
  )

  it.effect("stores nothing in what is not a PNG", () =>
    Effect.gen(function* () {
      const error = yield* Effect.flip(PngMetadata.embed(encode("GIF89a"), { prompt: promptWorkflow }))
      assert.strictEqual(error.message, "This file is not a PNG")
    })
  )

  // zlib packs a run of zeros a thousand times over, so a file of a few
  // kilobytes could inflate into gigabytes of text.
  it.effect(
    "inflates at most 64 MiB of text from one file",
    () =>
      Effect.gen(function* () {
        const zeros = yield* deflate(new Uint8Array(40 * 1024 * 1024))
        const image = png(
          pngChunk("zTXt", join(encode("first\0"), [0], zeros)),
          pngChunk("zTXt", join(encode("second\0"), [0], zeros))
        )
        assert.strictEqual(
          (yield* Effect.flip(PngMetadata.textChunks(image))).message,
          `The PNG's zTXt chunk "second" cannot be read: the file's compressed text inflates to more than 64 MiB`
        )
      }),
    30_000
  )
})
