/** The pictures of the collection as the pages show them. Making one takes a while, so each is kept by what it was made from. */
import { Effect, FileSystem, Option, Path } from "effect"
import { Digest } from "effect/crypto"
import { folder, writeWhole } from "../files.ts"
import { sizeOf, still } from "./still.ts"

const pictureOf = Effect.fnUntraced(function* (picture: Uint8Array, longest: number) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { digestHex } = yield* Digest.Digest
  const file = path.join(folder, "pictures", `${yield* digestHex(Digest.sha256, picture)}-${longest}.webp`)
  const kept = yield* Effect.option(fs.readFile(file))
  if (Option.isSome(kept)) {
    return { bytes: kept.value, ...(yield* sizeOf(kept.value)) }
  }
  const made = yield* still(picture, longest)
  yield* writeWhole(file, made.bytes)
  return made
})

/** A picture at the three sizes that pages show it in. */
export const picturesOf = (picture: Uint8Array) =>
  Effect.all({ tiny: pictureOf(picture, 112), small: pictureOf(picture, 320), large: pictureOf(picture, 960) }).pipe(
    Effect.provide(Digest.layerWebCrypto)
  )
