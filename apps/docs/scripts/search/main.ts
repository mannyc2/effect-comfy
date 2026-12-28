/** Writes what the search finds, from what the other scripts wrote. */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Effect, FileSystem, Option, Record, Schema, String } from "effect"
import { NodeSpec } from "effect-comfy/workflow"
import { Collection, type Task } from "../../src/data/Collection.ts"
import {
  CommandsData,
  ErrorsData,
  Index,
  LayersData,
  type Listed,
  Listing,
  type Sentence
} from "../../src/reference/Data.ts"
import { DocsRoute } from "../../src/routes.ts"
import { type AreaId, Entries, type Entry } from "../../src/search/Entry.ts"
import { NodeIndex } from "../../src/tools/nodes/Data.ts"
import { folder, publishData } from "../files.ts"
import { firstSentence } from "../reference/docs.ts"

const data = `${folder}/public/data`

const read = Effect.fnUntraced(function* <A, I>(name: string, schema: Schema.Codec<A, I>) {
  const fs = yield* FileSystem.FileSystem
  return yield* Schema.decodeEffect(Schema.fromJsonString(schema))(yield* fs.readFileString(`${data}/${name}.json`))
})

/** As many characters as a row has room for. */
const longest = 110

const short = (text: string): string => {
  const line = String.trim(String.replace(text, /\s+/g, " "))
  return line.length <= longest
    ? line
    : `${String.replace(String.slice(line, 0, longest), /[\s,;:(]+\S*$/, "")}\u{2026}`
}

const plain = (sentence: Sentence): string =>
  short(
    Array.join(
      Array.map(sentence, ({ text }) => text),
      ""
    )
  )

const said = (says: string): Partial<Entry> => (says === "" ? {} : { says })

const pages: ReadonlyArray<Entry> = [
  { title: "Workflows", section: "", href: DocsRoute.Workflows.href(), says: "Workflows of ComfyUI, with their code." },
  {
    title: "Nodes",
    section: "Tools",
    href: DocsRoute.ToolNodes.href(),
    words: "types find",
    says: "ComfyUI's nodes, by what they take and give."
  },
  { title: "Guides", section: "", href: DocsRoute.Guides.href(), says: "From the first picture on." },
  {
    title: "Reference",
    section: "",
    href: DocsRoute.Reference.href(),
    isWhole: true,
    about: "api, exports, modules",
    says: "Every export, found by its name or by its type."
  },
  {
    title: "Errors",
    section: "Reference",
    href: DocsRoute.Errors.href(),
    isWhole: true,
    about: "TaggedError, exceptions, catch",
    says: "Everything that can go wrong, and how to answer it."
  },
  {
    title: "Layers",
    section: "Reference",
    href: DocsRoute.Layers.href(),
    isWhole: true,
    about: "services, provide",
    says: "Put together what your program needs."
  },
  {
    title: "The comfy command",
    section: "Reference",
    href: DocsRoute.Commands.href(),
    isWhole: true,
    about: "cli, terminal, shell",
    says: "Every command with its flags."
  }
]

/** The modules, and what is in them. An error has an area of its own. */
const exportsOf = ({ entries }: Index, { exports }: Listing): ReadonlyArray<Entry> => {
  const modules = Array.flatMap(entries, ({ from, id, modules: own }) =>
    Array.map(own, ({ name, says }) => ({
      title: name,
      section: from,
      href: DocsRoute.Module.href({ params: { entry: id, module: name } }),
      words: "module",
      isWhole: true,
      ...said(plain(says))
    }))
  )
  // One that is called as its module is found with that.
  const namesakes = new Set(Array.map(modules, ({ href, title }) => `${href}#${title}`))
  return [
    ...modules,
    ...Array.flatMap(exports, ({ from, kind, name, says, to }) =>
      kind === "error" || namesakes.has(to)
        ? []
        : [{ title: name, section: from, href: to, words: kind, ...said(plain(says)) }]
    )
  ]
}

const errorsOf = ({ mishaps }: ErrorsData): ReadonlyArray<Entry> =>
  Array.flatMap(mishaps, ({ errors, title }) =>
    Array.map(errors, ({ docs, id, name }) => ({
      title: name,
      section: title,
      href: `${DocsRoute.Errors.href()}#${id}`,
      words: "error",
      ...said(plain(firstSentence(docs)))
    }))
  )

const commandsOf = ({ groups }: CommandsData): ReadonlyArray<Entry> =>
  Array.flatMap(groups, ({ commands, title }) =>
    Array.map(commands, ({ docs, id, name }) => ({
      title: `comfy ${name}`,
      own: name,
      section: title,
      href: `${DocsRoute.Commands.href()}#${id}`,
      ...said(plain(firstSentence(docs)))
    }))
  )

const questions = [
  { relation: "gives", says: (name: string) => `What gives ${name}` },
  { relation: "takes", says: (name: string) => `What takes ${name}` },
  { relation: "fails", says: (name: string) => `What can fail with ${name}` },
  { relation: "needs", says: (name: string) => `What needs ${name}` }
] as const

/** Questions about types that have several answers. */
const questionsOf = ({ exports, names }: Listing): ReadonlyArray<Entry> =>
  Array.flatMap(questions, ({ relation, says }) => {
    const all = Array.flatMap(exports, (each: Listed) => Array.dedupe(each[relation]))
    return Array.flatMap(Record.toEntries(Array.groupBy(all, (to) => to)), ([to, { length }]) =>
      length < 2
        ? []
        : Array.map(Option.toArray(Record.get(names, to)), (name) => ({
            title: says(name),
            section: `${length} exports`,
            href: DocsRoute.Reference.href({ search: { [relation]: name } })
          }))
    )
  })

const layersOf = ({ services }: LayersData): ReadonlyArray<Entry> =>
  Array.flatMap(services, ({ by, isOwn, name }) =>
    isOwn && by.length > 0
      ? [
          {
            title: `Layers for ${name}`,
            section: by.length === 1 ? "One layer" : `${by.length} layers`,
            href: DocsRoute.Layers.href({ search: { for: name } })
          }
        ]
      : []
  )

/** What people who know ComfyUI call each task. The site itself says it in plain words. */
const alsoCalled: Readonly<Record<Task, string>> = {
  image: "text to image txt2img t2i",
  edit: "image to image img2img i2i",
  follow: "image to image img2img i2i",
  fill: "inpainting",
  enlarge: "upscaler upscaling super resolution",
  separate: "",
  video: "text to video txt2vid t2v",
  animate: "image to video img2vid i2v",
  restage: "video to video vid2vid v2v",
  sound: "text to music song audio",
  shape: "image to 3d mesh",
  other: ""
}

/** What follows the edges of a picture can follow the lines of a drawing. */
const edges = "canny line art lineart scribble sketch drawing"

const workflowsOf = ({ recipes }: Collection): ReadonlyArray<Entry> =>
  Array.map(recipes, ({ family, id, parts, summary, task, title }) => ({
    title,
    section: family ?? "",
    href: DocsRoute.Recipe.href({ params: { id } }),
    words: Array.join(
      Array.filter([...parts, alsoCalled[task], Array.contains(parts, "edge detection") ? edges : ""], (each) =>
        String.isNonEmpty(each)
      ),
      " "
    ),
    says: short(summary)
  }))

const nodesOf = ({ entries }: NodeIndex, specs: NodeSpec.ObjectInfo): ReadonlyArray<Entry> =>
  Array.map(entries, ({ category, name, title }) => ({
    title: name,
    section: category,
    href: DocsRoute.ToolNode.href({ params: { name } }),
    words: `node ${title}`,
    ...said(short(Option.getOrElse(Record.get(specs, name), () => ({ description: "" })).description ?? ""))
  }))

const program = Effect.gen(function* () {
  const [index, listing, errors, commands, layers, collection, nodes, specs] = yield* Effect.all(
    [
      read("reference/index", Index),
      read("reference/exports", Listing),
      read("reference/errors", ErrorsData),
      read("reference/commands", CommandsData),
      read("reference/layers", LayersData),
      read("collection", Collection),
      read("nodes/index", NodeIndex),
      read("nodes", NodeSpec.ObjectInfo)
    ],
    { concurrency: "unbounded" }
  )
  // The guides write theirs with their own headings.
  const all: Readonly<Record<Exclude<AreaId, "guides">, ReadonlyArray<Entry>>> = {
    pages,
    exports: exportsOf(index, listing),
    errors: errorsOf(errors),
    types: [...layersOf(layers), ...questionsOf(listing)],
    commands: commandsOf(commands),
    workflows: workflowsOf(collection),
    nodes: nodesOf(nodes, specs)
  }
  yield* Effect.forEach(Record.toEntries(all), ([area, entries]) => publishData(`search/${area}`, Entries, entries), {
    discard: true
  })
  yield* Effect.log(
    Array.join(
      Array.map(Record.toEntries(all), ([area, { length }]) => `${length} ${area}`),
      ", "
    )
  )
})

NodeRuntime.runMain(program.pipe(Effect.provide(NodeServices.layer)))
