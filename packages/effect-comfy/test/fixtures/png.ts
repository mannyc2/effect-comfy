/**
 * PNG files built in the test, holding only the chunks a test needs.
 */
import { Array } from "effect"

export const ascii = (text: string) => new TextEncoder().encode(text)

/** One chunk: length, type, data, and a CRC the reader does not check. */
export const chunk = (type: string, data: Uint8Array) => {
  const bytes = new Uint8Array(12 + data.length)
  new DataView(bytes.buffer).setUint32(0, data.length)
  bytes.set(ascii(type), 4)
  bytes.set(data, 8)
  return bytes
}

/** A `tEXt` chunk, as ComfyUI's SaveImage writes them. */
export const text = (keyword: string, value: string) => chunk("tEXt", ascii(`${keyword}\0${value}`))

/** The signature, the chunks given, and `IEND`. */
export const png = (...chunks: ReadonlyArray<Uint8Array>) => {
  const parts = [new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), ...chunks, chunk("IEND", ascii(""))]
  const bytes = new Uint8Array(Array.reduce(parts, 0, (total, part) => total + part.length))
  Array.reduce(parts, 0, (offset, part) => {
    bytes.set(part, offset)
    return offset + part.length
  })
  return bytes
}
