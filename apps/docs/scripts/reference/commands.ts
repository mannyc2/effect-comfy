/** The commands of `comfy`, as its own help describes them and as it takes them. */
import { NodeHttpServer } from "@effect/platform-node"
import {
  Array,
  ConfigProvider,
  Console,
  Effect,
  FileSystem,
  Layer,
  Option,
  Predicate,
  Record,
  Schema,
  String,
  Struct
} from "effect"
import { CliError, CliOutput, type HelpDoc } from "effect/cli"
import type { Markdown } from "effect/ui/html"
import { ComfyClient, ComfyConnection } from "effect-comfy"
import { RunRecords } from "effect-comfy/records"
import * as Cli from "../../../cli/src/Cli.ts"
import { shellLines } from "../../src/engine/shell.ts"
import { type Call, type Command, type CommandsData, type Flag, type Named, Written } from "../../src/reference/Data.ts"
import { publish } from "../files.ts"
import { kebab } from "./calls.ts"
import { readComment } from "./comments.ts"
import { documentOf, type Find, firstParagraph, firstSentence } from "./docs.ts"
import { beginningOf, screenOf } from "./screens.ts"
import { subjects } from "./subjects.ts"
import type { Ran } from "./terminal.ts"
import { wantNone } from "./unlisted.ts"

/** Reading the commands calls no server. */
class NotCalled extends Schema.TaggedError<NotCalled, { readonly brand: unique symbol }>()("NotCalled", {}) {}

const comfy = Cli.run({
  version: "0.0.0",
  server: () => NodeHttpServer.layerTest,
  client: Layer.effect(ComfyClient.ComfyClient, new NotCalled()),
  logClient: Layer.effect(ComfyClient.ComfyClient, new NotCalled()),
  connection: Layer.effect(ComfyConnection.ComfyConnection, new NotCalled()),
  records: RunRecords.layer
})

const silent: Console.Console = { ...globalThis.console, log: () => undefined, error: () => undefined }

type Path = ReadonlyArray<string>

/** What `--help` says after some words. */
export const helpOf = Effect.fnUntraced(
  function* (path: Path) {
    const found: Array<HelpDoc.HelpDoc> = []
    const formatter = Struct.assign(CliOutput.defaultFormatter({ colors: false }), {
      formatHelpDoc: (doc: HelpDoc.HelpDoc) => {
        found.push(doc)
        return ""
      }
    })
    yield* Effect.provideService(comfy([...path, "--help"]), CliOutput.Formatter, formatter)
    return yield* Effect.fromOption(Array.head(found))
  },
  Effect.provideService(Console.Console, silent)
)

// Values that some argument takes: any text, a file, an id, a hash.
const values = ["none", "package.json", "00000000-0000-4000-8000-000000000000", `blake3:${String.repeat("0", 64)}`]

/** The first flag that a command asks for when it is given these words. */
const missingIn = (words: ReadonlyArray<string>) =>
  Effect.map(Effect.option(Effect.flip(comfy(words))), (ended) =>
    Option.flatMap(ended, (error) =>
      CliError.isCliError(error) && Predicate.isTagged(error, "ShowHelp")
        ? Array.head(
            Array.flatMap(error.errors, (each) => (Predicate.isTagged(each, "MissingOption") ? [each.option] : []))
          )
        : Option.none()
    )
  )

/**
 * The flags that a command asks for. Its help also says so of those that can
 * be given several times, which it runs without.
 */
const requiredOf = Effect.fnUntraced(function* (path: Path, { args = [], flags }: HelpDoc.HelpDoc) {
  const doubted = Array.filter(flags, ({ required }) => required)
  const needed = Array.filter(args, ({ required }) => required)
  const found: Array<string> = []
  while (found.length < doubted.length) {
    const given = Array.flatMap(found, (name) => [`--${name}`, "none"])
    const missing = yield* Effect.forEach(values, (value) =>
      missingIn([...path, ...Array.map(needed, () => value), ...given])
    )
    const next = Array.findFirst(Array.getSomes(missing), (name) => !Array.contains(found, name))
    if (Option.isNone(next)) {
      break
    }
    found.push(next.value)
  }
  return found
})

const namesUnder = ({ subcommands = [] }: HelpDoc.HelpDoc) =>
  Array.flatMap(subcommands, ({ commands }) => Array.map(commands, ({ name }) => name))

/** Every command by its words. One with others under it, such as `trace`, runs nothing by itself. */
export const everyCommand = Effect.gen(function* () {
  const found = yield* Effect.forEach(namesUnder(yield* helpOf([])), (name) =>
    Effect.map(helpOf([name]), (help): ReadonlyArray<Path> => {
      const under = namesUnder(help)
      return Array.isReadonlyArrayEmpty(under) ? [[name]] : Array.map(under, (last) => [name, last])
    })
  )
  return Array.flatten(found)
})

const saysOf = (description: Option.Option<string>) =>
  firstParagraph(
    documentOf(
      Option.getOrElse(description, () => ""),
      () => Option.none()
    )
  )

// Effect's CLI writes them after the description, and in the type of its own flags.
const choicesIn = /\s*\(choices: ([^)]+)\)$/

const flagOf = (
  { description, name, type }: Pick<HelpDoc.FlagDoc, "description" | "name" | "type">,
  required: ReadonlyArray<string>
): Flag => {
  const choices = Option.flatMap(description, (text) => String.match(text, choicesIn))
  return {
    name: `--${name}`,
    ...(type === "boolean" || Option.isSome(choices) ? {} : { takes: type }),
    says: saysOf(Option.map(description, (text) => String.replace(text, choicesIn, ""))),
    ...Record.getSomes({ choices: Option.map(choices, ([, all = ""]) => String.split(all, ", ")) }),
    required: Array.contains(required, name)
  }
}

const argumentOf = ({ description, name, required, variadic }: HelpDoc.ArgDoc): Flag => ({
  name: `<${name}${variadic ? "..." : ""}>`,
  says: saysOf(description),
  required
})

/** What the CLI's source says of a command after its name, and of what it reads from the environment. */
export const written = (text: string) => {
  const { blocks } = documentOf(readComment(text).text, () => Option.none())
  const items = Array.flatMap(blocks, (block) => (Predicate.isTagged(block, "List") ? block.items : []))
  return new Map(
    Array.flatMap(items, ({ blocks: [first] }) => {
      if (!Predicate.isTagged(first, "Paragraph")) {
        return []
      }
      const [term, next] = first.content
      // One about several commands says nothing of the first by itself.
      if (Predicate.isTagged(next, "Text") && String.startsWith(next.value, ",")) {
        return []
      }
      const at = Array.findFirstIndex(
        first.content,
        (each) => Predicate.isTagged(each, "Text") && /:\s/.test(each.value)
      )
      return Option.match(at, {
        onNone: () => [],
        onSome: (index): ReadonlyArray<readonly [string, ReadonlyArray<Markdown.Inline>]> => {
          const lead = first.content[index]
          return Predicate.isTagged(term, "InlineCode") && Predicate.isTagged(lead, "Text")
            ? [
                [
                  String.replace(String.replace(term.value, /^comfy /, ""), / .*$/, ""),
                  [
                    { ...lead, value: String.capitalize(String.replace(lead.value, /^[\s\S]*?:\s+/, "")) },
                    ...first.content.slice(index + 1)
                  ]
                ]
              ]
            : []
        }
      })
    })
  )
}

/** The commands that no procedure stands for, by their first word, and where they are among the others. */
const others = [
  { title: "Workflow files", names: ["draw", "convert", "to-ts"] },
  { title: "Writing prompts", names: ["write-prompt"] },
  { title: "What earlier runs did", names: ["trace"] },
  { title: "TypeScript for your ComfyUI", names: ["codegen", "models"] },
  { title: "ComfyUI for agents and other programs", names: ["mcp", "serve"] },
  { title: "ComfyUI when it is needed", names: ["up", "down"] }
]

/** A call of each of those, by its words. */
export const samples: Readonly<Record<string, ReadonlyArray<string>>> = {
  draw: ["draw", "workflow.json", "--out", "workflow.png"],
  convert: ["convert", "editor.json", "--out", "workflow.json"],
  "to-ts": ["to-ts", "workflow.json", "--out", "workflow.ts"],
  codegen: ["codegen", "--out", "nodes.ts"],
  models: ["models", "--out", "models.d.ts"],
  "trace list": ["trace", "list"],
  "trace show": ["trace", "show"],
  "trace diff": ["trace", "diff"],
  "trace now": ["trace", "now"],
  "trace export": ["trace", "export", "--out", "run.json"],
  mcp: ["mcp", "--readonly"],
  serve: ["serve", "--port", "8189"]
}

/** A file as the page shows it. A picture gets an address of its own. */
const writtenOf = Effect.fnUntraced(function* (name: string, content: Uint8Array) {
  if (!String.endsWith(name, ".png")) {
    return Written.cases.Text.make({ code: beginningOf(new TextDecoder().decode(content)) })
  }
  const place = `data/reference/${name}`
  yield* publish(place, content)
  // A PNG begins with its size.
  const size = new DataView(content.buffer, content.byteOffset + 16, 8)
  return Written.cases.Picture.make({ src: `/${place}`, width: size.getInt32(0), height: size.getInt32(4) })
})

/** Procedures whose command has another name. */
const renamed: Readonly<Record<string, string>> = {
  GetImageStream: "get-image",
  GetAssetContentStream: "get-asset-content"
}

const commandFor = (procedure: string) => Option.getOrElse(Record.get(renamed, procedure), () => kebab(procedure))

/** The commands under their headings, and those that no heading has. */
export const grouped = <A extends { readonly path: Path }>(all: ReadonlyArray<A>) => {
  const [first, ...rest] = Array.map(subjects, ({ name, procedures }) => ({
    title: name,
    commands: Array.flatMap(Array.dedupe(Array.map(procedures, (each) => commandFor(each))), (command) =>
      Array.filter(all, ({ path }) => path.at(-1) === command)
    )
  }))
  const groups = [
    ...(first === undefined ? [] : [first]),
    ...Array.map(others, ({ names, title }) => ({
      title,
      commands: Array.flatMap(names, (name) => Array.filter(all, ({ path }) => path[0] === name))
    })),
    ...rest
  ]
  const placed = new Set(Array.flatMap(groups, ({ commands }) => commands))
  return {
    groups: Array.filter(groups, ({ commands }) => commands.length > 0),
    left: Array.filter(all, (each) => !placed.has(each))
  }
}

export const commandsOf = Effect.fnUntraced(
  function* (options: {
    /** The calls of the procedures, by their names. */
    readonly calls: ReadonlyMap<string, { readonly call: Call; readonly named: Named }>
    /** What the others printed. */
    readonly ran: ReadonlyMap<string, Ran>
    readonly find: Find
  }) {
    const { calls, find, ran } = options
    const fs = yield* FileSystem.FileSystem
    const comment = written(yield* fs.readFileString("../cli/src/Cli.ts"))
    const root = yield* helpOf([])
    const paths = yield* everyCommand
    const byCommand = new Map(
      Array.map(Array.fromIterable(calls), ([procedure, each]) => [commandFor(procedure), each])
    )

    const read = yield* Effect.forEach(
      paths,
      Effect.fnUntraced(function* (path) {
        const [last = ""] = path.slice(-1)
        const help = yield* helpOf(path)
        const required = yield* requiredOf(path, help)
        const made = Option.fromNullishOr(byCommand.get(last))
        const name = Array.join(path, " ")
        const alone = Option.fromNullishOr(ran.get(name))
        const said = documentOf(help.description, find)
        const sample = Option.map(Record.get(samples, name), (words) => Array.join(["comfy", ...words], " "))
        const example = Option.firstSomeOf([
          Option.flatMap(made, ({ call }) => Option.fromNullishOr(call.command)),
          Option.map(sample, (source) => ({ source, lines: shellLines(source) }))
        ])
        const more = Option.map(Option.fromNullishOr(comment.get(name)), (content): ReadonlyArray<Markdown.Block> => [
          { _tag: "Paragraph", content }
        ])
        const command: Command = {
          id: Array.join(path, "-"),
          name,
          docs: { blocks: [...said.blocks, ...Option.getOrElse(more, () => [])] },
          usage: help.usage,
          ...Record.getSomes({ calls: Option.map(made, ({ named }) => named) }),
          flags: [
            ...Array.map(help.args ?? [], (each) => argumentOf(each)),
            ...Array.map(help.flags, (each) => flagOf(each, required))
          ],
          ...Record.getSomes({
            example,
            printed: Option.firstSomeOf([
              Option.flatMap(made, ({ call }) => Option.fromNullishOr(call.printed)),
              Option.map(alone, ({ printed }) => screenOf(printed))
            ])
          }),
          wrote: yield* Effect.forEach(
            Option.match(alone, { onNone: () => [], onSome: ({ wrote }) => wrote }),
            (file) => Effect.map(writtenOf(file.name, file.content), (content) => ({ name: file.name, content }))
          )
        }
        return { path, command, help }
      }),
      { concurrency: 1 }
    )

    const { groups, left } = grouped(read)
    yield* wantNone(
      Array.map(left, ({ command }) => `comfy ${command.name}`),
      "`others` in scripts/reference/commands.ts, or its procedure to `subjects` in scripts/reference/subjects.ts"
    )

    const general = Array.map(root.globalFlags ?? [], ({ name }) => name)
    const routing = Array.filter(
      Array.dedupeWith(
        Array.flatMap(read, ({ help }) => help.globalFlags ?? []),
        (one: HelpDoc.FlagDoc, other: HelpDoc.FlagDoc) => one.name === other.name
      ),
      ({ name }) => !Array.contains(general, name)
    )
    const data: CommandsData = {
      says: firstSentence(documentOf(root.description, () => Option.none())),
      groups: Array.map(groups, ({ commands, title }) => ({
        title,
        commands: Array.map(commands, ({ command }) => command)
      })),
      shared: [
        { title: "On a host with several backends", flags: Array.map(routing, (each) => flagOf(each, [])) },
        { title: "Of every command", flags: Array.map(root.globalFlags ?? [], (each) => flagOf(each, [])) }
      ],
      variables: Array.flatMap(Array.fromIterable(comment), ([name, content]) =>
        String.startsWith(name, "COMFY")
          ? [
              {
                name,
                says: firstParagraph({ blocks: [{ _tag: "Paragraph", content }] })
              }
            ]
          : []
      )
    }
    return data
  },
  // Nothing of the machine that builds this.
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown({})),
  Effect.provideService(Console.Console, silent)
)
