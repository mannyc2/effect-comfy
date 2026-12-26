/** The files in ComfyUI's input, output and temp folders: served, and uploaded. */
import { Array, Bytes, Effect, Layer, Option, Predicate, Record, Ref, Result, Schema, String } from "effect"
import { HttpRouter, HttpServerRequest, HttpServerResponse, Multipart } from "effect/http"
import * as AssetRoutes from "./assetRoutes.ts"
import * as Optimistic from "./optimistic.ts"
import * as Png from "./png.ts"
import * as Python from "./python.ts"
import { empty, guessType, json, multipartParts, queryParam, servedType, serverError } from "./answers.ts"
import { annotatedFilepath } from "./fileCheck.ts"
import { comfyFolders, pathOf } from "./folders.ts"
import { FakeState, type State } from "./state.ts"

const OriginalRef = Schema.fromJsonString(
  Schema.Struct({
    filename: Schema.String,
    type: Schema.optional(Schema.Unknown),
    subfolder: Schema.optional(Schema.String)
  })
)

const decodeOriginalRef = Schema.decodeUnknownOption(OriginalRef)

/**
 * Where the original that ComfyUI's `/upload/mask` reads lives, as `original_ref`
 * names it. A missing or unreadable `original_ref` makes a 500. An original
 * whose name is empty or climbs out of its folder, of a type ComfyUI does not
 * have, or in a subfolder outside it, has no path: the upload writes nothing
 * and still answers 200, since ComfyUI ignores what the function that writes a
 * mask returns.
 */
const originalPath = (
  originalRef: Option.Option<string>
): Result.Result<Option.Option<string>, HttpServerResponse.HttpServerResponse> => {
  const ref = Option.flatMap(originalRef, (text) => decodeOriginalRef(text))
  if (Option.isNone(ref)) {
    return Result.fail(serverError)
  }
  const [filename, annotated] = annotatedFilepath(ref.value.filename)
  if (filename === "" || String.startsWith(filename, "/") || String.includes(filename, "..")) {
    return Result.succeed(Option.none())
  }
  // A `type` sent as null is not left out: Python looks up `None`, and finds no folder.
  const type = ref.value.type === undefined ? "output" : ref.value.type
  const folder = Option.orElse(annotated, () =>
    Predicate.isString(type) ? Record.get(comfyFolders, type) : Option.none()
  )
  if (Option.isNone(folder)) {
    return Result.succeed(Option.none())
  }
  const subfolder = ref.value.subfolder ?? ""
  const parts = Python.resolve(folder.value, subfolder)
  const directory = subfolder === "" ? Option.some(folder.value) : Option.as(Python.within(folder.value, parts), parts)
  // Unlike `/view`, ComfyUI keeps the whole name here, `/`s and all.
  return Result.succeed(Option.map(directory, (inside) => pathOf(Python.resolve(inside, filename))))
}

/**
 * What ComfyUI's `/upload/mask` writes: `original` in RGBA, with the alpha of
 * `mask`, as a PNG. None when Pillow cannot read either image, which makes a 500.
 */
const withMaskAlpha = Effect.fnUntraced(function* (
  original: Uint8Array,
  mask: Uint8Array
): Effect.fn.Return<Option.Option<Uint8Array>> {
  const originalImage = yield* Png.decode(original)
  const maskImage = yield* Png.decode(mask)
  const masked = Option.flatMap(Option.all([originalImage, maskImage]), ([image, alpha]) =>
    Png.withAlphaOf(image, alpha)
  )
  if (Option.isNone(masked)) {
    return Option.none()
  }
  return Option.some(yield* Png.encode(masked.value))
})

// The form that `/upload/image` and `/upload/mask` both read, or why ComfyUI
// refuses it: they check and name an image and a mask alike.
const readUpload = Effect.fnUntraced(function* (state: State) {
  const request = yield* HttpServerRequest.HttpServerRequest
  const raw = new Uint8Array(yield* Effect.orDie(request.arrayBuffer))
  yield* Ref.update(state.uploadBodies, (all) => [...all, new TextDecoder().decode(raw)])
  const parts = yield* Effect.orDie(multipartParts(raw, request.headers))
  const field = (name: string) =>
    Array.findFirst(parts, ({ part }) =>
      Multipart.isField(part) && part.key === name ? Option.some(part.value) : Option.none()
    )
  // ComfyUI takes input when no type is sent, and fails on a type it does not
  // know, before it looks at the image.
  const type = Option.getOrElse(field("type"), () => "input")
  const root = Record.get(comfyFolders, type)
  if (Option.isNone(root)) {
    return Result.fail(serverError)
  }
  const image = Array.findFirst(parts, ({ part, content }) =>
    Multipart.isFile(part) && part.key === "image" ? Option.some({ filename: part.name, content }) : Option.none()
  )
  if (Option.isNone(image) || image.value.filename === "") {
    return Result.fail(empty(400))
  }
  const subfolder = Option.getOrElse(field("subfolder"), () => "")
  // ComfyUI refuses a file that would land outside the folder.
  const folder = Python.resolve(root.value, subfolder)
  if (Option.isNone(Python.within(root.value, Python.resolve(folder, image.value.filename)))) {
    return Result.fail(empty(400))
  }
  const overwrite = Option.exists(field("overwrite"), (value) => value === "true" || value === "1")
  return Result.succeed({ ...image.value, field, type, subfolder, folder, overwrite })
})

// As ComfyUI's `image_upload` names a file it is not told to overwrite: the
// name it was sent, or `name (1).png` and so on past the files already in the
// folder, stopping at a file with the same bytes, which it keeps.
const uploadName = (
  stored: Readonly<Record<string, Uint8Array>>,
  folder: ReadonlyArray<string>,
  filename: string,
  content: Uint8Array
): string => {
  const [root, extension] = Python.splitext(filename)
  const candidates = [filename, ...Array.makeBy(Record.size(stored) + 1, (i) => `${root} (${i + 1})${extension}`)]
  return Option.getOrElse(
    Array.findFirst(candidates, (name) =>
      Option.match(Record.get(stored, pathOf(Python.resolve(folder, name))), {
        onNone: () => true,
        onSome: (existing) => Bytes.Equivalence(existing, content)
      })
    ),
    () => filename
  )
}

// What `/upload/image` and `/upload/mask` answer of the file they settled on.
const uploadAnswer = Effect.fnUntraced(function* (
  state: State,
  folder: ReadonlyArray<string>,
  file: { readonly name: string; readonly subfolder: string; readonly type: string }
) {
  const path = pathOf(Python.resolve(folder, file.name))
  const asset = yield* AssetRoutes.registerUpload(state.assets, { path, subfolder: file.subfolder, type: file.type })
  return json({ ...file, asset: Option.getOrUndefined(asset) })
})

// `GET /view`: a file of ComfyUI's folders.
const view = Effect.gen(function* () {
  const state = yield* FakeState
  const requested = yield* queryParam("filename")
  // ComfyUI answers a request that names no file with a 404.
  if (Option.isNone(requested)) {
    return empty(404)
  }
  if (String.startsWith(requested.value, "blake3:")) {
    return Option.match(yield* AssetRoutes.viewHash(state.assets, requested.value), {
      onNone: () => empty(404),
      onSome: ({ bytes, contentType }) => HttpServerResponse.uint8Array(bytes, { contentType })
    })
  }
  const [filename, annotated] = annotatedFilepath(requested.value)
  // As ComfyUI does: an empty name, or one that could climb out of its
  // folder, or a folder type it does not have, is a bad request.
  if (filename === "" || String.startsWith(filename, "/") || String.includes(filename, "..")) {
    return empty(400)
  }
  const folder = Option.isSome(annotated)
    ? annotated
    : Record.get(
        comfyFolders,
        Option.getOrElse(yield* queryParam("type"), () => "output")
      )
  if (Option.isNone(folder)) {
    return empty(400)
  }
  // A subfolder that leaves the folder is forbidden.
  const subfolder = yield* queryParam("subfolder")
  const directory = Option.match(subfolder, {
    onNone: () => Option.some(folder.value),
    onSome: (path) => {
      const parts = Python.resolve(folder.value, path)
      return Option.as(Python.within(folder.value, parts), parts)
    }
  })
  if (Option.isNone(directory)) {
    return empty(403)
  }
  // ComfyUI serves the name after the last `/`, from that folder.
  const file = pathOf([...directory.value, Python.basename(filename)])
  const stored = Record.get(yield* Ref.get(state.images), file)
  if (Option.isNone(stored)) {
    return empty(404)
  }
  // `rgb` and `a` have Pillow write the image anew, as a PNG, and fail on
  // a file it cannot read; any other channel serves the file as it is.
  const channel = yield* queryParam("channel")
  const remake = Option.flatMap(channel, (name) =>
    name === "rgb"
      ? Option.some((image: Png.Image) => Png.rgbChannels(image))
      : name === "a"
        ? Option.some((image: Png.Image) => Png.alphaChannel(image))
        : Option.none()
  )
  if (Option.isNone(remake)) {
    return HttpServerResponse.uint8Array(stored.value, { contentType: servedType(guessType(filename)) })
  }
  const image = yield* Png.decode(stored.value)
  if (Option.isNone(image)) {
    return serverError
  }
  return HttpServerResponse.uint8Array(yield* Png.encode(remake.value(image.value)), { contentType: "image/png" })
})

/** A file to look at, and the two ways to upload one. */
export const FileRoutes = Layer.mergeAll(
  HttpRouter.add("GET", "/view", view),
  HttpRouter.add(
    "POST",
    "/upload/image",
    Effect.gen(function* () {
      const state = yield* FakeState
      const sent = yield* readUpload(state)
      if (Result.isFailure(sent)) {
        return sent.failure
      }
      const { content, filename, folder, overwrite, subfolder, type } = sent.success
      const { name, wrote } = yield* Ref.modify(state.images, (stored) => {
        const kept = overwrite ? filename : uploadName(stored, folder, filename, content)
        const path = pathOf(Python.resolve(folder, kept))
        // Not overwriting, ComfyUI settles on a taken name only for the file
        // already there with the same bytes, which it leaves as it is.
        return [
          { name: kept, wrote: overwrite || !Record.has(stored, path) },
          Record.set(stored, path, content)
        ] as const
      })
      if (wrote) {
        yield* AssetRoutes.noteUpload(state.uploaded, pathOf(Python.resolve(folder, name)))
      }
      return yield* uploadAnswer(state, folder, { name, subfolder, type })
    })
  ),
  HttpRouter.add(
    "POST",
    "/upload/mask",
    Effect.gen(function* () {
      const state = yield* FakeState
      const sent = yield* readUpload(state)
      if (Result.isFailure(sent)) {
        return sent.failure
      }
      const { content, field, filename, folder, overwrite, subfolder, type } = sent.success
      const original = originalPath(field("original_ref"))
      const originalFile = Option.flatten(Result.getSuccess(original))
      // ComfyUI names and writes a mask in one step, as an image. Pillow's work
      // takes effects here, so it runs first, on the original the fake holds,
      // and the step that names and writes starts over if that original
      // changed meanwhile.
      const written = yield* Optimistic.modifyAfter(
        state.images,
        (images) => Option.flatMap(originalFile, (file) => Record.get(images, file)),
        (read) => Effect.transposeOption(Option.map(read, (bytes) => withMaskAlpha(bytes, content))),
        (
          images,
          masked
        ): readonly [
          Result.Result<{ readonly name: string; readonly wrote: boolean }, HttpServerResponse.HttpServerResponse>,
          Readonly<Record<string, Uint8Array>>
        ] => {
          const stored = overwrite ? filename : uploadName(images, folder, filename, content)
          const target = pathOf(Python.resolve(folder, stored))
          // A file with the same bytes as the mask is taken as the mask
          // already uploaded: ComfyUI writes nothing, and reads nothing else.
          const duplicate =
            !overwrite && Option.exists(Record.get(images, target), (bytes) => Bytes.Equivalence(bytes, content))
          if (duplicate) {
            return [Result.succeed({ name: stored, wrote: false }), images]
          }
          if (Result.isFailure(original)) {
            return [Result.fail(original.failure), images]
          }
          if (Option.isNone(masked)) {
            return [Result.succeed({ name: stored, wrote: false }), images]
          }
          // Pillow writes the format the mask's name ends in; the fake writes only PNG.
          if (Option.isNone(masked.value) || !String.endsWith(String.toLowerCase(stored), ".png")) {
            return [Result.fail(serverError), images]
          }
          return [Result.succeed({ name: stored, wrote: true }), Record.set(images, target, masked.value.value)]
        }
      )
      if (Result.isFailure(written)) {
        return written.failure
      }
      const { name, wrote } = written.success
      if (wrote) {
        yield* AssetRoutes.noteUpload(state.uploaded, pathOf(Python.resolve(folder, name)))
      }
      return yield* uploadAnswer(state, folder, { name, subfolder, type })
    })
  )
)
