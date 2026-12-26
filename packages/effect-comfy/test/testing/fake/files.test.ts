/** The files in the fake's folders, as ComfyUI's `/view` serves them and its uploads write them. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option } from "effect"
import { HttpClientRequest, type UrlParams } from "effect/http"
import { ComfyClient, ComfySchema } from "../../../src/index.ts"
import { FakeComfy } from "../../../src/testing/index.ts"
import * as Png from "../../../src/testing/internal/png.ts"
import { type Answer, ask, get, send, serverError, statusOf } from "./routes.ts"

const { imageBytes } = FakeComfy
const output = FakeComfy.outputImage.filename

const inputFile = (filename: string) => ({ filename, subfolder: "", type: "input" as const })

// An image of one row.
const pixels = (mode: Png.Image["mode"], samples: ReadonlyArray<number>, width: number) =>
  Png.encode({ width, height: 1, mode, samples: new Uint8Array(samples), text: [] })

layer(FakeComfy.layerClient)("GET /view", (it) => {
  it.effect.each<readonly [query: UrlParams.Input, status: number]>([
    [{ filename: output }, 200],
    [{ filename: "cat.png", type: "input" }, 200],
    [{ filename: "cat.png" }, 404],
    // `[output]` names the folder, whatever `type` says, and goes with the space before it.
    [{ filename: `${output} [output]`, type: "input" }, 200],
    [{ filename: `${output}[output]` }, 404],
    [{ filename: `${output} [temp]`, type: "nowhere" }, 404],
    [{ filename: "[output]" }, 400],
    // ComfyUI serves the name after the last `/`, and refuses one that could climb.
    [{ filename: `sub/${output}` }, 200],
    [{ filename: `..${output}` }, 400],
    [{ filename: `/${output}` }, 400],
    [{ filename: output, type: "nowhere", subfolder: ".." }, 400],
    [{ filename: output, subfolder: ".." }, 403],
    [{ filename: output, subfolder: "/etc" }, 403],
    [{ filename: output, subfolder: "../input" }, 403],
    [{ filename: output, subfolder: "a/.." }, 200],
    // Out of the output folder and back in by its name.
    [{ filename: output, subfolder: "../output" }, 200],
    // A hash, which only ComfyUI's assets have.
    [{ filename: "blake3:abc" }, 404],
    [{}, 404],
    [{ filename: "" }, 400],
    // aiohttp's `query.get` reads the first of a repeated parameter.
    [
      [
        ["filename", output],
        ["filename", "nope.png"],
        ["type", "output"],
        ["type", "nowhere"],
        ["subfolder", ""],
        ["subfolder", "nope"]
      ],
      200
    ],
    [
      [
        ["filename", "nope.png"],
        ["filename", output]
      ],
      404
    ]
  ])("answers %j with %s", ([query, status]) =>
    Effect.gen(function* () {
      assert.strictEqual(yield* statusOf(get("/view", query)), status)
    })
  )
})

const mixed = [
  ["a.png", "image/png"],
  ["a.webp", "image/webp"],
  ["a.mp4", "video/mp4"],
  // One that can carry a script, and one of no known type.
  ["a.svg", "application/octet-stream"],
  ["a.latent", "application/octet-stream"]
] as const

const withMixedFiles = FakeComfy.layerClientWith({
  files: Array.map(mixed, ([filename]) => ({ file: inputFile(filename), bytes: new Uint8Array([1]) }))
})

layer(withMixedFiles)("The type of a file", (it) => {
  it.effect.each(mixed)("named %s is %s", ([filename, type]) =>
    Effect.gen(function* () {
      const { headers } = yield* send(get("/view", { filename, type: "input" }))
      assert.strictEqual(headers["content-type"], type)
    })
  )
})

const bytesAt = (query: UrlParams.Input) =>
  Effect.flatMap(send(get("/view", query)), (response) =>
    Effect.map(response.arrayBuffer, (buffer) => new Uint8Array(buffer))
  )

// The pixels of the picture that a query gives.
const pixelsAt = (query: UrlParams.Input) =>
  Effect.map(
    Effect.flatMap(bytesAt(query), (bytes) => Png.decode(bytes)),
    (image) => Option.map(image, ({ mode, samples }) => [mode, [...samples]] as const)
  )

const rgb = [255, 0, 0, 0, 255, 0, 0, 0, 255, 255, 255, 255]

const oddImages = Layer.unwrap(
  Effect.map(pixels("LA", [9, 7], 1), (grayAlpha) =>
    FakeComfy.layerClientWith({
      files: [
        { file: inputFile("gray.png"), bytes: grayAlpha },
        { file: inputFile("text.png"), bytes: new Uint8Array([1, 2, 3]) }
      ]
    })
  )
)

layer(oddImages)("A channel of an image", (it) => {
  it.effect.each<readonly [query: UrlParams.Input, mode: Png.Image["mode"], samples: ReadonlyArray<number>]>([
    [{ filename: output, channel: "rgb" }, "RGB", rgb],
    [{ filename: output, channel: "a" }, "RGBA", [0, 0, 0, 255, 0, 0, 0, 128, 0, 0, 0, 0, 0, 0, 0, 255]],
    // Only RGBA has alpha to ComfyUI: gray with alpha comes out opaque.
    [{ filename: "gray.png", type: "input", channel: "rgb" }, "RGB", [9, 9, 9]],
    [{ filename: "gray.png", type: "input", channel: "a" }, "RGBA", [0, 0, 0, 255]],
    // The fake makes no preview: it answers as it would without one.
    [{ filename: output, channel: "rgb", preview: "webp;50" }, "RGB", rgb]
  ])("comes for %j as Pillow writes it anew", ([query, mode, samples]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* pixelsAt(query), Option.some([mode, samples] as const))
    })
  )

  it.effect.each<Readonly<Record<string, string>>>([
    { channel: "rgba" },
    { channel: "alpha" },
    { channel: "RGB" },
    { channel: "" },
    { preview: "jpeg;50" }
  ])("is not cut out for %j: the file comes as it is", (query) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* bytesAt({ filename: output, ...query }), imageBytes)
    })
  )

  it.effect("fails for a file Pillow cannot read, which comes as it is without one", () =>
    Effect.gen(function* () {
      const query = { filename: "text.png", type: "input" }
      assert.deepStrictEqual(yield* ask(get("/view", { ...query, channel: "rgb" })), serverError)
      assert.strictEqual(yield* statusOf(get("/view", query)), 200)
    })
  )
})

layer(FakeComfy.layerClient, { buildPerTest: true })("The fake's uploads", (it) => {
  const photo = new Uint8Array([7, 7, 7])
  const other = new Uint8Array([8, 8])

  it.effect("are listed where they were written, until they are cleared", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const upload = (image: Uint8Array, rest: { subfolder?: string; type?: "input" | "temp" } = {}) =>
        comfy("UploadImage", { image, filename: "photo.png", ...rest })
      // Another file under the same name gets a name of its own.
      const uploaded = [
        { file: yield* upload(photo), bytes: photo },
        { file: yield* upload(other), bytes: other },
        { file: yield* upload(other, { subfolder: "x/../masks/./", type: "temp" }), bytes: other }
      ]
      const paths = Array.map(yield* fake.uploads, ({ file }) => ComfySchema.filePath(file))
      assert.deepStrictEqual(paths, ["photo.png", "photo (1).png", "masks/photo.png [temp]"])
      assert.deepStrictEqual(
        Array.map(yield* fake.uploads, ({ bytes }) => bytes),
        Array.map(uploaded, ({ bytes }) => bytes)
      )
      yield* fake.clearUploads
      assert.deepStrictEqual(yield* fake.uploads, [])
      assert.deepStrictEqual(
        yield* Effect.forEach([...uploaded, { file: inputFile("cat.png") }], ({ file }) =>
          statusOf(get("/view", file))
        ),
        [404, 404, 404, 200]
      )
    })
  )

  it.effect("leave out a file that was there already with the same bytes", () =>
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const fake = yield* FakeComfy.Fake
      const kept = yield* comfy("UploadImage", { image: imageBytes, filename: "cat.png" })
      assert.strictEqual(kept.filename, "cat.png")
      yield* comfy("UploadMask", { image: imageBytes, filename: "dog.png", originalRef: inputFile("cat.png") })
      assert.deepStrictEqual(yield* fake.uploads, [])
      yield* fake.clearUploads
      assert.strictEqual(yield* statusOf(get("/view", kept)), 200)
    })
  )

  it.effect("take no file outside the folder it names", () =>
    Effect.gen(function* () {
      const [status] = yield* uploadTo("image", photo, "up.png", { type: "input", subfolder: "../a" })
      assert.strictEqual(status, 400)
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).uploads, [])
    })
  )
})

const uploadTo = (
  what: "image" | "mask",
  image: Uint8Array,
  name: string,
  fields: Readonly<Record<string, string>> = { type: "input" }
) =>
  ask(
    HttpClientRequest.bodyFormDataRecord(HttpClientRequest.post(`/upload/${what}`), {
      ...fields,
      image: new File([image.slice()], name)
    })
  )

// The four pixels of the original's row, with the alpha of the mask's.
const original = pixels("RGB", rgb, 4)
const mask = pixels("LA", [0, 10, 0, 20, 0, 30, 0, 40], 4)
const masked = [255, 0, 0, 10, 0, 255, 0, 20, 0, 0, 255, 30, 255, 255, 255, 40]

const withOriginal = Layer.unwrap(
  Effect.map(original, (bytes) =>
    FakeComfy.layerClientWith({ files: [{ file: { filename: "row.png", subfolder: "", type: "output" }, bytes }] })
  )
)

// A mask upload whose original is this JSON.
const uploadMask = (image: Uint8Array, name: string, originalRef: string) =>
  uploadTo("mask", image, name, { type: "input", original_ref: originalRef })

const row = '{"filename":"row.png","type":"output"}'

const stored = (name: string): Answer => [200, { name, subfolder: "", type: "input" }]

layer(withOriginal, { buildPerTest: true })("An uploaded mask", (it) => {
  it.effect.each([row, '{"filename":"row.png"}', '{"filename":"row.png [output]","type":"input"}'])(
    "is kept as the original with its alpha, for the original %s",
    (originalRef) =>
      Effect.gen(function* () {
        assert.deepStrictEqual(yield* uploadMask(yield* mask, "m.png", originalRef), stored("m.png"))
        assert.deepStrictEqual(yield* pixelsAt(inputFile("m.png")), Option.some(["RGBA", masked] as const))
      })
  )

  it.effect("gets another name each time, since what was kept is not what was sent", () =>
    Effect.gen(function* () {
      const image = yield* mask
      const twice = Array.makeBy(2, () => uploadMask(image, "m.png", row))
      // At once, and then once more.
      assert.sameDeepMembers(yield* Effect.all(twice, { concurrency: 2 }), [stored("m.png"), stored("m (1).png")])
      assert.deepStrictEqual(yield* uploadMask(image, "m.png", row), stored("m (2).png"))
      const kept = yield* Effect.forEach(["m.png", "m (1).png", "m (2).png"], (name) => pixelsAt(inputFile(name)))
      assert.deepStrictEqual(
        kept,
        Array.makeBy(3, () => Option.some(["RGBA", masked] as const))
      )
    })
  )

  it.effect("is the file already there when that has its bytes", () =>
    Effect.gen(function* () {
      const image = yield* mask
      yield* uploadTo("image", image, "same.png")
      assert.deepStrictEqual(yield* uploadMask(image, "same.png", row), stored("same.png"))
      assert.deepStrictEqual(yield* bytesAt(inputFile("same.png")), image)
    })
  )

  it.effect.each([
    '{"filename":"missing.png","type":"input"}',
    '{"filename":"../row.png","type":"output"}',
    '{"filename":"row.png","type":"nowhere"}',
    '{"filename":"row.png","type":null}',
    '{"filename":"row.png","type":"output","subfolder":".."}'
  ])("is answered for and not kept, when ComfyUI does not find the original %s", (originalRef) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* uploadMask(yield* mask, "m.png", originalRef), stored("m.png"))
      assert.strictEqual(yield* statusOf(get("/view", inputFile("m.png"))), 404)
    })
  )

  it.effect.each<readonly [why: string, image: Effect.Effect<Uint8Array>, fields: Readonly<Record<string, string>>]>([
    ["no original", mask, { type: "input" }],
    ["an original that is no object", mask, { type: "input", original_ref: "[]" }],
    ["another size than the original", pixels("L", [0], 1), { type: "input", original_ref: row }],
    ["bytes Pillow cannot read", Effect.succeed(new Uint8Array([1, 2, 3])), { type: "input", original_ref: row }]
  ])("fails with %s", ([, image, fields]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* uploadTo("mask", yield* image, "m.png", fields), serverError)
    })
  )
})
