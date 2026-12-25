/** Every workflow of the collection as it was found: ComfyUI's gallery, and the ones made for this site. */
import { Array, Effect, FileSystem, HashSet, Option, Record, Schema, String } from "effect"
import { type ApiWorkflow, EditorWorkflow } from "effect-comfy/workflow"
import { Task } from "../../src/data/Collection.ts"
import type { Specs } from "../../src/engine/code.ts"
import * as Gallery from "../gallery.ts"
import { familyOf, taskOf } from "./tasks.ts"

export interface Source {
  readonly id: string
  readonly template: Option.Option<string>
  readonly title: string
  readonly summary: string
  readonly task: Task
  readonly family: Option.Option<string>
  readonly date: string
  readonly opened: number
  readonly bytes: number
  readonly picture: Uint8Array
  readonly editor: EditorWorkflow.EditorWorkflow
  /** What runs. One with a custom node that no recording has can't be told. */
  readonly workflow: Option.Option<ApiWorkflow.Nodes>
}

const Words = Schema.fromJsonString(
  Schema.Record(Schema.String, Schema.Struct({ id: Schema.String, title: Schema.String, summary: Schema.String }))
)

const About = Schema.fromJsonString(
  Schema.Struct({
    title: Schema.String,
    summary: Schema.String,
    task: Task,
    family: Schema.String,
    date: Schema.String,
    bytes: Schema.Finite
  })
)

const decodeJson = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))

const slug = (text: string): string =>
  String.replaceAll(String.replaceAll(String.toLowerCase(text), /[^a-z0-9]+/g, "-"), /^-|-$/g, "")

const idOf = (name: string): string => String.replace(slug(name), /^(?:image|video|audio|templates?|3d|utility)-/, "")

// The page is about one task already, so a title needn't end with it.
const short = (title: string): string =>
  String.replace(
    String.replaceAll(title, "Flux.1", "FLUX.1"),
    /:\s*(?:text to (?:image|video|speech|music)|image (?:edit|upscale)(?:ing)?|image to (?:image|video|model|3d)|reference to video)$/i,
    ""
  )

// The gallery describes at length. The first sentence says what it is.
const firstSentence = (text: string): string =>
  Option.match(Option.fromNullishOr(/^[\s\S]*?[.!?](?=\s|$)/.exec(text)), {
    onNone: () => text,
    onSome: ([sentence]) => sentence
  })

const opened = Effect.fnUntraced(function* (text: string, specs: Specs) {
  const editor = yield* EditorWorkflow.decode(yield* decodeJson(text))
  return { editor, workflow: yield* Effect.option(EditorWorkflow.toApi(editor, specs)) }
})

const own = Effect.fnUntraced(function* (id: string, specs: Specs) {
  const fs = yield* FileSystem.FileSystem
  const { family, ...about } = yield* Schema.decodeEffect(About)(yield* fs.readFileString(`workflows/${id}/about.json`))
  const source: Source = {
    id,
    template: Option.none(),
    ...about,
    family: Option.some(family),
    opened: 0,
    picture: yield* fs.readFile(`workflows/${id}/result.jpg`),
    ...(yield* opened(yield* fs.readFileString(`workflows/${id}/workflow.json`), specs))
  }
  return source
})

export const sources = Effect.fnUntraced(function* (specs: Specs) {
  const fs = yield* FileSystem.FileSystem
  const gallery = yield* Gallery.Gallery
  const words = yield* Schema.decodeEffect(Words)(yield* fs.readFileString("workflows/words.json"))
  const found = yield* Effect.forEach(
    yield* Gallery.entries,
    Effect.fnUntraced(function* ({ entry, group }) {
      const { date, description, mediaSubtype, name, size = 0, title, usage } = entry
      const listed = { ...entry, group }
      const source: Source = {
        id: idOf(name),
        template: Option.some(name),
        title: short(title),
        summary: firstSentence(description),
        ...Option.getOrUndefined(Record.get(words, name)),
        task: taskOf(listed),
        family: familyOf(listed),
        date,
        opened: usage,
        bytes: size,
        picture: yield* gallery.read(`${name}-1.${mediaSubtype}`),
        ...(yield* opened(new TextDecoder().decode(yield* gallery.read(`${name}.json`)), specs))
      }
      return { source, title }
    }),
    { concurrency: 8 }
  )
  // Two of the gallery's names can come to one id here. The words above keep theirs, and the other has its title's.
  const taken = HashSet.fromIterable(Array.map(Record.values(words), ({ id }) => id))
  const named = Array.map(found, ({ source, title }) =>
    HashSet.has(taken, source.id) && !Option.exists(source.template, (name) => Record.has(words, name))
      ? { ...source, id: slug(title) }
      : source
  )
  // The other folders there are of pictures alone.
  const folders = Array.filter(yield* fs.readDirectory("workflows"), (name) => !String.endsWith(name, ".json"))
  const made = yield* Effect.filter(folders, (id) => fs.exists(`workflows/${id}/about.json`))
  return [...(yield* Effect.forEach(made, (id) => own(id, specs))), ...named]
})
