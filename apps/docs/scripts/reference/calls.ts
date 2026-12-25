/** A call of each procedure as TypeScript, as a command and as an agent makes it, and what it answered. */
import { Array, DateTime, Duration, Effect, Option, Predicate, Record, String } from "effect"
import { Base64 } from "effect/encoding"
import { format } from "oxfmt"
import type { Code } from "../../src/data/Doc.ts"
import type { Call } from "../../src/reference/Data.ts"
import { quoted, shellLines } from "../../src/engine/shell.ts"
import { linesOf } from "../../src/engine/tokens.ts"
import { jsonOf } from "../../src/value/json.ts"
import { attempts, cut, isSmall, type Limits, story } from "./limits.ts"
import { screenOf } from "./screens.ts"
import { type Answered, type Call as Step, isNamed, sent } from "./session.ts"
import { FormatError, lay, omitted } from "./written.ts"

/** How many characters a line of code has on a page. */
const width = 62

const ellipsis = "\u{2026}"

const isKey = (name: string) => /^[A-Za-z_$][\w$]*$/.test(name)

const isPlain = (value: unknown): value is Readonly<Record<string, unknown>> => {
  if (!Predicate.isObject(value)) {
    return false
  }
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null || Predicate.hasProperty(value, "_tag")
}

/** The payload as a program writes it. */
const written = (payload: unknown): string => {
  if (isNamed(payload)) {
    return payload.name
  }
  if (Array.isArray(payload)) {
    return `[${Array.join(
      Array.map(payload, (each) => written(each)),
      ", "
    )}]`
  }
  if (isPlain(payload)) {
    const members = Array.map(Record.toEntries(payload), ([key, value]) => {
      const text = written(value)
      return text === key ? key : `${key}: ${text}`
    })
    return `{ ${Array.join(members, ", ")} }`
  }
  return jsonOf(payload)
}

const everything: Limits = { items: Infinity, keys: Infinity, depth: Infinity }

/** A value as TypeScript writes it, as far as the limits go. */
const printed = (value: unknown, limits: Limits): string => {
  const { depth, items, keys } = limits
  const inner = { ...limits, depth: depth - 1 }
  if (Predicate.isString(value)) {
    return jsonOf(cut(value, 44))
  }
  if (Predicate.isUint8Array(value)) {
    return `Uint8Array(${value.length})`
  }
  if (DateTime.isDateTime(value)) {
    return `DateTime(${jsonOf(DateTime.formatIso(value))})`
  }
  if (Duration.isDuration(value)) {
    return `Duration(${jsonOf(Duration.format(value))})`
  }
  if (Option.isOption(value)) {
    return Option.match(value, {
      onNone: () => "Option.none()",
      onSome: (some) => `Option.some(${printed(some, inner)})`
    })
  }
  if (Array.isArray(value)) {
    const shown = Array.map(value.slice(0, items), (each) => printed(each, inner))
    if (depth === 0 && value.length > 0) {
      const whole = printed(value, everything)
      return isSmall(whole) ? whole : `[${omitted}]`
    }
    return `[${Array.join([...shown, ...(value.length > items ? [omitted] : [])], ", ")}]`
  }
  if (isPlain(value)) {
    const members = Array.filter(Record.toEntries(value), ([, each]) => each !== undefined)
    if (depth === 0 && members.length > 0) {
      const whole = printed(value, everything)
      return isSmall(whole) ? whole : `{ ${omitted} }`
    }
    const shown = Array.map(
      members.slice(0, keys),
      ([key, each]) => `${isKey(key) ? key : jsonOf(key)}: ${printed(each, inner)}`
    )
    return `{ ${Array.join([...shown, ...(members.length > keys ? [omitted] : [])], ", ")} }`
  }
  return jsonOf(value)
}

const lead = "let $ = "

const laid = (text: string) =>
  Effect.map(lay(`${lead}${text}`, width + lead.length), (code) => String.slice(code, lead.length))

const lineCount = (text: string) => String.split(text, "\n").length

const longest = 20

/** Prints with the first limits that keep it short. */
const fitted = Effect.fnUntraced(function* (print: (limits: Limits) => Effect.Effect<string, FormatError>) {
  let text = ""
  for (const limits of attempts) {
    text = yield* print(limits)
    if (lineCount(text) <= longest) {
      break
    }
  }
  return text
})

const codeOf = (text: string): Code => {
  const source = String.replaceAll(text, omitted, ellipsis)
  return { source, lines: linesOf(source, []) }
}

const answerOf = Effect.fnUntraced(function* ({
  answer,
  isStream
}: {
  readonly answer: unknown
  readonly isStream: boolean
}) {
  const text = yield* fitted((limits) =>
    isStream && Array.isArray(answer)
      ? Effect.map(
          Effect.forEach(story(answer), (each) =>
            Option.match(each, {
              onNone: () => Effect.succeed(omitted),
              onSome: (value) => laid(printed(value, limits))
            })
          ),
          (all) => Array.join(all, "\n")
        )
      : laid(printed(answer, limits))
  )
  return codeOf(text)
})

export const kebab = (name: string) => String.toLowerCase(String.replaceAll(name, /([a-z0-9])([A-Z])/g, "$1-$2"))

/** An argument as it is typed, and as the program gets it. */
export interface Argument {
  readonly shown: string
  readonly value: string
}

const argument = (value: string): Argument => ({ shown: quoted(value), value })

const flagsOf = (payload: unknown): ReadonlyArray<ReadonlyArray<Argument>> =>
  isPlain(payload) && !isNamed(payload)
    ? Array.map(Record.toEntries(payload), ([key, value]) => {
        const flag = argument(`--${kebab(key)}`)
        const plain = sent(value)
        if (plain === true) {
          return [flag]
        }
        if (plain === false) {
          return [argument(`--no-${kebab(key)}`)]
        }
        const text = Predicate.isString(plain) ? plain : jsonOf(plain)
        return [
          flag,
          isNamed(value) && value.shell !== undefined ? { shown: value.shell, value: text } : argument(text)
        ]
      })
    : []

/** The command that calls a procedure: its words, and its flags with their values. */
export const commandOf = (
  { command, payload, procedure }: Step,
  options: { readonly isPool: boolean; readonly destroys: boolean }
): ReadonlyArray<ReadonlyArray<Argument>> => {
  if (command !== undefined) {
    // A flag and its value stay together.
    return Array.reduce(command, Array.empty<ReadonlyArray<Argument>>(), (groups, each, index) => {
      const before = command[index - 1]
      const last = groups.at(-1)
      return last !== undefined &&
        before !== undefined &&
        String.startsWith(before, "--") &&
        !String.startsWith(each, "--")
        ? [...groups.slice(0, -1), [...last, argument(each)]]
        : [...groups, [argument(each)]]
    })
  }
  return [
    ...(options.isPool ? [[argument("backends")]] : []),
    [argument(kebab(procedure))],
    ...flagsOf(payload),
    ...(options.destroys ? [[argument("--yes")]] : [])
  ]
}

const shellOf = (groups: ReadonlyArray<ReadonlyArray<Argument>>): Code => {
  const words = [
    "comfy",
    ...Array.map(groups, (group) =>
      Array.join(
        Array.map(group, ({ shown }) => shown),
        " "
      )
    )
  ]
  const line = Array.join(words, " ")
  const lines: Array<string> = []
  if (line.length <= width) {
    lines.push(line)
  } else {
    for (const word of words) {
      const last = lines.at(-1)
      if (last !== undefined && !String.startsWith(word, "--") && last.length + word.length < width) {
        lines[lines.length - 1] = `${last} ${word}`
      } else {
        lines.push(last === undefined ? word : `  ${word}`)
      }
    }
  }
  const source = Array.join(lines, " \\\n")
  return { source, lines: shellLines(source) }
}

/** The payload as an agent sends it, with what is too long to write out left out. */
const inJson = (payload: unknown): unknown => {
  if (isNamed(payload)) {
    return payload.isLong === true
      ? Predicate.isUint8Array(payload.value)
        ? `${String.slice(Base64.encode(payload.value), 0, 12)}${ellipsis}`
        : { [omitted]: 0 }
      : payload.value
  }
  if (Array.isArray(payload)) {
    return Array.map(payload, (each) => inJson(each))
  }
  return isPlain(payload)
    ? Record.fromEntries(Array.map(Record.toEntries(payload), ([key, value]) => [key, inJson(value)]))
    : payload
}

const toolOf = Effect.fnUntraced(function* ({ payload, procedure }: Step) {
  const text = jsonOf({ name: procedure, arguments: payload === undefined ? {} : inJson(payload) })
  const { code, errors } = yield* Effect.promise(() => format("tool.json", text, { printWidth: width }))
  if (Array.isReadonlyArrayNonEmpty(errors)) {
    return yield* new FormatError({ text, problems: Array.map(errors, ({ message }) => message) })
  }
  return codeOf(String.replaceAll(String.trimEnd(code), `"${omitted}": 0`, omitted))
})

/** What is known of a procedure besides its call. */
export interface About {
  readonly isStream: boolean
  readonly reads: boolean
  readonly destroys: boolean
  /** Where the client leads that is called. */
  readonly client: string
  /** The command that makes the call, with the ids of its session, and what it printed. */
  readonly command: Option.Option<{ readonly call: Step; readonly printed: string }>
  readonly hasTool: boolean
}

export const callFor = Effect.fnUntraced(function* ({ answer, call, isPool }: Answered, about: About) {
  const { client, command, destroys, hasTool, isStream, reads } = about
  const name = isPool ? "cluster" : "comfy"
  const start = isStream ? "" : "yield* "
  const source = `${start}${yield* lay(
    `${name}("${call.procedure}"${call.payload === undefined ? "" : `, ${written(call.payload)}`})`,
    width
  )}`
  const code: Code = {
    source,
    lines: linesOf(source, [{ start: start.length, end: start.length + name.length, token: { to: client } }])
  }
  const made: Call = {
    code,
    ...Option.match(command, {
      onNone: () => ({}),
      onSome: ({ call: ran, printed: output }) => ({
        command: shellOf(commandOf(ran, { isPool, destroys: destroys && !reads })),
        printed: screenOf(output)
      })
    }),
    ...(hasTool ? { tool: yield* toolOf(call) } : {}),
    ...(answer === undefined ? {} : { answer: yield* answerOf({ answer, isStream }) }),
    reads,
    destroys: destroys && !reads
  }
  return made
})
