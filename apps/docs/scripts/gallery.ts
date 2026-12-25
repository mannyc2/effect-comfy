/**
 * ComfyUI's template gallery (github.com/Comfy-Org/workflow_templates, MIT), at
 * one commit. What the build takes of it is kept in `.generated/gallery`.
 */
import { Array, Config, Context, Effect, FileSystem, Layer, Path, Schedule, Schema } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import { folder as written, writeWhole } from "./files.ts"

/** The commit that the collection is read from. A newer one is a change to look at, so it is set by hand. */
export const commit = "0b7d926a3ea5e40a26e930dae06813d79c572b45"

/** A file of the gallery couldn't be read. */
export class GalleryUnavailable extends Schema.TaggedError<GalleryUnavailable, { readonly brand: unique symbol }>()(
  "GalleryUnavailable",
  {
    file: Schema.String,
    cause: Schema.Defect()
  }
) {}

export class Gallery extends Context.Service<
  Gallery,
  { readonly read: (file: string) => Effect.Effect<Uint8Array, GalleryUnavailable> }
>()("docs/Gallery") {}

/** A copy of the gallery's `templates` folder. */
const folder = (from: string) =>
  Layer.effect(
    Gallery,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      return Gallery.of({
        read: (file) =>
          Effect.mapError(fs.readFile(path.join(from, file)), (cause) => new GalleryUnavailable({ file, cause }))
      })
    })
  )

/** GitHub's copy, each file fetched once. */
const github = Layer.effect(
  Gallery,
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const kept = path.join(written, "gallery", commit)
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const fetched = Effect.fnUntraced(
      function* (file: string) {
        const response = yield* client.get(
          `https://raw.githubusercontent.com/Comfy-Org/workflow_templates/${commit}/templates/${file}`
        )
        const bytes = new Uint8Array(yield* response.arrayBuffer)
        yield* writeWhole(path.join(kept, file), bytes)
        return bytes
      },
      Effect.provideService(FileSystem.FileSystem, fs),
      Effect.provideService(Path.Path, path)
    )
    return Gallery.of({
      read: (file) =>
        fs.readFile(path.join(kept, file)).pipe(
          Effect.catch(() => Effect.retry(fetched(file), { times: 4, schedule: Schedule.exponential("400 millis") })),
          Effect.mapError((cause) => new GalleryUnavailable({ file, cause }))
        )
    })
  })
).pipe(Layer.provide(FetchHttpClient.layer))

/** The copy that `DOCS_GALLERY` names, or else GitHub's. */
export const layer = Layer.unwrap(
  Effect.map(Config.String("DOCS_GALLERY").pipe(Config.withDefault("")), (from) =>
    from === "" ? github : folder(from)
  )
)

export const Entry = Schema.Struct({
  name: Schema.String,
  title: Schema.String,
  description: Schema.String,
  mediaSubtype: Schema.String,
  date: Schema.String,
  usage: Schema.Int,
  tags: Schema.Array(Schema.String),
  models: Schema.optionalKey(Schema.Array(Schema.String)),
  size: Schema.optionalKey(Schema.Finite),
  openSource: Schema.optionalKey(Schema.Boolean),
  /** Who made it, or `ComfyUI`. */
  username: Schema.optionalKey(Schema.String)
})
export type Entry = typeof Entry.Type

const Index = Schema.fromJsonString(
  Schema.Array(Schema.Struct({ title: Schema.String, templates: Schema.Array(Entry) }))
)

/** Where someone can see a template of the gallery. */
export const hrefOf = (name: string): string =>
  `https://github.com/Comfy-Org/workflow_templates/blob/${commit}/templates/${name}.json`

/** The workflows that run on your own machine, each with the group it is shown in first. */
export const entries = Effect.gen(function* () {
  const gallery = yield* Gallery
  const groups = yield* Schema.decodeEffect(Index)(new TextDecoder().decode(yield* gallery.read("index.json")))
  const listed = Array.flatMap(groups, ({ templates, title }) =>
    Array.map(templates, (entry) => ({ entry, group: title }))
  )
  const open = Array.filter(listed, ({ entry }) => entry.openSource !== false)
  return Array.dedupeWith(open, (one, other) => one.entry.name === other.entry.name)
})
