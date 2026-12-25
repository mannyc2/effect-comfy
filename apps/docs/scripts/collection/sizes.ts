/**
 * How large the model files are, by what Hugging Face lists of the folders that
 * they are in. That says it also of files that only some may download.
 * `workflows/sizes.json` keeps the answers, so a build asks only about a file
 * that is new, and adds it there.
 */
import { Array, Console, Effect, FileSystem, Option, Record, Schedule, Schema, String } from "effect"
import { FetchHttpClient, HttpClient } from "effect/http"
import type { ModelFile } from "../../src/data/RecipePage.ts"
import { writeWhole } from "../files.ts"

/** Bytes, by the address of the file. */
export type Sizes = Readonly<Record<string, number>>

const file = "workflows/sizes.json"
const Kept = Schema.fromJsonString(Schema.Record(Schema.String, Schema.Int), { space: 2 })

interface Place {
  readonly url: string
  /** The address that lists what is in the file's folder. */
  readonly folder: string
  readonly path: string
}

const placeOf = ({ url = "" }: ModelFile): Option.Option<Place> =>
  Option.map(
    Option.fromNullishOr(/^https:\/\/huggingface\.co\/([^/]+\/[^/]+)\/(?:resolve|blob)\/([^/]+)\/([^?]+)/.exec(url)),
    ([, repository = "", revision = "", path = ""]) => ({
      url,
      folder: `https://huggingface.co/api/models/${repository}/tree/${revision}/${String.replace(path, /\/?[^/]+$/, "")}`,
      path: decodeURIComponent(path)
    })
  )

const Listed = Schema.Array(Schema.Struct({ path: Schema.String, size: Schema.Int }))

const listed = Effect.fnUntraced(
  function* (folder: string) {
    const client = HttpClient.filterStatusOk(yield* HttpClient.HttpClient)
    const response = yield* client.get(folder)
    return yield* Schema.decodeUnknownEffect(Listed)(yield* response.json)
  },
  Effect.retry({ times: 3, schedule: Schedule.exponential("1 second") }),
  // The workflows with a file from there have the size of all their files.
  (listing, folder) =>
    Effect.catch(listing, () => Effect.as(Console.warn(`Nothing says how large the files in ${folder} are.`), []))
)

/** The sizes of all these files, as far as someone says them. */
export const sizesOf = Effect.fnUntraced(function* (models: ReadonlyArray<ModelFile>) {
  const fs = yield* FileSystem.FileSystem
  const kept = yield* Schema.decodeEffect(Kept)(yield* fs.readFileString(file))
  const missing = Array.filter(
    Array.getSomes(Array.map(models, (each) => placeOf(each))),
    ({ url }) => !Record.has(kept, url)
  )
  const folders = Record.toEntries(Array.groupBy(missing, ({ folder }) => folder))
  const found = yield* Effect.forEach(
    folders,
    ([folder, places]) =>
      Effect.map(listed(folder), (files) =>
        Array.getSomes(
          Array.map(places, ({ path, url }) =>
            Option.map(
              Array.findFirst(files, (each) => each.path === path),
              ({ size }) => [url, size] as const
            )
          )
        )
      ),
    { concurrency: 4 }
  )
  if (Array.isReadonlyArrayEmpty(Array.flatten(found))) {
    return kept
  }
  const all = Array.sortWith([...Record.toEntries(kept), ...Array.flatten(found)], ([url]) => url, String.Order)
  const sizes = Record.fromEntries(all)
  yield* writeWhole(file, new TextEncoder().encode(`${yield* Schema.encodeEffect(Kept)(sizes)}\n`))
  return sizes
}, Effect.provide(FetchHttpClient.layer))

/** These files, each with its size if it is known. */
export const sized = (models: ReadonlyArray<ModelFile>, sizes: Sizes): ReadonlyArray<ModelFile> =>
  Array.map(models, (model) => ({
    ...model,
    ...Record.getSomes({ bytes: Option.flatMap(Option.fromUndefinedOr(model.url), (url) => Record.get(sizes, url)) })
  }))

/** The size of all these files, if each has one. */
export const allOf = (models: ReadonlyArray<ModelFile>): Option.Option<number> =>
  Option.map(Option.all(Array.map(models, ({ bytes }) => Option.fromUndefinedOr(bytes))), (all) =>
    Array.reduce(all, 0, (sum, each) => sum + each)
  )
