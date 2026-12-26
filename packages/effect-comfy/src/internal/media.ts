/**
 * Detects media MIME types from magic bytes first, falling back to `effect/http`
 * `Mime.getType`. Shared by `ComfyHost`'s image proxy, MCP image content blocks
 * and the extensions of `ComfyUploads`' content names.
 */
import { Array, Bytes, Option, Record, String } from "effect"
import { Mime } from "effect/http"

const signatures: ReadonlyArray<readonly [mimeType: string, bytes: Uint8Array, offset?: number]> = [
  ["image/png", new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ["image/jpeg", new Uint8Array([0xff, 0xd8, 0xff])],
  // GIF87a and GIF89a
  ["image/gif", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x37, 0x61])],
  ["image/gif", new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61])]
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

// The extension a file of each type the bytes give away is named with.
const extensions: Readonly<Record<string, string>> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/gif": "gif",
  "image/webp": "webp"
}

/** The extension of an image whose bytes say what it is (PNG, JPEG, GIF or WebP), such as `png`. */
export const imageExtension = (bytes: Uint8Array): Option.Option<string> =>
  Option.flatMap(sniffBytes(bytes), (mimeType) => Record.get(extensions, mimeType))

const fromFilename = (filename: string): Option.Option<string> =>
  Option.orElse(Mime.getType(filename), () =>
    String.endsWith(String.toLowerCase(filename), ".flac") ? Option.some("audio/flac") : Option.none()
  )

/** Best-effort MIME type for bytes ComfyUI served, defaulting to `application/octet-stream`. */
export const mimeTypeOf = (bytes: Uint8Array, filename?: string): string =>
  Option.getOrElse(
    Option.orElse(sniffBytes(bytes), () => (filename === undefined ? Option.none() : fromFilename(filename))),
    () => "application/octet-stream"
  )

/** Whether a MIME type is an image; one `mimeTypeOf` read from the bytes alone is one that model providers take. */
export const isImageMimeType = (mimeType: string): boolean => String.startsWith(mimeType, "image/")
