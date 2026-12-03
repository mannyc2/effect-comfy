/**
 * Reads the top-level declarations, exports and imports of one of this repo's
 * own `.ts` files, for `no-point-free` in `plugin.ts`, which asks whether a
 * name a file imports from another is a function, or a value built by
 * `Schema.TaggedUnion` and the like.
 *
 * It reads source as oxfmt formats it: a top-level statement starts a line,
 * and the lines that continue it are indented or close a bracket, so a
 * statement runs to the next line that starts with anything else; a block
 * comment that starts a line runs to its end, whatever its lines start with.
 * Statements are cut from the raw text, and each loses its comments on its
 * own, so a quote or a backtick that one cannot pair does not spill into the
 * next. Within a statement, what strings, template literals, regex literals
 * and comments hold is told apart from code, and `<` and `>` are brackets only
 * around type parameters and arguments, never as comparisons.
 *
 * Known limits, which no module that `src` imports reaches: a line of a
 * multi-line template literal that starts at the margin ends the statement it
 * is in, and one that reads `export const ...` is taken for an export (the
 * code generator's tests hold such templates, and nothing imports a test);
 * `export default`, a destructured export (`export const { a } = b`) and a
 * name spelled with a Unicode escape are not read.
 */
import { Array, Option, String } from "effect"
import { closing, depthsOf, entriesOf } from "./declarations.ts"

/** A top-level `const` or `function` of a file, exported or not, as its text spells it. */
export interface SourceDeclaration {
  readonly name: string
  /** Declared with `function`, so a function whatever its body. */
  readonly isFunctionDeclaration: boolean
  /** The const's type as written, `<A>(a: A) => A`, or empty without one. */
  readonly type: string
  /** The const's value as written, `<A>(a: A) => a`; empty for a function declaration. */
  readonly init: string
}

/** What a file imports under a name: where from, and the name it has there, `*` for a namespace. */
export type SourceImports = ReadonlyMap<string, readonly [from: string, name: string]>

/** What one of this repo's files declares, exports and imports. */
export interface SourceModule {
  /** Its top-level `const`s and `function`s, exported or not, by name. */
  readonly declarations: ReadonlyMap<string, SourceDeclaration>
  /** What it exports under each name: the module it comes from, `""` for the file itself, and its name there. */
  readonly exports: ReadonlyMap<string, readonly [from: string, name: string]>
  /** The modules `export * from` passes on, for a name it does not export itself. */
  readonly reexports: ReadonlyArray<string>
  readonly imports: SourceImports
}

/** What a character of a statement is: code, what a literal or a comment holds, or a `<` or `>` that compares. */
type Kind = "code" | "literal" | "comment" | "operator"

// The characters of a name, as ECMAScript spells one without escapes.
const namePart = /^[$\p{ID_Continue}]$/u

// The words and punctuators after which an expression starts, so that a `/` there opens a regex
// literal rather than dividing, and a `<` opens type parameters, `<A>(a: A) => a`.
const startsExpression: ReadonlySet<string> = new Set([
  // The start of the text.
  "",
  ...String.split("( [ { , ; : = => ? ! & | + - * % < > ~ ^", " "),
  ...String.split("return typeof instanceof in of new delete void throw case do else yield await extends", " ")
])

const openerOf: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" }

/**
 * What each character of `text`, some TypeScript, is. A `<` opens a bracket
 * right after a name (`Array<A>`, `f<A>(a)`) or where an expression starts,
 * and stays one only if a `>` closes it; any other `<`, and a `>` that closes
 * none, compares.
 */
const kindsOf = (text: string): Array<Kind> => {
  const kinds: Array<Kind> = []
  // The brackets open, each with where it opened; `${` is a template's substitution.
  const open: Array<readonly [bracket: string, at: number]> = []
  let mode: "code" | "string" | "template" | "regex" | "class" | "line" | "block" = "code"
  let quote = ""
  // The last word or punctuator of code, which tells a regex literal from a division.
  let previous = ""
  let substitutions = 0
  let i = 0
  const take = (kind: Kind, count = 1) => {
    const end = Math.min(i + count, text.length)
    for (; i < end; i++) {
      kinds.push(kind)
    }
  }
  const last = (): string => Option.match(Array.last(open), { onNone: () => "", onSome: ([bracket]) => bracket })
  // A `<` that no `>` closed compared after all.
  const closeStrayAngles = () => {
    for (let top = Array.last(open); Option.isSome(top) && top.value[0] === "<"; top = Array.last(open)) {
      kinds[top.value[1]] = "operator"
      open.pop()
    }
  }
  while (i < text.length) {
    const char = text[i] ?? ""
    const next = text[i + 1] ?? ""
    if (mode === "line" || mode === "block") {
      if (mode === "line" && char === "\n") {
        mode = "code"
      } else if (mode === "block" && char === "*" && next === "/") {
        take("comment", 2)
        mode = "code"
      } else {
        take("comment")
      }
    } else if (mode === "string" || mode === "regex" || mode === "class") {
      // A string or regex left open ends with its line, which keeps a stray quote to that line.
      if (char === "\n") {
        mode = "code"
      } else if (char === "\\") {
        take("literal", 2)
      } else {
        take("literal")
        if (mode === "string" ? char === quote : mode === "regex" && char === "/") {
          mode = "code"
          previous = "a"
        } else if (mode === "regex" && char === "[") {
          mode = "class"
        } else if (mode === "class" && char === "]") {
          mode = "regex"
        }
      }
    } else if (mode === "template") {
      if (char === "\\") {
        take("literal", 2)
      } else if (char === "$" && next === "{") {
        take("literal", 2)
        open.push(["${", i])
        substitutions++
        mode = "code"
        previous = ""
      } else {
        take("literal")
        if (char === "`") {
          mode = "code"
          previous = "a"
        }
      }
    } else {
      // A template's substitution is code, but all of it belongs to the template.
      const kind: Kind = substitutions > 0 ? "literal" : "code"
      if (char === "/" && (next === "/" || next === "*")) {
        take("comment", 2)
        mode = next === "/" ? "line" : "block"
      } else if (char === '"' || char === "'" || char === "`") {
        take("literal")
        quote = char
        mode = char === "`" ? "template" : "string"
      } else if (char === "/" && startsExpression.has(previous)) {
        take("literal")
        mode = "regex"
      } else if (char === "=" && next === ">") {
        take(kind, 2)
        previous = "=>"
      } else if (char === ")" || char === "]" || char === "}") {
        closeStrayAngles()
        if (char === "}" && last() === "${") {
          open.pop()
          substitutions--
          take("literal")
          mode = "template"
        } else {
          if (last() === openerOf[char]) {
            open.pop()
          }
          take(kind)
          previous = char
        }
      } else if (
        char === "(" ||
        char === "[" ||
        char === "{" ||
        (char === "<" && (namePart.test(text[i - 1] ?? "") || startsExpression.has(previous)))
      ) {
        open.push([char, i])
        take(kind)
        previous = char
      } else if (char === ">" && last() === "<") {
        open.pop()
        take(kind)
        previous = char
      } else if (char === "<" || char === ">") {
        take("operator")
        previous = char
      } else if (namePart.test(char)) {
        const start = i
        while (i < text.length && namePart.test(text[i] ?? "")) {
          take(kind)
        }
        previous = String.slice(start, i)(text)
      } else {
        take(kind)
        previous = /\s/u.test(char) ? previous : char
      }
    }
  }
  closeStrayAngles()
  return kinds
}

/**
 * `text` with what its literals and comments hold, and its `<` and `>` that
 * compare, blanked out, so that `depthsOf` and `closing` read the brackets of
 * its code alone, at the same indexes.
 */
const shapeOf = (text: string): string => {
  const kinds = kindsOf(text)
  return Array.join(
    Array.makeBy(text.length, (i) => (kinds[i] === "code" ? (text[i] ?? "") : " ")),
    ""
  )
}

/** `text`, some TypeScript, without its comments. */
const withoutComments = (text: string): string => {
  const kinds = kindsOf(text)
  return Array.join(
    Array.makeBy(text.length, (i) => (kinds[i] === "comment" ? "" : (text[i] ?? ""))),
    ""
  )
}

/** The parts of `code` between its top-level `separator`s, as written, trimmed, without empty ones. */
const partsOf = (code: string, separator: string): Array<string> => {
  const shape = shapeOf(code)
  const depths = depthsOf(shape)
  const ends = [
    ...Array.filter(
      Array.makeBy(code.length, (i) => i),
      (i) => depths[i] === 0 && shape[i] === separator
    ),
    code.length
  ]
  return Array.filter(
    Array.map(ends, (end, n) => String.trim(String.slice(n === 0 ? 0 : (ends[n - 1] ?? 0) + 1, end)(code))),
    (part) => part !== ""
  )
}

/** The first `=` of `text` outside brackets and literals that assigns: not `=>`, `==` or a comparison. */
const assignmentIn = (text: string): Option.Option<number> => {
  const shape = shapeOf(text)
  const depths = depthsOf(shape)
  return Array.findFirstIndex(
    Array.makeBy(text.length, (i) => i),
    (i) =>
      depths[i] === 0 &&
      shape[i] === "=" &&
      !String.includes(text[i + 1] ?? "")("=>") &&
      !String.includes(text[i - 1] ?? "")("=!<>")
  )
}

/** One declarator of a `const`: `name`, `name = init` or `name: Type = init`. */
const declaratorOf = (text: string): Option.Option<SourceDeclaration> =>
  Option.map(String.match(/^([$_\p{ID_Start}][$\p{ID_Continue}]*)\s*/u)(text), ([whole, name = ""]) => {
    const rest = String.slice(whole.length)(text)
    const split = String.startsWith(":")(rest) ? assignmentIn(rest) : Option.some(String.startsWith("=")(rest) ? 0 : -1)
    return Option.match(
      Option.filter(split, (at) => at >= 0),
      {
        onNone: () => ({ name, isFunctionDeclaration: false, type: "", init: "" }),
        onSome: (at) => ({
          name,
          isFunctionDeclaration: false,
          type: String.trim(String.slice(1, Math.max(at, 1))(rest)),
          init: String.trim(String.slice(at + 1)(rest))
        })
      }
    )
  })

// A line that goes on with the statement above it: blank, indented, or closing a bracket.
const continuesStatement = /^(?:$|[\s)\]}>])/u

/** The top-level statements of a file's source, each without its comments. */
const statementsOf = (text: string): Array<string> => {
  const lines = String.split(text, "\n")
  const statements: Array<string> = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i] ?? ""
    if (String.startsWith("/*")(line)) {
      // The comment ends on the first line with `*/` after its `/*`; code after it there starts a statement.
      let end = i
      let rest = Option.none<string>()
      while (end < lines.length && Option.isNone(rest)) {
        const comment = end === i ? String.slice(2)(line) : (lines[end] ?? "")
        rest = Option.map(String.indexOf("*/")(comment), (at) => String.trim(String.slice(at + 2)(comment)))
        end += Option.isNone(rest) ? 1 : 0
      }
      const after = Option.getOrElse(rest, () => "")
      if (after === "") {
        i = end + 1
      } else {
        lines[end] = after
        i = end
      }
    } else {
      let end = i + 1
      while (end < lines.length && continuesStatement.test(lines[end] ?? "")) {
        end++
      }
      statements.push(withoutComments(Array.join(Array.take(Array.drop(lines, i), end - i), "\n")))
      i = end
    }
  }
  return statements
}

/** What a file's source declares, exports and imports, read statement by statement. */
export const sourceModuleOf = (text: string): SourceModule => {
  const declarations: Array<SourceDeclaration> = []
  const exports: Array<readonly [name: string, source: readonly [from: string, name: string]]> = []
  const reexports: Array<string> = []
  const imports: Array<readonly [local: string, source: readonly [from: string, name: string]]> = []
  const declare = (declaration: SourceDeclaration, exported: boolean) => {
    declarations.push(declaration)
    if (exported) {
      exports.push([declaration.name, ["", declaration.name]])
    }
  }
  for (const statement of statementsOf(text)) {
    const namespace = String.match(/^import \* as ([$_\p{ID_Start}][$\p{ID_Continue}]*) from "([^"]+)"/u)(statement)
    const named = String.match(/^import (?:[$_\p{ID_Start}][$\p{ID_Continue}]*, )?\{([^}]*)\} from "([^"]+)"/u)(
      statement
    )
    const list = String.match(/^export \{([^}]*)\}(?: from "([^"]+)")?/u)(statement)
    const all = String.match(/^export \* from "([^"]+)"/u)(statement)
    const fn = String.match(/^(export )?(?:async )?function\*? ?([$_\p{ID_Start}][$\p{ID_Continue}]*)/u)(statement)
    const constant = String.match(/^(export )?const /u)(statement)
    if (Option.isSome(namespace)) {
      const [, local = "", from = ""] = namespace.value
      imports.push([local, [from, "*"]])
    } else if (Option.isSome(named)) {
      const [, entries = "", from = ""] = named.value
      for (const [name, local] of entriesOf(entries)) {
        imports.push([local, [from, name]])
      }
    } else if (Option.isSome(list)) {
      const [, entries = "", from = ""] = list.value
      for (const [name, exported] of entriesOf(entries)) {
        exports.push([exported, [from, name]])
      }
    } else if (Option.isSome(all)) {
      reexports.push(all.value[1] ?? "")
    } else if (Option.isSome(fn)) {
      const [, exported, name = ""] = fn.value
      declare({ name, isFunctionDeclaration: true, type: "", init: "" }, exported !== undefined)
    } else if (Option.isSome(constant)) {
      const [whole, exported] = constant.value
      for (const part of partsOf(String.slice(whole.length)(statement), ",")) {
        for (const declaration of Option.toArray(declaratorOf(part))) {
          declare(declaration, exported !== undefined)
        }
      }
    }
  }
  return {
    declarations: new Map(Array.map(declarations, (declaration) => [declaration.name, declaration] as const)),
    exports: new Map(exports),
    reexports,
    imports: new Map(imports)
  }
}

/**
 * The declaration that `name`, an export of the module at `file`, names, and
 * the file that holds it: followed through `export { … }` lists, with or
 * without `from`, the imports a list passes on, and `export * from`, a few
 * modules deep at most, which also ends a cycle. `sourceAt` reads a module,
 * and `pathOf` gives the file an import path names from `file`, if it is one
 * of this repo's.
 */
export const exportedDeclarationOf = (
  sourceAt: (file: string) => SourceModule,
  pathOf: (from: string, file: string) => Option.Option<string>,
  file: string,
  name: string,
  hops = 0
): Option.Option<readonly [declaration: SourceDeclaration, file: string]> => {
  if (hops > 8) {
    return Option.none()
  }
  const module = sourceAt(file)
  const exportedBy = (from: string, exported: string) =>
    Option.flatMap(pathOf(from, file), (path) => exportedDeclarationOf(sourceAt, pathOf, path, exported, hops + 1))
  return Option.match(Option.fromUndefinedOr(module.exports.get(name)), {
    onNone: () => Array.findFirst(module.reexports, (from) => exportedBy(from, name)),
    onSome: ([from, local]) =>
      from !== ""
        ? exportedBy(from, local)
        : Option.orElse(
            Option.map(
              Option.fromUndefinedOr(module.declarations.get(local)),
              (declaration) => [declaration, file] as const
            ),
            // A name the file imports and passes on: `import { a } from "./a.ts"`, then `export { a }`.
            () =>
              Option.flatMap(Option.fromUndefinedOr(module.imports.get(local)), ([importedFrom, imported]) =>
                imported === "*" ? Option.none() : exportedBy(importedFrom, imported)
              )
          )
  })
}

/** Whether `init`, a const's value, writes out a function: an arrow, `async`, or `function`. */
export const isFunctionExpression = (init: string): boolean => {
  if (/^(?:async\b|function\b)/u.test(init)) {
    return true
  }
  const shape = shapeOf(init)
  const typeParameters = String.startsWith("<")(shape) ? closing(shape, 0) + 1 : 0
  const rest = String.slice(typeParameters)(shape)
  const parameters = typeParameters + rest.length - String.trimStart(rest).length
  if (!String.startsWith("(")(String.trimStart(rest))) {
    return false
  }
  // After the parameters, an arrow or the arrow's return type: `(a) => a`, `(a): A => a`.
  const after = String.trimStart(String.slice(closing(shape, parameters) + 1)(shape))
  return String.startsWith("=>")(after) || String.startsWith(":")(after)
}

/**
 * The callee and the number of arguments of `init` when it is one call of a
 * name or a chain of members and nothing more: `Schema.decodeUnknownResult(schema)`,
 * not `f(a).pipe(g)`, nor one with a spread argument, whose count is unknown.
 */
export const callOf = (init: string): Option.Option<readonly [callee: ReadonlyArray<string>, argumentCount: number]> =>
  Option.flatMap(
    String.match(/^([$_\p{ID_Start}][$\p{ID_Continue}]*(?:\.[$_\p{ID_Start}][$\p{ID_Continue}]*)*)\(/u)(init),
    ([whole, callee = ""]) => {
      const shape = shapeOf(init)
      const open = whole.length - 1
      const close = closing(shape, open)
      const passed = partsOf(String.slice(open + 1, close)(init), ",")
      return String.trim(String.slice(close + 1)(shape)) === "" &&
        !Array.some(passed, (argument) => String.startsWith("...")(argument))
        ? Option.some([String.split(callee, "."), passed.length] as const)
        : Option.none()
    }
  )
