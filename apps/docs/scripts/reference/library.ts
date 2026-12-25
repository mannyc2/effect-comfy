/** The library's public modules and what each of them exports, in the order of its source. */
import { Array, Effect, FileSystem, Option, Order, Predicate, Record, Schema, String } from "effect"
import type { Node } from "typescript/unstable/ast"
import {
  isExportDeclaration,
  isJSDoc,
  isNamespaceExport,
  isStringLiteral,
  isVariableDeclaration
} from "typescript/unstable/ast/is"
import { Compiler, CompilerError, declarationKey } from "./compiler.ts"
import { type Comment, readComment } from "./comments.ts"

/** The library's folder, from `apps/docs`. */
export const packageFolder = "../../packages/effect-comfy"

/** Something that a module exports, with every declaration of its name: a schema's value and its type. */
export interface Exported {
  readonly name: string
  readonly nodes: Array.NonEmptyReadonlyArray<Node>
  /** The same nodes as `declarationKey` gives them. */
  readonly keys: ReadonlyArray<string>
  readonly comment: Comment
  /** The file it is written in, from the library's `src`, and its lines there. */
  readonly source: { readonly file: string; readonly from: number; readonly to: number }
}

export interface Module {
  /** The entry point in the page's address: `pool`, and `client` for the library's own. */
  readonly entry: string
  readonly from: string
  readonly name: string
  /** Its names are the entry point's own: `import { ModelNames } from "effect-comfy/graph"`. */
  readonly isSpread: boolean
  readonly file: string
  readonly comment: Comment
  readonly exports: ReadonlyArray<Exported>
}

export interface Entry {
  readonly id: string
  readonly from: string
  readonly comment: Comment
  readonly modules: ReadonlyArray<Module>
}

const Package = Schema.fromJsonString(
  Schema.Struct({
    version: Schema.String,
    exports: Schema.Record(
      Schema.String,
      Schema.Union([
        Schema.Struct({ "@effect-comfy/source": Schema.String, types: Schema.optionalKey(Schema.String) }),
        Schema.String
      ])
    )
  })
)

/** The statement that a comment is written above. */
const statementOf = (node: Node): Node => (isVariableDeclaration(node) ? node.parent.parent : node)

const commentAt = (node: Node): Option.Option<Comment> =>
  Option.map(Array.last(Array.filter(statementOf(node).jsDoc ?? [], (each) => isJSDoc(each))), (comment) =>
    readComment(comment.getText())
  )

const headerOf = (text: string): Comment =>
  readComment(
    Option.getOrElse(
      Option.flatMap(String.match(text, /^\/\*\*[\s\S]*?\*\//), (found) => Array.head(found)),
      () => ""
    )
  )

const lineIn = (text: string, position: number) => String.split(String.slice(text, 0, position), "\n").length

export const readLibrary = Effect.fnUntraced(function* (root: string) {
  const compiler = yield* Compiler
  const fs = yield* FileSystem.FileSystem
  const src = `${root}/src/`
  const { exports, version } = yield* Effect.flatMap(fs.readFileString(`${root}/package.json`), (text) =>
    Schema.decodeEffect(Package)(text)
  )

  const readExports = Effect.fnUntraced(function* (path: string) {
    const file = yield* compiler.file(`${src}${path}`)
    const module = yield* compiler.symbols([file])
    const symbol = yield* Effect.mapError(
      Effect.fromOption(Option.flatten(Array.head(module))),
      (cause) => new CompilerError({ cause })
    )
    const names = yield* compiler.ask((checker) => checker.getExportsOfModule(symbol))
    const found = yield* Effect.forEach(
      names,
      Effect.fnUntraced(function* (name) {
        const here = yield* compiler.declarations(name)
        const target = yield* compiler.target(name)
        const nodes = yield* compiler.declarations(target)
        // A name that is only passed on can have a comment of its own where it is, and a schema's type has only tags.
        const comments = Array.getSomes(Array.map([...here, ...nodes], (node) => commentAt(node)))
        const comment = Option.orElse(
          Array.findFirst(comments, ({ text }) => text !== ""),
          () => Array.head(comments)
        )
        return Option.match(Option.all({ comment, first: Array.head(here) }), {
          onNone: () => [],
          onSome: ({ comment: said, first }) => {
            const [node = first, ...others] = nodes
            const written = node.getSourceFile()
            const statement = statementOf(node)
            const text = written.text
            const exported: Exported & { readonly at: number } = {
              name: name.name,
              nodes: [node, ...others],
              keys: Array.map(target.declarations, (handle) => declarationKey(handle)),
              comment: said,
              source: {
                file: String.replace(written.fileName, /^.*\/src\//, ""),
                from: lineIn(text, statement.getStart()),
                to: lineIn(text, statement.end)
              },
              at: first.pos
            }
            return [exported]
          }
        })
      }),
      { concurrency: 16 }
    )
    return {
      text: file.text,
      exports: Array.sortWith(Array.flatten(found), ({ at }) => at, Order.Number)
    }
  })

  const entries = yield* Effect.forEach(
    Array.flatMap(Record.toEntries(exports), ([path, target]) =>
      // An entry point without types isn't published.
      Predicate.isString(target) || target.types === undefined
        ? []
        : [{ path, index: String.replace(target["@effect-comfy/source"], "./src/", "") }]
    ),
    Effect.fnUntraced(function* ({ index, path }) {
      const id = path === "." ? "client" : String.replace(path, "./", "")
      const from = String.replace(path, ".", "effect-comfy")
      const folder = String.replace(index, "index.ts", "")
      const file = yield* compiler.file(`${src}${index}`)
      const modules = yield* Effect.forEach(
        Array.filter(file.statements, (each) => isExportDeclaration(each)),
        Effect.fnUntraced(function* (statement) {
          const { exportClause, moduleSpecifier } = statement
          if (moduleSpecifier === undefined || !isStringLiteral(moduleSpecifier)) {
            return yield* new CompilerError({ cause: `${index} exports something that is not a module` })
          }
          const place = `${folder}${String.replace(moduleSpecifier.text, "./", "")}`
          const { exports: exported, text } = yield* readExports(place)
          const isSpread = exportClause === undefined || !isNamespaceExport(exportClause)
          const module: Module = {
            entry: id,
            from,
            name: isSpread ? String.replace(place, /^.*\/|\.ts$/g, "") : exportClause.name.getText(),
            isSpread,
            file: place,
            comment: headerOf(text),
            exports: Array.filter(exported, ({ comment }) => !comment.isInternal)
          }
          return module
        }),
        { concurrency: 8 }
      )
      const entry: Entry = { id, from, comment: headerOf(file.text), modules }
      return entry
    }),
    { concurrency: 4 }
  )
  return { version, entries }
})
