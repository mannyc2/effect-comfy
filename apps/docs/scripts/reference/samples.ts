/** Code from the comments, with its names known: where each leads, or else its type. */
import { Array, Effect, FileSystem, Option, Record, String } from "effect"
import type { Node } from "typescript/unstable/ast"
import { isIdentifier } from "typescript/unstable/ast/is"
import type { Code, Line } from "../../src/data/Doc.ts"
import { linesOf, type Mark } from "../../src/engine/tokens.ts"
import { Compiler } from "./compiler.ts"
import type { Entry } from "./library.ts"
import { jsonOf } from "../../src/value/json.ts"
import { Names } from "./names.ts"
import { lay } from "./written.ts"

/** Where the samples are for the compiler to read. */
export const folder = ".generated/reference"

const cut = "// ---cut---\n"

/** What a sample uses without importing it, as one in the middle of a text does. */
const importsFor = (code: string, modules: ReadonlyMap<string, string>): string => {
  const used = Array.dedupe(
    Array.map(Array.fromIterable(String.matchAll(code, /(?<![\w$."])([A-Z]\w*)\./g)), ([, name = ""]) => name)
  )
  const missing = Array.flatMap(used, (name) => {
    const from = modules.get(name)
    const isKnown = new RegExp(`\\b(?:import|const|class|let|function)\\b[^\\n]*\\b${name}\\b`).test(code)
    return from === undefined || isKnown ? [] : [`import { ${name} } from "${from}"\n`]
  })
  return Array.join(missing, "")
}

const nameOf = (index: number) => `sample-${index}.ts`

/** How many characters a line of an example has on a page. */
const width = 64

/** The samples as wide as a page shows them. A piece that isn't a program by itself stays as it is. */
export const layOut = (codes: ReadonlyArray<string>) =>
  Effect.forEach(codes, (code) => Effect.orElseSucceed(lay(code, width), () => code), { concurrency: 16 })

/** Writes the samples as files of a project of their own. */
export const write = Effect.fnUntraced(function* (
  codes: ReadonlyArray<string>,
  entries: ReadonlyArray<Entry>,
  others: ReadonlyArray<string>
) {
  const fs = yield* FileSystem.FileSystem
  yield* fs.remove(folder, { recursive: true, force: true })
  yield* fs.makeDirectory(folder, { recursive: true })
  const effects = [
    "Array",
    "Cause",
    "Config",
    "Console",
    "Context",
    "DateTime",
    "Duration",
    "Effect",
    "Layer",
    "Option",
    "Queue",
    "Redacted",
    "Ref",
    "Result",
    "Schedule",
    "Schema",
    "Scope",
    "Stream"
  ]
  const modules = new Map([
    ...Array.map(effects, (name) => [name, "effect"] as const),
    ["HttpClient", "effect/http"],
    ["FetchHttpClient", "effect/http"],
    ["HttpRouter", "effect/http"],
    ["RpcServer", "effect/rpc"],
    ["RpcGroup", "effect/rpc"],
    ["Rpc", "effect/rpc"],
    ["McpServer", "effect/ai"],
    ["LanguageModel", "effect/ai"],
    ["Skill", "effect/ai"],
    ["Command", "effect/cli"],
    ["NodeRuntime", "@effect/platform-node"],
    ["NodeServices", "@effect/platform-node"],
    ["NodeHttpClient", "@effect/platform-node"],
    ["NodeHttpServer", "@effect/platform-node"],
    ["NodeSocket", "@effect/platform-node"],
    ...Array.flatMap(entries, ({ from, modules: inside }) => Array.map(inside, ({ name }) => [name, from] as const))
  ])
  yield* Effect.forEach(
    codes,
    (code, index) =>
      fs.writeFileString(`${folder}/${nameOf(index)}`, `${importsFor(code, modules)}${cut}${code}\nexport {}\n`),
    { concurrency: 16 }
  )
  yield* fs.writeFileString(
    `${folder}/others.ts`,
    Array.join(
      Array.map(others, (from, index) => `export * as other${index} from "${from}"\n`),
      ""
    )
  )
  yield* fs.writeFileString(
    `${folder}/tsconfig.json`,
    jsonOf({
      extends: "../../../../tsconfig.base.json",
      compilerOptions: {
        composite: false,
        incremental: false,
        noEmit: true,
        rootDir: "../../../..",
        lib: ["ES2023", "DOM", "DOM.Iterable"],
        module: "ESNext",
        moduleResolution: "Bundler",
        allowImportingTsExtensions: true,
        rewriteRelativeImportExtensions: false,
        noUnusedLocals: false
      },
      include: ["*.ts"]
    })
  )
})

const identifiersIn = (node: Node): ReadonlyArray<Node> => {
  const found: Array<Node> = isIdentifier(node) ? [node] : []
  node.forEachChild((child) => {
    found.push(...identifiersIn(child))
  })
  return found
}

const textsOf = (compiler: Compiler["Service"], nodes: ReadonlyArray<Node>) =>
  Effect.flatMap(
    compiler.ask((checker) => checker.getTypeAtLocation([...nodes])),
    (types) =>
      Effect.forEach(types, (type) => (type === undefined ? Effect.succeed("") : compiler.textOf(type)), {
        concurrency: 32
      })
  )

// The compiler's API fails on a few types, such as some tuples, and then on every name it was asked about with them.
const typesOf = (compiler: Compiler["Service"], nodes: ReadonlyArray<Node>) =>
  Array.isReadonlyArrayEmpty(nodes)
    ? Effect.succeed([])
    : Effect.catchTag(textsOf(compiler, nodes), "CompilerError", () =>
        Effect.map(
          Effect.forEach(nodes, (node) => Effect.orElseSucceed(textsOf(compiler, [node]), () => [""]), {
            concurrency: 16
          }),
          (texts) => Array.flatten(texts)
        )
      )

// The name of a module leads nowhere by itself, so its parts are left apart from it.
const longest = 260

/** Reads the samples that `write` wrote. */
export const read = Effect.fnUntraced(function* (codes: ReadonlyArray<string>) {
  const compiler = yield* Compiler
  const names = yield* Names
  const root = yield* Effect.flatMap(FileSystem.FileSystem, (fs) => fs.realPath(folder))
  const all = yield* Effect.forEach(
    codes,
    Effect.fnUntraced(function* (code, index) {
      const file = yield* compiler.file(`${root}/${nameOf(index)}`)
      const start = Option.match(String.indexOf(file.text, cut), { onNone: () => 0, onSome: (at) => at + cut.length })
      const found = Array.filter(
        identifiersIn(file),
        (node) => node.getStart() >= start && node.end <= start + code.length
      )
      const places = yield* names.ofNodes(found)
      const types = yield* typesOf(compiler, found)
      const marks = Array.flatMap(found, (node, at): ReadonlyArray<Mark> => {
        const to = Option.flatten(Array.get(places, at))
        const type = Option.filter(
          Array.get(types, at),
          (each) => each !== "" && each !== "any" && each.length < longest
        )
        const token = Option.isSome(to) ? { to: to.value } : Record.getSomes({ type })
        return [{ start: node.getStart() - start, end: node.end - start, token }]
      })
      const lines: ReadonlyArray<Line> = linesOf(code, marks)
      const laid: Code = { source: code, lines }
      return laid
    }),
    { concurrency: 8 }
  )
  return all
})
