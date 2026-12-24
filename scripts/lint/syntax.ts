/** The top-level statements of a TypeScript file, as oxc parses them, and what they declare, import and export. */
import { Array } from "effect"
import {
  type Function as FunctionNode,
  type ModuleExportName,
  type Program,
  type VariableDeclarator,
  parseSync
} from "oxc-parser"

export type Statements = Program["body"]

/**
 * The statements of `text`, with no nodes for parentheses. A file with a
 * syntax error has none: oxlint reports the error when it lints that file.
 */
export const statementsOf = (text: string, lang: "ts" | "dts"): Statements =>
  parseSync("module.ts", text, { lang, preserveParens: false }).program.body

/** A `const` or a function, or one of an overloaded function's signatures. */
export interface Declared {
  readonly name: string
  readonly isExported: boolean
  readonly node: VariableDeclarator | FunctionNode
}

/** The `const`s and functions that `statements` declare; not a `let`, a class or what a pattern (`const { a } = b`) names. */
export const declaredIn = (statements: Statements): Array<Declared> =>
  Array.flatMap(statements, (statement): ReadonlyArray<Declared> => {
    const isExported = statement.type === "ExportNamedDeclaration"
    const declaration = isExported ? statement.declaration : statement
    if (declaration?.type === "VariableDeclaration" && declaration.kind === "const") {
      return Array.flatMap(declaration.declarations, (node) =>
        node.id.type === "Identifier" ? [{ name: node.id.name, isExported, node }] : []
      )
    }
    return (declaration?.type === "FunctionDeclaration" || declaration?.type === "TSDeclareFunction") &&
      declaration.id !== null
      ? [{ name: declaration.id.name, isExported, node: declaration }]
      : []
  })

/** Where a name comes from: an import path as the file spells it, and the name there, `*` for the module itself. */
export type Source = readonly [from: string, name: string]

export interface Links {
  readonly imports: ReadonlyMap<string, Source>
  /** What `export { ... }` and `export * as` export under each name; `from` is `""` for a name of the file's own. */
  readonly exports: ReadonlyMap<string, Source>
  /** The modules `export * from` passes on, for a name the file does not export itself. */
  readonly reexports: ReadonlyArray<string>
}

const spelled = (name: ModuleExportName): string => (name.type === "Literal" ? name.value : name.name)

/** The names `statements` import and pass on, without the entries marked `type`. */
export const linksOf = (statements: Statements): Links => {
  const imports = new Map<string, Source>()
  const exports = new Map<string, Source>()
  const reexports: Array<string> = []
  for (const statement of statements) {
    if (statement.type === "ImportDeclaration") {
      const from = statement.source.value
      for (const specifier of statement.specifiers) {
        if (specifier.type === "ImportNamespaceSpecifier") {
          imports.set(specifier.local.name, [from, "*"])
        } else if (specifier.type === "ImportSpecifier" && specifier.importKind !== "type") {
          imports.set(specifier.local.name, [from, spelled(specifier.imported)])
        }
      }
    } else if (statement.type === "ExportNamedDeclaration" && statement.exportKind !== "type") {
      for (const { exported, exportKind, local } of statement.specifiers) {
        if (exportKind !== "type") {
          exports.set(spelled(exported), [statement.source?.value ?? "", spelled(local)])
        }
      }
    } else if (statement.type === "ExportAllDeclaration" && statement.exportKind !== "type") {
      if (statement.exported === null) {
        reexports.push(statement.source.value)
      } else {
        exports.set(spelled(statement.exported), [statement.source.value, "*"])
      }
    }
  }
  return { imports, exports, reexports }
}
