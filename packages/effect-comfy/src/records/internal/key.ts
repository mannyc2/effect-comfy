/** The key of a folder of records, and the marks that are made with it. */
import { Effect, FileSystem, Option, Path, Result, String } from "effect"
import { Mac } from "effect/crypto"
import { Hex } from "effect/encoding"
import { secureRandom } from "../../internal/random.ts"
import type { Marker } from "../RunRecords.ts"
import { keyFile, temporary } from "./files.ts"
import { markPrefix } from "./hiding.ts"

const keyBytes = 32
const encoder = new TextEncoder()

const markerOf = Effect.fnUntraced(function* (mac: Mac.Mac["Service"], bytes: Uint8Array): Effect.fn.Return<Marker> {
  const key = yield* Effect.orDie(Mac.key(Mac.hmacSha256, bytes))
  const digits = (text: string, count: number) =>
    Effect.map(Effect.orDie(mac.sign(key, encoder.encode(text))), (signed) =>
      String.slice(Hex.encode(signed), 0, count)
    )
  return {
    id: yield* digits("effect-comfy/records/key", 8),
    mark: (text) => Effect.map(digits(text, 12), (marked) => `${markPrefix}${marked}`)
  }
})

/**
 * The `marker` of a folder marks texts with its key, which is made when there is none.
 * When it cannot be kept, or no folder is known, a key takes its place that is
 * used once.
 */
export const makeMarker = Effect.fnUntraced(function* (
  directory: Option.Option<string>,
  makeFolder: (at: string) => ReturnType<FileSystem.FileSystem["makeDirectory"]>
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const mac = yield* Mac.Mac
  const random = yield* secureRandom

  // None when there is no such file, or an empty one, as a full disk can leave
  // one. It fails for one that cannot be read or holds something else: that may
  // be someone's own, or a key that other records are marked with.
  const readKey = (file: string) =>
    fs.readFileString(file).pipe(
      Effect.catchReason("PlatformError", "NotFound", () => Effect.succeed("")),
      Effect.flatMap((text) =>
        String.isEmpty(text)
          ? Effect.succeedNone
          : Effect.asSome(
              Effect.fromOption(
                Option.filter(Result.getSuccess(Hex.decode(String.trim(text))), (bytes) => bytes.length === keyBytes)
              )
            )
      )
    )

  // Several runs can be the first at once: `link` lets one of them make the
  // key, since it never replaces a file, and the others read that one. An empty
  // file is replaced, and so is none at all, in a file system without links.
  const makeKey = Effect.fnUntraced(function* (at: string, file: string) {
    const bytes = yield* random.randomBytes(keyBytes)
    const unfinished = path.join(at, temporary(`${keyFile}-${Hex.encode(yield* random.randomBytes(4))}`))
    yield* makeFolder(at)
    return yield* Effect.gen(function* () {
      yield* fs.writeFileString(unfinished, Hex.encode(bytes), { mode: 0o600 })
      yield* Effect.ignore(fs.link(unfinished, file))
      if (Option.isNone(yield* readKey(file))) {
        yield* fs.rename(unfinished, file)
      }
      return Option.getOrElse(yield* readKey(file), () => bytes)
    }).pipe(Effect.ensuring(Effect.ignore(fs.remove(unfinished, { force: true }))))
  })

  const keyIn = Effect.fnUntraced(function* (at: string) {
    const file = path.join(at, keyFile)
    const found = yield* readKey(file)
    return Option.isSome(found) ? found.value : yield* makeKey(at, file)
  })

  const marker = Effect.fromOption(directory).pipe(
    Effect.flatMap((at) => keyIn(at)),
    Effect.catch(() => random.randomBytes(keyBytes)),
    Effect.flatMap((bytes) => markerOf(mac, bytes))
  )
  return { marker }
})
