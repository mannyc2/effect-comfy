/**
 * A `multipart/form-data` body written as it is sent, rather than built
 * whole in a `FormData`. It encodes a form as the HTML standard has `fetch`
 * encode one, so ComfyUI stores a file sent this way under the name it gives
 * the same file sent as `FormData`.
 */
import { Array, pipe, Stream, String } from "effect"

const utf8 = new TextEncoder()

// A line break or a quote would end the name early, so the standard escapes
// them; any other character goes as UTF-8.
const escapeName = (name: string): string =>
  pipe(name, String.replaceAll("\n", "%0A"), String.replaceAll("\r", "%0D"), String.replaceAll('"', "%22"))

// The standard sends every line break in a text value as CRLF.
const normalizeLineBreaks = (value: string): string => String.replace(value, /\r\n|\r|\n/g, "\r\n")

/** A form's text fields, then one file, which is streamed. */
export interface Form<E> {
  readonly fields: ReadonlyArray<readonly [name: string, value: string]>
  readonly file: {
    readonly name: string
    readonly filename: string
    readonly content: Stream.Stream<Uint8Array, E>
  }
}

/** The `Content-Type` of a body written with `boundary`. */
export const contentType = (boundary: string): string => `multipart/form-data; boundary=${boundary}`

/**
 * The body of `form`, its parts divided by `boundary`, which must appear in
 * none of them: a random one does not.
 */
export const body = <E>(boundary: string, form: Form<E>): Stream.Stream<Uint8Array, E> => {
  const fields = Array.map(
    form.fields,
    ([name, value]) =>
      `--${boundary}\r\nContent-Disposition: form-data; name="${escapeName(name)}"\r\n\r\n${normalizeLineBreaks(value)}\r\n`
  )
  const fileHeader =
    `--${boundary}\r\nContent-Disposition: form-data; name="${escapeName(form.file.name)}"; ` +
    `filename="${escapeName(form.file.filename)}"\r\nContent-Type: application/octet-stream\r\n\r\n`
  return Stream.concat(
    Stream.make(utf8.encode(`${Array.join(fields, "")}${fileHeader}`)),
    Stream.concat(form.file.content, Stream.make(utf8.encode(`\r\n--${boundary}--\r\n`)))
  )
}
