/**
 * Where the nodes of each workflow go, kept from one build to the next. Finding
 * a layout is nearly all that a build of the pages takes, and it changes only
 * with the workflow or with the code that finds it.
 */
import { Array, Context, Effect, FileSystem, Layer, Path, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import type { EditorWorkflow } from "effect-comfy/workflow"
import { type Placements, Placements as PlacementsOf } from "../src/data/Placements.ts"
import { folder } from "./files.ts"

const library = "../../packages/effect-comfy/src/draw"
const own = "src/engine/placing.ts"

const fromJson = Schema.fromJsonString(PlacementsOf)
const text = Schema.encodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

export class Layouts extends Context.Service<
  Layouts,
  {
    /** The layout that was kept, or none. */
    readonly of: (editor: EditorWorkflow.EditorWorkflow) => Effect.Effect<Placements>
    readonly keep: (editor: EditorWorkflow.EditorWorkflow, placements: Placements) => Effect.Effect<void>
  }
>()("docs/Layouts") {}

export const layer = Layer.effect(
  Layouts,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const { digestHex } = yield* Digest.Digest
    const encoder = new TextEncoder()
    const names = Array.sort(
      Array.filter(yield* fs.readDirectory(library, { recursive: true }), (name) => String.endsWith(name, ".ts")),
      String.Order
    )
    const files = [...Array.map(names, (name) => path.join(library, name)), own]
    const code = yield* Effect.forEach(files, (file) => fs.readFileString(file), { concurrency: 8 })
    const version = yield* digestHex(Digest.sha256, encoder.encode(Array.join(code, "\n")))
    const kept = path.join(folder, "layouts", String.slice(version, 0, 16))
    yield* fs.makeDirectory(kept, { recursive: true })
    const fileOf = Effect.fnUntraced(function* (editor: EditorWorkflow.EditorWorkflow) {
      const key = yield* digestHex(Digest.sha256, encoder.encode(yield* Effect.orDie(text(editor))))
      return path.join(kept, `${key}.json`)
    })
    return Layouts.of({
      of: (editor) =>
        Effect.flatMap(fileOf(editor), (file) =>
          Effect.flatMap(fs.readFileString(file), (json) => Schema.decodeEffect(fromJson)(json))
        ).pipe(Effect.orElseSucceed((): Placements => ({}))),
      keep: Effect.fnUntraced(function* (editor, placements) {
        const json = yield* Schema.encodeEffect(fromJson)(placements)
        yield* fs.writeFileString(yield* fileOf(editor), json)
      }, Effect.orDie)
    })
  })
).pipe(Layer.provide(Digest.layerWebCrypto))
