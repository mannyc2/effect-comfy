/**
 * Which way up a photo is, from the EXIF data that a camera leaves in its file.
 */
import { Bytes, Option } from "effect"

const latin1 = new TextDecoder("latin1")
const exifPrefix = new TextEncoder().encode("Exif\0\0")

/**
 * The orientation tag (0x0112) in the first directory of TIFF data, with or
 * without the `Exif` that a JPEG puts before it: 1 to 8. None when it is not
 * there or says anything else, or when this is no TIFF data.
 */
export const exifOrientation = (exif: Uint8Array): Option.Option<number> => {
  const tiff =
    exif.length >= exifPrefix.length && Bytes.Equivalence(exif.subarray(0, exifPrefix.length), exifPrefix)
      ? exif.subarray(exifPrefix.length)
      : exif
  if (tiff.length < 8) {
    return Option.none()
  }
  const order = latin1.decode(tiff.subarray(0, 2))
  if (order !== "II" && order !== "MM") {
    return Option.none()
  }
  const little = order === "II"
  const data = new DataView(tiff.buffer, tiff.byteOffset, tiff.byteLength)
  if (data.getUint16(2, little) !== 42) {
    return Option.none()
  }
  const directory = data.getUint32(4, little)
  if (directory + 2 > tiff.length) {
    return Option.none()
  }
  const entries = data.getUint16(directory, little)
  for (let index = 0; index < entries; index++) {
    const entry = directory + 2 + index * 12
    if (entry + 12 > tiff.length) {
      return Option.none()
    }
    if (data.getUint16(entry, little) === 0x0112) {
      // One SHORT (3), as EXIF says, or LONG (4), which Pillow reads as well.
      // Of another type or count, the entry may hold an offset instead.
      const type = data.getUint16(entry + 2, little)
      if ((type !== 3 && type !== 4) || data.getUint32(entry + 4, little) !== 1) {
        return Option.none()
      }
      const value = type === 4 ? data.getUint32(entry + 8, little) : data.getUint16(entry + 8, little)
      return value >= 1 && value <= 8 ? Option.some(value) : Option.none()
    }
  }
  return Option.none()
}
