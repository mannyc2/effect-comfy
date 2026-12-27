/**
 * Which of an upload's recorded holders to go by. `PromptDirectory` knows a
 * backend by its id, and another machine may take that over: a rented GPU that
 * joins under the name of one that left, or an address that changed. Its disk is
 * another too, so what was recorded for the id before says nothing of it.
 *
 * Such a holder still counts when there is no other: it may be the same machine,
 * back with its disk, and then it is the only one that can give the file.
 */
import { Array, Cache, Effect, Option } from "effect"
import type { ImageRef } from "../../ComfySchema.ts"
import type { BackendId } from "../PoolSchema.ts"
import type { PromptDirectory } from "../PromptDirectory.ts"
import { canonicalRef } from "./uploads.ts"

// Beyond these, the oldest is forgotten, and copied there once more when needed.
const CAPACITY = 50_000

interface FileHolders {
  /** Notes that the server `id` names now was given `file`. */
  readonly given: (file: ImageRef, id: BackendId) => Effect.Effect<void>
  /** Those of `recorded` that have `file`, or else all of them. */
  readonly believed: (
    file: ImageRef,
    recorded: Array.NonEmptyReadonlyArray<BackendId>
  ) => Effect.Effect<Array.NonEmptyReadonlyArray<BackendId>>
}

type ServerOf = (id: BackendId) => Effect.Effect<Option.Option<number>>

const makeFileHolders = (serverOf: ServerOf): Effect.Effect<FileHolders> =>
  Effect.map(
    Cache.make({
      capacity: CAPACITY,
      lookup: (_: { readonly file: ImageRef; readonly server: number }) => Effect.void
    }),
    (gifts) => ({
      given: (file, id) =>
        Effect.flatMap(serverOf(id), (server) =>
          file.type === "input" && Option.isSome(server) && server.value > 0
            ? Cache.set(gifts, { file, server: server.value }, undefined)
            : Effect.void
        ),
      believed: Effect.fnUntraced(function* (file, recorded) {
        // An output's holders each have a file of their own by that name.
        if (file.type !== "input") {
          return recorded
        }
        const having = yield* Effect.filter(
          recorded,
          Effect.fnUntraced(function* (id) {
            const server = yield* serverOf(id)
            return (
              Option.isSome(server) && (server.value === 0 || (yield* Cache.has(gifts, { file, server: server.value })))
            )
          })
        )
        return Array.isReadonlyArrayNonEmpty(having) ? having : recorded
      })
    })
  )

/**
 * `directory` as a pool goes by it: with one ref for one file, and without the
 * holders that are gone. ComfyUI answers an upload with the subfolder as it was
 * sent (`pets/`), and a run names the file `pets/cat.png`. `serverOf` gives the
 * number of the server an id names, 0 for one the pool started with. Each method
 * is called on `directory` itself, which may be a class instance whose methods
 * live on its prototype.
 */
export const poolDirectory = (directory: PromptDirectory, serverOf: ServerOf): Effect.Effect<PromptDirectory> =>
  Effect.map(makeFileHolders(serverOf), (fileHolders) => {
    const getArtifact = (ref: ImageRef) => {
      const file = canonicalRef(ref)
      return Effect.flatMap(directory.getArtifact(file), (found) =>
        Effect.transposeOption(
          Option.map(found, ({ holders, version }) =>
            Effect.map(fileHolders.believed(file, holders), (believed) => ({ holders: believed, version }))
          )
        )
      )
    }
    return {
      getOrReserve: (promptId, choose) => directory.getOrReserve(promptId, choose),
      get: (promptId) => directory.get(promptId),
      set: (promptId, owner) => directory.set(promptId, owner),
      release: (promptId, backendId) => directory.release(promptId, backendId),
      evict: (promptId, backendId) => directory.evict(promptId, backendId),
      recordArtifact: (ref, backendId) => {
        const file = canonicalRef(ref)
        return Effect.andThen(directory.recordArtifact(file, backendId), fileHolders.given(file, backendId))
      },
      recordCopy: (ref, version, to) => {
        const file = canonicalRef(ref)
        return Effect.andThen(directory.recordCopy(file, version, to), fileHolders.given(file, to))
      },
      getArtifact,
      locateArtifact: (ref) =>
        Effect.map(getArtifact(ref), (found) =>
          Option.match(found, { onNone: () => [], onSome: ({ holders }) => holders })
        )
    }
  })
