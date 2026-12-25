/** What someone types to run a workflow's file, to give it to an agent, and to get what its function needs. */
import { Array, Option, Record, String } from "effect"
import type { Code, Doc, Token } from "../data/Doc.ts"
import { quoted, shellLines } from "../engine/shell.ts"
import { jsonOf } from "../value/json.ts"
import { fileFor } from "./call.ts"
import { fileNameOf, parametersOf } from "./file.ts"
import type { Picked } from "./fn.ts"
import { kebabCase } from "./names.ts"
import type { Program } from "./program.ts"

const cli = "npx effect-comfy-cli"

/** A part of a command: a word, or a flag with what it is given. */
interface Part {
  readonly flag: string
  readonly name?: string
  readonly value?: string
  /** The input that it sets, by its id. */
  readonly input?: string
}

const flagged = ({ flag, name, value }: Part) => `${flag}${name === undefined ? "" : ` ${name}=${quoted(value ?? "")}`}`

/** A command, on as many lines as it has parts when it is too long for one. */
const commandOf = (start: string, parts: ReadonlyArray<Part>): Code => {
  const texts = Array.map(parts, (part) => flagged(part))
  const flat = Array.join([start, ...texts], " ")
  const isFlat = flat.length <= 76 && !String.includes(flat, "\n")
  const lineOf = ({ flag, input, name, value }: Part): ReadonlyArray<Token> => [
    { text: `${flag}${name === undefined ? "" : ` ${name}=`}` },
    ...(value === undefined ? [] : [{ text: quoted(value), kind: "s" as const, ...(input !== undefined && { input }) }])
  ]
  return isFlat
    ? {
        source: flat,
        lines: [[{ text: start }, ...Array.flatMap(parts, (part) => [{ text: " " }, ...lineOf(part)])]]
      }
    : {
        source: Array.join([start, ...texts], " \\\n  "),
        lines: Array.map(
          [[{ text: start }], ...Array.map(parts, (part) => [{ text: "  " }, ...lineOf(part)])],
          (line, index) => (index < parts.length ? [...line, { text: " \\", kind: "p" as const }] : line)
        )
      }
}

/** Runs the file, with each input as the page has it. */
export const runCommand = (name: string, picked: ReadonlyArray<Picked>): Code =>
  commandOf(`${cli} run ${fileNameOf(name)}`, [
    ...Array.map(parametersOf(picked), ({ name: called, offer }) =>
      offer.media === undefined
        ? { flag: "--set", name: called, value: `${offer.value}`, input: offer.id }
        : { flag: "--upload", name: called, value: `./${fileFor({ name: called, offer })}`, input: offer.id }
    ),
    { flag: "--out out" }
  ])

/** Starts the server that gives an agent the workflow. The shell writes the folder it is in before the file's name. */
export const agentCommand = (name: string): Code =>
  commandOf(`claude mcp add ${kebabCase(name)} --`, [{ flag: `${cli} mcp "$PWD/${fileNameOf(name)}"` }])

/** The same for the settings of any other agent. */
export const agentSettings = (name: string): string =>
  `"${kebabCase(name)}": {
  "command": "npx",
  "args": ["effect-comfy-cli", "mcp", ${jsonOf(`/full/path/to/${fileNameOf(name)}`)}]
}`

/** What the function is written with, and the module of its nodes. */
export const nodesCommand = ({ levels }: Doc, { statements }: Program): Code => {
  const classTypes = Record.fromEntries(
    Array.flatMap(levels, ({ nodes }) => Array.map(nodes, ({ classType, id }) => [id, classType] as const))
  )
  const classes = Array.dedupe(
    Array.flatMap(statements, ({ isChecked, node }) => (isChecked ? Option.toArray(Record.get(classTypes, node)) : []))
  )
  const command = commandOf(`${cli} codegen`, [
    { flag: `--classes ${quoted(Array.join(classes, ","))}` },
    { flag: "--out nodes.ts" }
  ])
  const before = "npm install effect-comfy effect @effect/platform-node\nnpm pkg set type=module"
  return { source: `${before}\n${command.source}`, lines: [...shellLines(before), ...command.lines] }
}

/** Has someone's own ComfyUI write the code, which knows every node that it has. */
export const writeCommand = (name: string): Code => commandOf(`${cli} to-ts ${fileNameOf(name)} --out ${name}.ts`, [])
