/**
 * How the fake ComfyUI reads a request and writes an answer, as aiohttp and
 * Python's `json` do it for ComfyUI.
 */
import { Array, Effect, Formatter, Option, Predicate, Record, Result, Schema, Stream, String } from "effect"
import { type Headers, HttpServerRequest, HttpServerResponse, Mime, Multipart, UrlParams } from "effect/http"
import * as Python from "./python.ts"

export const toJson = (value: unknown): string => Formatter.formatJson(value)

// A value as Python's `json.dumps` writes it, as ComfyUI answers: JSON, but
// for the floats JSON has no words for, which it writes as `NaN`, `Infinity`
// and `-Infinity` (so a strict parser fails on them, as on ComfyUI's), and
// for -0.0, which it keeps.
const dumps = (value: unknown): string =>
  Predicate.isNumber(value)
    ? Number.isNaN(value)
      ? "NaN"
      : value === Infinity
        ? "Infinity"
        : value === -Infinity
          ? "-Infinity"
          : Object.is(value, -0)
            ? "-0.0"
            : toJson(value)
    : Array.isArray(value)
      ? `[${Array.join(
          Array.map(value, (item) => (item === undefined ? "null" : dumps(item))),
          ","
        )}]`
      : Predicate.isObject(value)
        ? `{${Array.join(
            Array.filterMap(Record.toEntries(value), ([key, item]) =>
              item === undefined ? Result.failVoid : Result.succeed(`${toJson(key)}:${dumps(item)}`)
            ),
            ","
          )}}`
        : toJson(value)

export const json = (body: unknown, status = 200) =>
  HttpServerResponse.text(dumps(body), { status, contentType: "application/json" })

/** ComfyUI answers a missing thing, and what only changes its state, with no body. */
export const empty = (status = 200) => HttpServerResponse.empty({ status })

/** What aiohttp answers when a handler raises. */
export const serverError = HttpServerResponse.text("500 Internal Server Error\n\nServer got itself in trouble", {
  status: 500
})

export const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

export const requestJson = Effect.flatMap(HttpServerRequest.HttpServerRequest, (request) =>
  Effect.flatMap(request.text, (text) => decodeJson(text))
)

/**
 * A query parameter, as aiohttp's `request.query.get` reads it: the first
 * value of a repeated one.
 */
export const queryParam = (name: string) =>
  Effect.map(HttpServerRequest.HttpServerRequest, (request) =>
    Option.flatMap(HttpServerRequest.toURL(request), (url) =>
      UrlParams.getFirst(UrlParams.fromInput(url.searchParams), name)
    )
  )

// The types ComfyUI adds to those Python knows (`utils/mime_types.py`), and one
// Python knows that Effect does not.
const addedTypes: Readonly<Record<string, string>> = {
  ".exr": "image/x-exr",
  ".safetensors": "application/safetensors",
  ".sft": "application/safetensors",
  ".pt": "application/pytorch",
  ".pth": "application/pytorch",
  ".ckpt": "application/pickle",
  ".pkl": "application/pickle",
  ".gguf": "application/gguf",
  ".yaml": "application/yaml",
  ".yml": "application/yaml",
  ".tar": "application/x-tar"
}

// How a compressed file ends: Python gives it the type of what is inside.
const compressed = [".gz", ".Z", ".bz2", ".xz", ".br"]

/** What `mimetypes.guess_type` gives ComfyUI for a file name: `x.tar.gz` is a tar, `x.gz` nothing known. */
export const guessType = (name: string): Option.Option<string> => {
  const [root, extension] = Python.splitext(name)
  if (Array.contains(compressed, extension)) {
    const inner = Python.splitext(root)[1]
    return inner === "" ? Option.none() : guessType(`file${inner}`)
  }
  return Option.orElse(Record.get(addedTypes, String.toLowerCase(extension)), () => Mime.getType(name))
}

/**
 * The type ComfyUI serves a file with: `application/octet-stream` for one it
 * does not know, and for a type that can carry a script (HTML, SVG, ...), so
 * that no browser runs one.
 */
export const servedType = (type: Option.Option<string>): string =>
  Option.getOrElse(
    Option.filter(type, (known) => !/html|javascript|css|xml/u.test(known)),
    () => "application/octet-stream"
  )

/**
 * The parts of a multipart body, each with its bytes when it is a file. As
 * in ComfyUI, a part with a file name is a file, whatever its type.
 */
export const multipartParts = (raw: Uint8Array, headers: Headers.Headers) =>
  Stream.succeed(raw).pipe(
    Stream.pipeThroughChannel(Multipart.makeChannel(headers)),
    Stream.mapEffect((part) =>
      Effect.map(Multipart.isFile(part) ? part.contentEffect : Effect.succeed(new Uint8Array()), (content) => ({
        part,
        content
      }))
    ),
    Stream.runCollect,
    Effect.provideService(Multipart.FieldMimeTypes, [])
  )
