/**
 * Reads the call signatures of the functions a `.d.ts` file declares, for
 * `no-point-free` in `plugin.ts`, which asks them whether a call of one of
 * Effect's functions gives back a function: a dual called data-last,
 * `String.split(",")`, or a curried function, `String.replace("a", "b")`;
 * and for `data-first`, which asks whether such a call has a form that takes
 * its data first, `String.split(s, ",")`.
 *
 * It reads `.d.ts` text as `tsc` writes it: each top-level declaration starts
 * a line (`export declare const name: Type;`, `export declare function
 * name(...): Type;`), and a dual's overloads are the call signatures of its
 * type, `{ (f): (self) => B; (self, f): B; }`. A type it cannot read as call
 * signatures, such as a named one (`fn.Traced`), gives none.
 */
import { Array, Data, Option, Predicate, String } from "effect"

export interface Signature {
  readonly minArguments: number
  readonly maxArguments: number
  readonly returnsFunction: boolean
  /**
   * Whether the first parameter is the data the function works on, which
   * Effect names `self` in a dual's data-first overload. `Layer.effect(tag,
   * effect)` and `Layer.effect(tag)(effect)` take their first argument first
   * in both forms, so it is no dual to call data-first.
   */
  readonly selfFirst: boolean
}

/**
 * What a module declares under a name. `from` is an import path as the file
 * spells it, `./Parser.ts`, or `""` for the file itself.
 */
export type Declaration = Data.TaggedEnum<{
  Function: { readonly signatures: ReadonlyArray<Signature> }
  /** Another declaration under a new name: `typeof Parser.is`, `export { is } from "./Parser.ts"`. */
  Alias: { readonly from: string; readonly path: ReadonlyArray<string> }
  Namespace: { readonly from: string }
}>

export const Declaration = Data.taggedEnum<Declaration>()

export interface Module {
  readonly declarations: ReadonlyMap<string, Declaration>
  // The modules `export * from` passes on, for a name the file does not declare.
  readonly reexports: ReadonlyArray<string>
}

type Imports = ReadonlyMap<string, readonly [from: string, name: string]>

/**
 * The bracket depth before each character of `text`, and after the last. A
 * string is one level deeper than its quotes, so nothing in it is at the top
 * level, and the `>` of `=>` closes nothing.
 */
export const depthsOf = (text: string): Array<number> => {
  const depths: Array<number> = []
  let depth = 0
  let quote = ""
  for (let i = 0; i < text.length; i++) {
    const char = text[i] ?? ""
    depths.push(quote === "" ? depth : depth + 1)
    if (quote !== "") {
      if (char === "\\") {
        depths.push(depth + 1)
        i++
      } else if (char === quote) {
        quote = ""
      }
    } else if (char === '"' || char === "'" || char === "`") {
      quote = char
    } else if (char === "=" && text[i + 1] === ">") {
      depths.push(depth)
      i++
    } else if (String.includes("([{<", char)) {
      depth++
    } else if (String.includes(")]}>", char)) {
      depth--
    }
  }
  depths.push(depth)
  return depths
}

/** The first index from `from` of `char` outside brackets and strings, or the length of `text`. */
const nextTopLevel = (text: string, depths: ReadonlyArray<number>, from: number, char: string): number => {
  let i = from
  while (i < text.length && !(depths[i] === 0 && text[i] === char)) {
    i++
  }
  return i
}

/** The parts of `text` between its top-level `separator`s, trimmed, without empty ones. */
const splitTopLevel = (text: string, separator: string): Array<string> => {
  const depths = depthsOf(text)
  const parts: Array<string> = []
  for (let from = 0; from <= text.length;) {
    const to = nextTopLevel(text, depths, from, separator)
    parts.push(String.trim(String.slice(text, from, to)))
    from = to + 1
  }
  return Array.filter(parts, (part) => part !== "")
}

/** The index of the bracket that closes the one at `open`. */
export const closing = (text: string, open: number): number => {
  const depths = depthsOf(text)
  const outside = depths[open] ?? 0
  let i = open + 1
  while (i < text.length && depths[i + 1] !== outside) {
    i++
  }
  return i
}

const isRest = (parameter: string): boolean => String.startsWith(parameter, "...")

const isOptional = (parameter: string): boolean => {
  const name = String.slice(parameter, 0, nextTopLevel(parameter, depthsOf(parameter), 0, ":"))
  return isRest(parameter) || String.endsWith(String.trim(name), "?")
}

/**
 * One signature: `<A>(self: A, n?: number) => B` when `separator` is `=>`,
 * `<A>(self: A): B` when it is `:`. Nothing when `text` is not one, `(A | B)[]`.
 */
const signatureOf = (text: string, separator: "=>" | ":"): Option.Option<Signature> => {
  const trimmed = String.trim(text)
  const typeParameters = String.startsWith(trimmed, "<") ? closing(trimmed, 0) + 1 : 0
  const rest = String.trimStart(String.slice(trimmed, typeParameters))
  if (!String.startsWith(rest, "(")) {
    return Option.none()
  }
  const close = closing(rest, 0)
  const after = String.trimStart(String.slice(rest, close + 1))
  if (!String.startsWith(after, separator)) {
    return Option.none()
  }
  // `this` types the receiver; a caller passes no argument for it.
  const parameters = Array.filter(splitTopLevel(String.slice(rest, 1, close), ","), (p) => !/^this\??:/u.test(p))
  return Option.some({
    minArguments: Array.filter(parameters, (p) => !isOptional(p)).length,
    maxArguments: Array.some(parameters, (p) => isRest(p)) ? Infinity : parameters.length,
    returnsFunction: Option.isSome(signatureOf(String.slice(after, separator.length), "=>")),
    selfFirst: Option.exists(Array.head(parameters), (first) => /^self\??:/u.test(first))
  })
}

/** The members of an object type's body, separated by `;`, `,` or a line break that is not a continuation. */
const membersOfObjectType = (body: string): Array<string> => {
  const depths = depthsOf(body)
  const parts: Array<string> = []
  let from = 0
  for (let i = 0; i <= body.length; i++) {
    const char = body[i] ?? ""
    const atEnd = i === body.length
    const isDelimiter = !atEnd && depths[i] === 0 && (char === ";" || char === ",")
    const isBreak = !atEnd && depths[i] === 0 && char === "\n"
    if (!atEnd && !isDelimiter && !isBreak) {
      continue
    }
    const before = String.trim(String.slice(body, from, i))
    if (
      isBreak &&
      (before === "" ||
        /(?:[:|&]|=>)$/u.test(before) ||
        /^(?:[|&?:]|=>)/u.test(String.trimStart(String.slice(body, i + 1))))
    ) {
      continue
    }
    if (before !== "") {
      parts.push(before)
    }
    from = i + 1
  }
  return parts
}

/**
 * The signatures of a `const`'s type: an arrow's, the call signatures of an
 * object type, or those of each part of an intersection, `((f) => g) & ((self, f) => b)`.
 */
export const signaturesOfType = (type: string): Array<Signature> =>
  Array.flatMap(splitTopLevel(type, "&"), (part) => {
    if (String.startsWith(part, "{") && closing(part, 0) === part.length - 1) {
      return Array.flatMap(membersOfObjectType(String.slice(part, 1, -1)), (member) =>
        /^[<(]/u.test(member) ? Option.toArray(signatureOf(member, ":")) : []
      )
    }
    return String.startsWith(part, "(") && closing(part, 0) === part.length - 1
      ? signaturesOfType(String.slice(part, 1, -1))
      : Option.toArray(signatureOf(part, "=>"))
  })

/** The entries of an import or export list, `a, b as c, type D`, each as its name and the name it takes. */
export const entriesOf = (list: string): Array<readonly [name: string, local: string]> =>
  Array.flatMap(splitTopLevel(list, ","), (entry) =>
    Option.toArray(
      Option.map(
        String.match(
          entry,
          /^(?!type\s)([$_\p{ID_Start}][$\p{ID_Continue}]*)(?:\s+as\s+([$_\p{ID_Start}][$\p{ID_Continue}]*))?$/u
        ),
        ([, name = "", local]) => [name, local ?? name] as const
      )
    )
  )

/** The names a file imports, each with where from and under which name, `*` for a namespace. */
const importsOf = (code: string): Imports =>
  new Map([
    ...Array.map(
      Array.fromIterable(String.matchAll(code, /^import (?:type )?\* as ([\w$]+) from "([^"]+)";/gmu)),
      ([, local = "", from = ""]) => [local, [from, "*"] as const] as const
    ),
    ...Array.flatMap(
      Array.fromIterable(String.matchAll(code, /^import (?:type )?\{([^}]*)\} from "([^"]+)";/gmu)),
      ([, list = "", from = ""]) =>
        Array.map(entriesOf(list), ([name, local]) => [local, [from, name] as const] as const)
    )
  ])

/** A declaration whose type is another's, `typeof Parser.is`, as an alias of it. */
const aliasOf = (type: string, imports: Imports): Option.Option<Declaration> =>
  Option.map(String.match(type, /^typeof ([\w$]+(?:\.[\w$]+)*)$/u), ([, reference = ""]) => {
    const [head, ...tail] = String.split(reference, ".")
    return Option.match(Option.fromUndefinedOr(imports.get(head)), {
      onNone: () => Declaration.Alias({ from: "", path: [head, ...tail] }),
      onSome: ([from, name]) => Declaration.Alias({ from, path: name === "*" ? tail : [name, ...tail] })
    })
  })

/** A module's declarations, read from its `.d.ts` text. */
export const moduleOf = (text: string): Module => {
  // Comments go and strings stay, so that a quoted `//` or `/*` is not taken for a comment.
  const code = String.replaceAll(
    text,
    /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\[\s\S])*`)|\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu,
    "$1"
  )
  const depths = depthsOf(code)
  const imports = importsOf(code)
  const declarations = new Map<string, Declaration>()

  for (const match of String.matchAll(code, /^(?:export )?declare (const|function) ([\w$]+)/gmu)) {
    const [whole, kind, name = ""] = match
    const start = (match.index ?? 0) + whole.length
    const declared = String.trim(String.slice(code, start, nextTopLevel(code, depths, start, ";")))
    if (kind === "function") {
      const known = declarations.get(name)
      const overloads = Predicate.isTagged(known, "Function") ? known.signatures : []
      declarations.set(
        name,
        Declaration.Function({ signatures: [...overloads, ...Option.toArray(signatureOf(declared, ":"))] })
      )
    } else {
      const type = String.trim(String.slice(declared, 1))
      declarations.set(
        name,
        Option.getOrElse(aliasOf(type, imports), () => Declaration.Function({ signatures: signaturesOfType(type) }))
      )
    }
  }
  for (const [, name = "", from = ""] of String.matchAll(code, /^export \* as ([\w$]+) from "([^"]+)";/gmu)) {
    declarations.set(name, Declaration.Namespace({ from }))
  }
  for (const [, list = "", from] of String.matchAll(code, /^export \{([^}]*)\}(?: from "([^"]+)")?;/gmu)) {
    for (const [name, exported] of entriesOf(list)) {
      // Without `from`, it passes on a name of the file's own, or one it imports.
      const source = from === undefined ? Option.fromUndefinedOr(imports.get(name)) : Option.some([from, name] as const)
      declarations.set(
        exported,
        Option.match(source, {
          onNone: () => Declaration.Alias({ from: "", path: [name] }),
          onSome: ([path, original]) =>
            original === "*"
              ? Declaration.Namespace({ from: path })
              : Declaration.Alias({ from: path, path: [original] })
        })
      )
    }
  }
  return {
    declarations,
    reexports: Array.map(
      Array.fromIterable(String.matchAll(code, /^export \* from "([^"]+)";/gmu)),
      ([, from = ""]) => from
    )
  }
}

/**
 * Whether a call with `argumentCount` arguments gives back a function: every
 * signature that takes that many returns one. A dual whose data-last form has
 * optional parameters can take the same count both ways; it is left alone.
 */
export const givesFunction = (signatures: ReadonlyArray<Signature>, argumentCount: number): boolean => {
  const taking = Array.filter(signatures, (s) => s.minArguments <= argumentCount && argumentCount <= s.maxArguments)
  return Array.isReadonlyArrayNonEmpty(taking) && Array.every(taking, (s) => s.returnsFunction)
}
