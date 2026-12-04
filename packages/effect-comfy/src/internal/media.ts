/**
 * Detects media MIME types from magic bytes first, falling back to `effect/http`
 * `Mime.getType`. Shared by `ComfyHost`'s image proxy and MCP image content blocks.
 */
import { Array, Bytes, Option, String } from "effect"
import { Mime } from "effect/http"

const signatures: ReadonlyArray<readonly [mimeType: string, bytes: Uint8Array, offset?: number]> = [
  ["image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47])],
  ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff])],
  ["image/gif", new Uint8Array([0x47, 0x49, 0x46, 0x38])]
]

const riff = new Uint8Array([0x52, 0x49, 0x46, 0x46])
const webp = new Uint8Array([0x57, 0x45, 0x42, 0x50])

const hasAt = (bytes: Uint8Array, target: Uint8Array, offset = 0): boolean =>
  bytes.length >= offset + target.length && Bytes.Equivalence(bytes.subarray(offset, offset + target.length), target)

const sniffBytes = (bytes: Uint8Array): Option.Option<string> =>
  Option.orElse(
    Option.map(
      Array.findFirst(signatures, ([, sig, offset]) => hasAt(bytes, sig, offset)),
      ([mimeType]) => mimeType
    ),
    () => (hasAt(bytes, riff, 0) && hasAt(bytes, webp, 8) ? Option.some("image/webp") : Option.none())
  )

const fromFilename = (filename: string): Option.Option<string> =>
  Option.orElse(Mime.getType(filename), () =>
    String.endsWith(".flac")(String.toLowerCase(filename)) ? Option.some("audio/flac") : Option.none()
  )

/** Best-effort MIME type for bytes ComfyUI served, defaulting to `application/octet-stream`. */
export const mimeTypeOf = (bytes: Uint8Array, filename?: string): string =>
  Option.getOrElse(
    Option.orElse(sniffBytes(bytes), () => (filename === undefined ? Option.none() : fromFilename(filename))),
    () => "application/octet-stream"
  )

/** Whether a MIME type is an image that MCP image content blocks can carry. */
export const isImageMimeType = (mimeType: string): boolean => String.startsWith("image/")(mimeType)
