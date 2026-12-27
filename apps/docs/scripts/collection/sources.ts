/**
 * Every workflow of the collection as it was found: those of ComfyUI's gallery,
 * and the ones made for this site. One with a custom node, or with one that is
 * newer than the recorded ComfyUI, has no code to show and is left out.
 */
import { Array, Effect, FileSystem, Option, Record, Schema, String } from "effect"
import { type ApiWorkflow, EditorWorkflow } from "effect-comfy/workflow"
import { Task } from "../../src/data/Collection.ts"
import type { Specs } from "../../src/engine/code.ts"
import * as Gallery from "../gallery.ts"
import { taskOf } from "../../src/describe/task.ts"
import { type Sizes, sizesIn } from "./sizes.ts"
import { familyOf, taskOf as taskSaid } from "./tasks.ts"

export interface Source {
  readonly id: string
  readonly template: Option.Option<string>
  /** Who made it, if the gallery names someone. */
  readonly by: Option.Option<string>
  readonly title: string
  readonly summary: string
  readonly task: Task
  readonly family: Option.Option<string>
  readonly date: string
  readonly opened: number
  /** The size of its model files as the gallery has it, which counts some that nothing loads. */
  readonly bytes: Option.Option<number>
  /** What its notes say of the size of single files. */
  readonly sizes: Sizes
  readonly picture: Uint8Array
  readonly editor: EditorWorkflow.EditorWorkflow
  /** What runs. */
  readonly workflow: ApiWorkflow.ApiWorkflow
}

/** What is said here in place of what the gallery says. */
const Words = Schema.fromJsonString(
  Schema.Record(
    Schema.String,
    Schema.Struct({
      id: Schema.optionalKey(Schema.String),
      title: Schema.optionalKey(Schema.String),
      summary: Schema.optionalKey(Schema.String),
      bytes: Schema.optionalKey(Schema.Finite)
    })
  )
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

/**
 * The gallery describes at length. The first sentence says what it is, unless
 * it only says what to give it, or next to nothing.
 */
export const summaryOf = (description: string): string => {
  const [first = description, second] = Array.map(
    Array.fromIterable(String.matchAll(description, /[\s\S]+?(?:[.!?](?=\s|$)|$)/g)),
    ([sentence]) => String.trim(sentence)
  )
  return second !== undefined && second !== "" && (first.length < 36 || /^(?:Upload|Input) /.test(first))
    ? `${first} ${second}`
    : first
}

/** A saved workflow, unless it has a node that nobody here knows. */
const opened = Effect.fnUntraced(function* (text: string, specs: Specs) {
  const editor = yield* EditorWorkflow.decode(yield* decodeJson(text))
  return Option.map(yield* Effect.option(EditorWorkflow.toApi(editor, specs)), (workflow) => ({
    editor,
    workflow,
    sizes: sizesIn(text)
  }))
})

const own = Effect.fnUntraced(function* (id: string, specs: Specs) {
  const fs = yield* FileSystem.FileSystem
  const { bytes, family, ...about } = yield* Schema.decodeEffect(About)(
    yield* fs.readFileString(`workflows/${id}/about.json`)
  )
  const source: Source = {
    id,
    template: Option.none(),
    by: Option.none(),
    ...about,
    bytes: Option.some(bytes),
    family: Option.some(family),
    opened: 0,
    picture: yield* fs.readFile(`workflows/${id}/result.jpg`),
    ...(yield* Effect.fromOption(yield* opened(yield* fs.readFileString(`workflows/${id}/workflow.json`), specs)))
  }
  return source
})

export const sources = Effect.fnUntraced(function* (specs: Specs) {
  const fs = yield* FileSystem.FileSystem
  const gallery = yield* Gallery.Gallery
  const words = yield* Schema.decodeEffect(Words)(yield* fs.readFileString("workflows/words.json"))
  // Two of the gallery's names can come to one id here. The words keep theirs, and the other has its title's.
  const taken = new Set(Array.map(Record.values(words), ({ id }) => id))
  const found = yield* Effect.forEach(
    yield* Gallery.entries,
    Effect.fnUntraced(function* ({ entry, group }) {
      const { date, description, mediaSubtype, name, size, title, usage, username } = entry
      const listed = { ...entry, group }
      const said = Option.getOrUndefined(Record.get(words, name))
      const text = new TextDecoder().decode(yield* gallery.read(`${name}.json`))
      const file = yield* opened(text, specs)
      if (Option.isNone(file)) {
        return Option.none<Source>()
      }
      const id = idOf(name)
      const source: Source = {
        id: taken.has(id) ? slug(title) : id,
        template: Option.some(name),
        by: Option.filter(Option.fromUndefinedOr(username), (maker) => maker !== "ComfyUI"),
        title: short(title),
        summary: summaryOf(description),
        ...said,
        task: taskOf(file.value.workflow, taskSaid(listed)),
        family: familyOf(listed),
        date,
        opened: usage,
        bytes: Option.fromUndefinedOr(said?.bytes ?? size),
        picture: yield* gallery.read(`${name}-1.${mediaSubtype}`),
        ...file.value
      }
      return Option.some(source)
    }),
    { concurrency: 8 }
  )
  // The other folders there are of pictures alone.
  const folders = Array.filter(yield* fs.readDirectory("workflows"), (name) => !String.endsWith(name, ".json"))
  const made = yield* Effect.filter(folders, (id) => fs.exists(`workflows/${id}/about.json`))
  return [...(yield* Effect.forEach(made, (id) => own(id, specs))), ...Array.getSomes(found)]
})
