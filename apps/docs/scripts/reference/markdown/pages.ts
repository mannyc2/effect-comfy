/** Each page of the reference as Markdown, for who reads it without a browser. It is at the page's address with `.md` after it. */
import { Array, Option, Predicate, Record, String } from "effect"
import type { Line } from "../../../src/data/Doc.ts"
import {
  Channels,
  type CommandsData,
  type ErrorsData,
  type Export,
  type Fields,
  type Flag,
  type Giver,
  type Index,
  type Known,
  type LayersData,
  type ModulePage,
  type Named,
  type Names,
  type Sentence
} from "../../../src/reference/Data.ts"
import { sourceOf } from "../../../src/reference/source.ts"
import { firstSentence } from "../docs.ts"
import { standing } from "../../../src/reference/standing.ts"
import { escaped, fenced, hanging, quoted, textOf } from "./document.ts"

/**
 * Whether each export of a module has a file of its own. A procedure comes with a call and its answer, so all of them
 * in one file are too much for who follows a link to one. Other modules have names that differ only in their capitals,
 * which are one file on some computers.
 */
const isApart = (module: string): boolean => String.endsWith(module, "Rpcs")

/** Where a page of the reference, or a guide, is as Markdown. Any other address stays as it is. */
export const link = (to: string): string => {
  const [, apart, name] = /^(\/reference\/\w+\/\w+)#(\w+)$/.exec(to) ?? []
  if (apart !== undefined && isApart(apart)) {
    return `${apart}/${name}.md`
  }
  const [, page = "", part = ""] = /^(\/reference(?:\/[^?#]*)?|\/guides\/[^?#]+)(?:\?[^#]*)?(#.*)?$/.exec(to) ?? []
  return page === "" ? to : `${String.replace(page, /\/$/, "")}.md${part}`
}

/** Parts of a text under each other, without those that say nothing. */
const joined = (parts: ReadonlyArray<string | undefined>): string =>
  Array.join(
    Array.flatMap(parts, (part = "") => (String.isNonEmpty(part) ? [part] : [])),
    "\n\n"
  )

const page = (parts: ReadonlyArray<string | undefined>): string => `${joined(parts)}\n`

const list = (items: ReadonlyArray<string>): string =>
  Array.join(
    Array.map(items, (item) => `- ${hanging(item, 2)}`),
    "\n"
  )

const named = ({ name, to }: Named): string => `[${quoted(name)}](${link(to)})`

const sentence = (parts: Sentence): string =>
  Array.join(
    Array.map(parts, ({ code, text, to }) =>
      code === true ? (to === undefined ? quoted(text) : named({ name: text, to })) : escaped(text)
    ),
    ""
  )

const type = (line: Line): string =>
  quoted(
    Array.join(
      Array.map(line, ({ text }) => text),
      ""
    )
  )

type KnownNames = Readonly<Record<string, Known>>

const known = (names: KnownNames, to: string): Known =>
  Option.getOrElse(Record.get(names, to), () => ({ name: String.replace(to, /^.*#/, ""), from: "", says: [] }))

/** A name and what it is. */
const said = (names: KnownNames, to: string, more = ""): string => {
  const { name, says } = known(names, to)
  return Array.join(
    Array.filter(
      [says.length === 0 ? named({ name, to }) : `${named({ name, to })}: ${sentence(says)}`, more],
      (each) => String.isNonEmpty(each)
    ),
    " "
  )
}

const rows = (title: string, items: ReadonlyArray<string>): string => `${title}:\n\n${list(items)}`

const namesInRow = (names: ReadonlyArray<Named>, most: number): string =>
  names.length > most + 1
    ? `${Array.join(
        Array.map(names.slice(0, most), (each) => named(each)),
        ", "
      )} and ${names.length - most} more`
    : Array.join(
        Array.map(names, (each) => named(each)),
        ", "
      )

/** What more is said after it needs a stop before. */
const ended = (text: string) => (/[\p{L}\p{N})`]$/u.test(text) ? `${text}.` : text)

const either = (items: ReadonlyArray<string>) =>
  items.length < 2
    ? Array.join(items, "")
    : `${Array.join(items.slice(0, -1), ", ")} or ${Array.join(items.slice(-1), "")}`

const isNothing = (line: Line) => line.length === 1 && line[0]?.text === "void"

const open = (names: Names, what: string) => (names.open ? [what] : [])

const channelsText = (channels: Channels, names: KnownNames): ReadonlyArray<string> => {
  const { fails, needs } = channels
  const failures = [
    ...Array.map(fails.names, (to) => {
      const { reasons = [] } = known(names, to)
      return said(
        names,
        to,
        reasons.length === 0 ? "" : `Its reason is ${either(Array.map(reasons, (each) => named(each)))}.`
      )
    }),
    ...open(fails, "The errors of what you pass.")
  ]
  const needed = [
    ...Array.map(needs.names, (to) => {
      const { provided = [] } = known(names, to)
      return said(names, to, provided.length === 0 ? "" : `Provided by ${namesInRow(provided, 6)}.`)
    }),
    ...open(needs, "The services of what you pass.")
  ]
  const given = Channels.match(channels, {
    Effect: ({ gives }) => (isNothing(gives) ? "Gives nothing, when it is done." : `Gives ${type(gives)}.`),
    Stream: ({ gives }) => `Streams ${type(gives)}.`,
    Result: ({ gives }) => `Gives ${type(gives)}.`,
    Layer: ({ gives }) =>
      gives.names.length === 0
        ? "Provides no service. It works for as long as it is provided."
        : rows(
            "Provides",
            Array.map(gives.names, (to) => said(names, to))
          )
  })
  return [
    given,
    failures.length === 0 ? "Never fails." : rows("Can fail with", failures),
    Predicate.isTagged(channels, "Result") ? "" : needed.length === 0 ? "Needs nothing else." : rows("Needs", needed)
  ]
}

const fieldsText = (groups: ReadonlyArray<Fields>, title: string, names: KnownNames): ReadonlyArray<string> =>
  Array.flatMap(groups, ({ docs, fields, name, optional = false, type: whole }) => {
    const head = joined([
      name === undefined
        ? `${title}:`
        : `${title} ${quoted(`${name}${optional ? "?" : ""}`)}${whole === undefined ? "" : `, ${type(whole)}`}${docs === undefined && fields.length > 0 ? ":" : ""}`,
      docs === undefined ? undefined : textOf(docs, { link })
    ])
    return docs === undefined && !Array.some(fields, (field) => field.docs !== undefined || field.checks !== undefined)
      ? []
      : [
          joined([
            head,
            list(
              Array.map(
                fields,
                ({ channels, checks = [], docs: about, name: field, optional: isOptional, type: each }) => {
                  const fails = channels?.fails.names ?? []
                  const words = Array.filter(
                    [
                      about === undefined ? "" : ended(textOf(about, { link })),
                      checks.length === 0 ? "" : `It has to be ${Array.join(checks, " and ")}.`,
                      fails.length === 0
                        ? ""
                        : `Can fail with ${Array.join(
                            Array.map(fails, (to) => named({ name: known(names, to).name, to })),
                            ", "
                          )}.`
                    ],
                    (word) => String.isNonEmpty(word)
                  )
                  return `${quoted(`${field}${isOptional ? "?" : ""}`)} ${type(each)}${words.length === 0 ? "" : `: ${Array.join(words, " ")}`}`
                }
              )
            )
          ])
        ]
  })

const relations = {
  service: ["Needed by", "needs"],
  error: ["Given by", "fails"],
  other: ["Given by", "gives"]
} as const

const usedBy = ({ kind, users }: Export): string => {
  const [term, relation] = relations[kind === "service" || kind === "error" ? kind : "other"]
  const names = users[relation]
  return names.length === 0 ? "" : `${term} ${namesInRow(names, 12)}.`
}

const entryText = (
  each: Export,
  options: {
    readonly names: KnownNames
    readonly to: string
    readonly catching?: string
    readonly home?: string
    /** The level of its heading. */
    readonly level?: number
  }
): string => {
  const { catching, home, level = 3, names, to } = options
  const { call, channels, docs, examples, handling, has, isNext, kind, lists, name, returns, shape, since, takes } =
    each
  const { provided = [] } = known(names, to)
  return joined([
    `${String.repeat("#", level)} ${name}`,
    home,
    shape === undefined ? undefined : fenced("ts", shape.source),
    textOf(docs, { under: level, link }),
    ...fieldsText(takes, "Takes", names),
    ...(channels === undefined ? [] : channelsText(channels, names)),
    returns === undefined ? undefined : `Gives ${type(returns)}.`,
    kind === "service" && provided.length > 0 ? `Provided by ${namesInRow(provided, 12)}.` : undefined,
    ...fieldsText(has, kind === "service" ? "Does" : kind === "error" ? "Carries" : "Holds", names),
    ...Array.map(lists, ({ items, name: title = "Holds" }) =>
      rows(
        title,
        Array.map(items, (item) => said(names, item))
      )
    ),
    usedBy(each),
    ...(call === undefined
      ? []
      : [
          "One call:",
          fenced("ts", call.code.source),
          ...(call.command === undefined ? [] : ["The same from a terminal:", fenced("sh", call.command.source)]),
          ...(call.tool === undefined ? [] : ["The same as an MCP tool:", fenced("json", call.tool.source)]),
          ...(call.answer === undefined
            ? []
            : [
                Predicate.isTagged(channels, "Stream") ? "What it streams:" : "What it gives:",
                fenced("ts", call.answer.source)
              ])
        ]),
    ...Array.flatMap(examples, ({ code, title }) => [`${escaped(title)}:`, fenced("ts", code.source)]),
    ...(catching === undefined ? [] : ["To answer it:", fenced("ts", catching)]),
    ...(handling === undefined ? [] : ["To handle every error:", fenced("ts", handling.source)]),
    `${isNext === true ? `In the next version, ${since}.` : `Since ${since}.`} [Source](${sourceOf(each.source)})`
  ])
}

const grouped = <A extends { readonly group: string }>(all: ReadonlyArray<A>) =>
  Array.map(Array.dedupe(Array.map(all, ({ group }) => group)), (title) => ({
    title,
    all: Array.filter(all, ({ group }) => group === title)
  }))

/** The Markdown of a module's page, and of each export that has a file of its own, by the address without `.md`. */
export const moduleTexts = ({
  docs,
  entry,
  examples,
  exports,
  from,
  name,
  names
}: ModulePage): ReadonlyArray<readonly [address: string, text: string]> => {
  const address = `reference/${entry}/${name}`
  const placeOf = (each: Export) => `/${address}#${each.name}`
  const imported = fenced("ts", `import { ${name} } from "${from}"`)
  const whole = page([
    `# ${name}`,
    imported,
    textOf(docs, { under: 1, link }),
    ...Array.flatMap(examples, ({ code, title }) => [`${escaped(title)}:`, fenced("ts", code.source)]),
    ...Array.flatMap(grouped(exports), ({ all, title }) => [
      `## ${title}`,
      ...(isApart(name)
        ? [
            list(
              Array.map(all, (each) => {
                const says = sentence(firstSentence(each.docs))
                return `${named({ name: each.name, to: placeOf(each) })}${says === "" ? "" : `: ${says}`}`
              })
            )
          ]
        : Array.map(all, (each) => entryText(each, { names, to: placeOf(each) })))
    ])
  ])
  return [
    [address, whole],
    ...(isApart(name)
      ? Array.map(exports, (each) => {
          const home = `${imported}\n\nIn ${named({ name, to: `/${address}` })}.`
          return [
            `${address}/${each.name}`,
            page([entryText(each, { names, to: placeOf(each), home, level: 1 })])
          ] as const
        })
      : [])
  ]
}

export const errorsText = ({ example, mishaps, names }: ErrorsData): string =>
  page([
    "# Errors",
    "Every error is a `Schema.TaggedError`: a value with a tag and with what you need to act on it. It has a schema, so it also reaches a client on another computer as it is. The type of an effect lists the ones that it can fail with. Answer one by its tag, and it leaves the type, so the compiler tells you which are left.",
    ...(example === undefined ? [] : [`${escaped(example.title)}:`, fenced("ts", example.code.source)]),
    ...Array.flatMap(mishaps, ({ errors, title }) => [
      `## ${escaped(title)}`,
      ...Array.map(errors, ({ catching, from, to, ...each }) =>
        entryText(each, {
          names,
          to,
          ...(catching === undefined ? {} : { catching: catching.source }),
          home: `In ${named({ name: from, to })}.`
        })
      )
    ])
  ])

const flagsText = (flags: ReadonlyArray<Flag>): string =>
  list(
    Array.map(flags, ({ choices = [], name, required, says, takes }) => {
      const value = takes === undefined ? (choices.length === 0 ? "" : ` ${Array.join(choices, "|")}`) : ` ${takes}`
      return `${quoted(`${name}${value}`)}${required && !String.startsWith(name, "<") ? " (required)" : ""}${says.length === 0 ? "" : `: ${sentence(says)}`}`
    })
  )

export const commandsText = ({ groups, says, shared, variables }: CommandsData): string =>
  page([
    "# comfy",
    `${sentence(says)}.`,
    "The examples ran on a fake ComfyUI, so the times in them are made up.",
    fenced("sh", "npm install --global effect-comfy-cli"),
    ...Array.flatMap(groups, ({ commands, title }) => [
      `## ${title}`,
      ...Array.flatMap(commands, ({ calls, docs, example, flags, name, printed, usage, wrote }) => [
        `### comfy ${name}`,
        textOf(docs, { under: 3, link }),
        fenced("sh", usage),
        flags.length === 0 ? undefined : flagsText(flags),
        calls === undefined ? undefined : `Calls ${named(calls)}.`,
        ...(example === undefined ? [] : ["For example:", fenced("sh", example.source)]),
        ...(printed === undefined ? [] : ["What it prints:", fenced("", printed.source)]),
        ...Array.flatMap(wrote, ({ content, name: file }) =>
          Predicate.isTagged(content, "Text") ? [`It writes ${quoted(file)}:`, fenced("", content.code.source)] : []
        )
      ])
    ]),
    ...Array.flatMap(shared, ({ flags, title }) => [`## ${title}`, flagsText(flags)]),
    "## From the environment",
    list(Array.map(variables, ({ name, says: about }) => `${quoted(name)}: ${sentence(about)}`))
  ])

const giverText = ({ name, needs, on, says, to }: Giver, names: KnownNames): string =>
  Array.join(
    [
      `${named({ name, to })}${says.length === 0 ? "" : `: ${sentence(says)}`}`,
      ...(needs.length === 0
        ? []
        : [
            `Needs ${Array.join(
              Array.map(needs, (need) => named({ name: known(names, need).name, to: need })),
              ", "
            )}.`
          ]),
      ...(on === undefined ? [] : [`For ${Array.join(on, " and ")}.`])
    ],
    " "
  )

export const layersText = ({ doers, givers, names, services }: LayersData): string => {
  const byName = Record.fromEntries(Array.map(givers, (giver) => [giver.name, giver] as const))
  return page([
    "# Layers",
    "A program says which services it needs, and a layer gives them. Many layers need others in turn.",
    ...Array.flatMap(services, ({ by, from, name, says, to }) => [
      `## ${name}`,
      `${says.length === 0 ? "" : `${sentence(says)} `}From ${quoted(from)}: ${named({ name, to })}. These give it:`,
      list(
        Array.map(Array.getSomes(Array.map(by, (each) => Record.get(byName, each))), (giver) => giverText(giver, names))
      )
    ]),
    "## Layers without a service",
    list(Array.map(doers, (each) => giverText(each, names)))
  ])
}

export const indexText = (index: Index): string =>
  page([
    "# Reference",
    `Every export of effect-comfy, by the entry point that it is imported from. ${standing(index)}`,
    list([
      `[Errors](${link("/reference/errors")}): what each carries, which calls give it and how to answer it.`,
      `[Layers](${link("/reference/layers")}): every service, the layers that give it and what those need.`,
      `[The comfy command](${link("/reference/commands")}): every command with its flags, and one call of each.`
    ]),
    ...Array.flatMap(index.entries, ({ from, id, modules, says }) => [
      `## ${from}`,
      sentence(says),
      list(
        Array.map(
          modules,
          ({ name, says: about }) =>
            `[${name}](${link(`/reference/${id}/${name}`)})${about.length === 0 ? "" : `: ${sentence(about)}`}`
        )
      )
    ])
  ])
