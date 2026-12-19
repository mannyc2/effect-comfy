/**
 * This repo's own oxlint rules, loaded through `jsPlugins` in `.oxlintrc.json`.
 *
 * - `effect-comfy/no-point-free`: pass a callback as a lambda that calls the
 *   function, `Effect.map((x) => f(x))`, never the function itself,
 *   `Effect.map(f)`, and build no function with `flow`. A function passed
 *   point-free receives whatever the caller passes (an index, a second
 *   argument), loses its generics and overloads, and hides what it is called
 *   with. The arguments of `pipe` and the pipeables after an `Effect.fn` body
 *   transform an effect rather than being called back, so they stay as they are.
 *
 * - `effect-comfy/data-first`: call one of Effect's duals with its data first,
 *   `String.endsWith(name, ".png")`, never data-last and applied at once,
 *   `String.endsWith(".png")(name)`: the curried call builds a function only
 *   to call it, and reads backwards. A dual is known by its overloads in
 *   effect's `.d.ts`, as `no-point-free` knows them: one that takes the
 *   arguments given, its first not named `self`, gives back a function, and
 *   one that takes one more, the first named `self`, gives back the result. A
 *   curried function with no data-first form (`String.normalize("NFC")(s)`,
 *   `Schema.decodeUnknownSync(schema)(input)`) is left as it is, and so are
 *   `Layer.effect(tag)(effect)`, whose data-first form takes the tag first
 *   too, and `Semaphore.withPermit(lock)(effect)` or `FiberSet.run(set)(effect)`,
 *   which take their data first in both forms. `oxlint --fix` moves the data
 *   in front when that cannot change what either gives: when neither does
 *   anything as it is evaluated (a call, `yield`, an assignment, or reading a
 *   member, which can run a getter), or when the other is stable. Stable is a
 *   literal, a function, a `const`, a parameter never assigned, an import of a
 *   namespace or of an export the plugin sees is a `const` or a function, and
 *   an array or object of these; a template, a sign (`-n`) or a computed key
 *   only of literals, since turning a name into a string or a number calls its
 *   `toString` or `valueOf`. Otherwise it reports and leaves the order to you.
 *
 * - `effect-comfy/record-get`: read a record by a key the code does not spell
 *   out with `Record.get`, never `record[key]` followed by `??`, `||` or `?.`,
 *   and check such a key with `Record.has` before writing it with `??=` or
 *   `||=`. On a plain object, `record[key]` also finds `Object.prototype`'s
 *   keys (`toString`, `constructor`), so a caller's `"toString"` reads a
 *   function where the code expects nothing, and `??=` keeps that function
 *   and sets nothing. The rule sees the lookup through a cast or an assertion
 *   (`(record[key] as T) ?? x`, `record[key]!`) and an optional step before
 *   the key (`record?.[key]`). A literal key (`inputs["seed"]`, `row[0]`) is
 *   allowed, and so is an index the code computes (`row[i - 1]`,
 *   `row[row.length]`); without types the rule cannot tell an array read by a
 *   plain variable from a record, so read an array with `Array.get` too.
 *
 * - `effect-comfy/no-invisible-characters`: write a character that takes no
 *   room on screen (a zero-width or direction-changing character, a filler, a
 *   variation selector) as its `\u` escape. Typed raw, it cannot be seen in an
 *   editor or a review, so a regex, a string or a name holds more than it shows.
 *
 * - `effect-comfy/well-formed`: test for a lone surrogate with
 *   `String.isWellFormed` and replace one with `String.toWellFormed`, never
 *   with a regex of `\p{Surrogate}` (or `\p{Cs}`, `\p{gc=Cs}`, ...), in a
 *   literal or `new RegExp("...")`. The regex copies what Effect's `String`
 *   already does, and each copy is one more to get right.
 *
 * - `effect-comfy/search-params`: read a request's query with
 *   `UrlParams.getFirst` (or `getAll`), never through `HttpServerRequest`'s
 *   `ParsedSearchParams` or `searchParamsFromURL`. These give a repeated
 *   parameter as an array, so a read that expects a string (`params.x ===
 *   "true"`, `Predicate.isString(params.x)`) takes `?x=a&x=b` for no `x` at
 *   all, where a server such as aiohttp reads the first value. `UrlParams`
 *   makes every read pick which value it means. `schemaSearchParams` is
 *   allowed: a schema that expects a string fails on an array rather than
 *   reading it as absent.
 *
 * Without types, `no-point-free` knows a function by its declaration: a function or
 * an arrow in the same file, a `const` built by `Effect.fn` or by a call that
 * gives back a function, a call of one of Effect's functions that gives back
 * one, a call of a curried arrow in the same file, a lower-case export of one
 * of Effect's modules (imported from an entry point, `effect/http`, or from
 * one of its modules, `effect/http/HttpServerRequest`), an export of one of
 * this repo's files, and `Number`, `Boolean` and the like. Whether a call of
 * Effect's gives back a function, its overloads in effect's published `.d.ts`
 * say: a dual called data-last (`String.split(",")`, `Array.map(f)`,
 * `Option.getOrElse(f)`), a curried function (`String.replace(a, b)`,
 * `Schema.decodeUnknownSync(s)`).
 *
 * An export of one of this repo's files is a function when its file declares
 * it with `function`, types it as one, writes it out as an arrow, or builds it
 * with `Effect.fn` or a call of Effect's that gives back a function
 * (`Schema.decodeUnknownResult(schema)`). The rule reads the file an import
 * names by its path, a namespace that a barrel imported by its path exports,
 * or one that a workspace package's entry point exports (`import { Template }
 * from "effect-comfy/workflow"`), and follows the name through `export { ... }`
 * lists, with or without `from`, and `export * from`. A file that is not
 * there tells it nothing. `sources.ts` says how it reads one.
 *
 * A value built by `Schema.TaggedUnion`, `Data.taggedEnum`, or a pipe whose
 * last step is `Schema.toTaggedUnion(tag)`, in the same file or exported by
 * one of this repo's files, is known by its members, however deep the chain
 * that reads them: `RunEvent.guards.Started`, `Shape.match({...})`,
 * `Shape.cases.Circle.make`, `Step.$is("Done")`, a tagged enum's constructors.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the rule reads the files a module imports from
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { NodePath } from "@effect/platform-node"
import { Array, Effect, Match, Option, Path, Predicate, Record, Result, Schema, String } from "effect"
import { invisible } from "../../packages/effect-comfy/src/internal/invisible.ts"
import {
  type Declaration,
  type Module,
  type Signature,
  givesFunction,
  moduleOf,
  signaturesOfType
} from "./declarations.ts"
import {
  type SourceDeclaration,
  type SourceImports,
  type SourceModule,
  type Tagged,
  callOf,
  exportedDeclarationOf,
  isFunctionExpression,
  makesTagged,
  sourceModuleOf,
  taggedOfInit
} from "./sources.ts"

/** An ESTree node as oxlint hands it over. */
interface AstNode {
  readonly type: string
  readonly range: [number, number]
}

/** The parts of an ESTree node the rule reads. */
interface Node extends AstNode {
  readonly type: string
  readonly name?: string
  readonly object?: Node
  readonly property?: Node
  readonly computed?: boolean
  readonly callee?: Node
  readonly arguments?: ReadonlyArray<Node>
  readonly properties?: ReadonlyArray<Node>
  readonly value?: unknown
  readonly body?: unknown
  readonly kind?: string
  readonly init?: Node | null
  readonly source?: Node
  readonly imported?: Node
  readonly specifiers?: ReadonlyArray<Node>
  readonly shorthand?: boolean
  readonly operator?: string
  readonly left?: Node
  readonly right?: Node
  // What a cast, an assertion or a chain wraps; an arrow's is whether its body is an expression.
  readonly expression?: unknown
  readonly optional?: boolean
  readonly expressions?: ReadonlyArray<Node>
  readonly quasis?: ReadonlyArray<Node>
  readonly argument?: Node | null
  readonly elements?: ReadonlyArray<Node | null>
  readonly key?: Node
  readonly regex?: unknown
  readonly typeArguments?: Node | null
}

/** A token or a comment: `(`, `,`, `// note`. */
interface Token {
  readonly type: string
  readonly value: string
  readonly range: [number, number]
}

interface TokenOptions {
  readonly filter?: (token: Token) => boolean
  readonly includeComments?: boolean
}

interface Definition {
  readonly type: string
  readonly node: AstNode
  readonly parent?: AstNode | null
}

interface Variable {
  readonly defs: ReadonlyArray<Definition>
  readonly references: ReadonlyArray<{ isWrite(): boolean }>
}

interface Scope {
  readonly set: ReadonlyMap<string, Variable>
  readonly upper: Scope | null
}

/** An edit `oxlint --fix` makes: `text` in place of what `range` covers. */
interface Fix {
  readonly range: [number, number]
  readonly text: string
}

interface Fixer {
  replaceTextRange(range: [number, number], text: string): Fix
}

interface Context {
  readonly filename: string
  readonly sourceCode: {
    readonly text: string
    readonly visitorKeys: Readonly<Record<string, ReadonlyArray<string>>>
    getScope(node: AstNode): Scope
    getTokenAfter(node: Pick<AstNode, "range">, options: TokenOptions): Token | null
    getTokenBefore(node: Pick<AstNode, "range">, options?: TokenOptions): Token | null
    getLastToken(node: Pick<AstNode, "range">): Token | null
    commentsExistBetween(left: Pick<AstNode, "range">, right: Pick<AstNode, "range">): boolean
  }
  report(diagnostic: {
    readonly node: Pick<AstNode, "range">
    readonly message: string
    readonly fix?: (fixer: Fixer) => Fix
  }): void
}

interface Import {
  readonly from: string
  // The exported name, `*` for a namespace.
  readonly name: string
}

type EffectName = readonly [from: string, path: ReadonlyArray<string>]

// Effect's entry points this repo imports from, read to tell its functions from its values.
const effectModules: Readonly<Record<string, unknown>> = {
  effect: await import("effect"),
  "effect/ai": await import("effect/ai"),
  "effect/cli": await import("effect/cli"),
  "effect/crypto": await import("effect/crypto"),
  "effect/encoding": await import("effect/encoding"),
  "effect/http": await import("effect/http"),
  "effect/process": await import("effect/process"),
  "effect/rpc": await import("effect/rpc"),
  "effect/socket": await import("effect/socket"),
  "effect/testing": await import("effect/testing")
}

/**
 * The Effect functions, by module, a `const` can be built with that give back
 * a function, though their types name what they give (`fn.Traced`), so their
 * overloads cannot tell.
 */
const makesFunction: Readonly<Record<string, RegExp>> = {
  Effect: /^(?:fn|fnUntraced)$/u,
  Function: /^dual$/u
}

const { dirname, join, resolve } = Effect.runSync(Effect.provide(Path.Path, NodePath.layer))

const effectDist = resolve(import.meta.dirname, "../../node_modules/effect/dist")

/**
 * The `.d.ts` file of what an import from effect names, as its `exports` map
 * them: `effect/http` is `http/index.d.ts`, `effect/String` is `String.d.ts`.
 */
const effectFileOf = (from: string): Option.Option<string> => {
  const subpath = from === "effect" ? "" : String.slice(from, "effect/".length)
  return Array.findFirst([join(effectDist, subpath, "index.d.ts"), join(effectDist, `${subpath}.d.ts`)], (file) =>
    existsSync(file)
  )
}

// Each `.d.ts` file's declarations, read once for every file a lint run checks: `Effect.d.ts` alone is 900 KB.
const modules = new Map<string, Module>()

const moduleAt = (file: string): Module => {
  const module =
    modules.get(file) ??
    (existsSync(file) ? moduleOf(readFileSync(file, "utf8")) : { declarations: new Map(), reexports: [] })
  modules.set(file, module)
  return module
}

/**
 * What `path` names in the module of `file`: `["String", "split"]` in
 * effect's `index.d.ts` is the function `split` in `String.d.ts`, and
 * `["String"]` the namespace. Namespaces and aliases are followed to the file
 * that declares it, visiting each file and path at most once and a few files
 * deep at most. A `const` or a function is found; a `let`, a `var` or a
 * class, which the reader does not read, is not.
 */
const declarationAt = (file: string, path: ReadonlyArray<string>): Option.Option<Declaration> => {
  const visited = new Set<string>()
  const walk = (at: string, current: ReadonlyArray<string>, hops: number): Option.Option<Declaration> => {
    const [name, ...rest] = current
    const key = `${at}\0${Array.join(current, "\0")}`
    if (name === undefined || hops > 8 || visited.has(key)) {
      return Option.none()
    }
    visited.add(key)
    const module = moduleAt(at)
    // The file's imports spell the `.d.ts` file of a module as its source, `./Parser.ts`.
    const fileOf = (from: string) => (from === "" ? at : resolve(dirname(at), String.replace(from, /\.ts$/u, ".d.ts")))
    return Option.match(Option.fromUndefinedOr(module.declarations.get(name)), {
      onNone: () => Option.firstSomeOf(Array.map(module.reexports, (from) => walk(fileOf(from), current, hops + 1))),
      onSome: (declaration) =>
        Match.valueTags(declaration, {
          Function: () => (Array.isReadonlyArrayEmpty(rest) ? Option.some(declaration) : Option.none()),
          Namespace: ({ from }) =>
            Array.isReadonlyArrayEmpty(rest) ? Option.some(declaration) : walk(fileOf(from), rest, hops + 1),
          Alias: (alias) => walk(fileOf(alias.from), [...alias.path, ...rest], hops + 1)
        })
    })
  }
  return walk(file, path, 0)
}

/** The signatures of the function `path` names in the module of `file`. */
const signaturesAt = (file: string, path: ReadonlyArray<string>): ReadonlyArray<Signature> =>
  Option.match(declarationAt(file, path), {
    onNone: () => [],
    onSome: (declaration) => (Predicate.isTagged(declaration, "Function") ? declaration.signatures : [])
  })

const signature = (
  minArguments: number,
  maxArguments: number,
  returnsFunction: boolean,
  selfFirst = false
): Signature => ({
  minArguments,
  maxArguments,
  returnsFunction,
  selfFirst
})

const anyName = /^/u

// The methods every schema has (`BottomWithoutNew` in Schema.d.ts), none of which gives back a function.
const schemaMethod: ReadonlyArray<readonly [path: ReadonlyArray<RegExp>, signatures: ReadonlyArray<Signature>]> = [
  [[/^(?:make|makeOption|makeEffect|annotate|annotateKey|check|rebuild)$/u], [signature(1, Infinity, false)]]
]

/**
 * The members of a `Tagged` value that are functions, by the names that lead
 * to them, each with its signatures as effect's `.d.ts` declares them:
 * `TaggedUnionUtils` and `TaggedUnionMatch` in Schema.d.ts,
 * `TaggedEnum.Constructor` in Data.d.ts. A tagged union is also a schema, and
 * so is each of its cases. `Data.taggedEnum` gives a proxy whose every other
 * member is the constructor of that tag.
 */
const taggedMembers: Readonly<
  Record<Tagged, ReadonlyArray<readonly [path: ReadonlyArray<RegExp>, signatures: ReadonlyArray<Signature>]>>
> = {
  TaggedUnion: [
    [[/^guards$/u, anyName], [signature(1, 1, false)]],
    [[/^isAnyOf$/u], [signature(1, 1, true)]],
    // A dual: the value to match comes first, or last.
    [[/^match$/u], [signature(2, 2, false, true), signature(1, 1, true)]],
    [[/^matchOrElse$/u], [signature(3, 3, false, true), signature(2, 2, true)]],
    ...schemaMethod,
    ...Array.map(schemaMethod, ([path, signatures]) => [[/^cases$/u, anyName, ...path], signatures] as const)
  ],
  TaggedEnum: [
    [[/^\$is$/u], [signature(1, 1, true)]],
    [[/^\$match$/u], [signature(1, 1, true), signature(2, 2, false, true)]],
    [[/^[^$]/u], [signature(0, 1, false)]]
  ]
}

/** The signatures of the member of a `Tagged` value that `path` names, if it is a function. */
const taggedMemberAt = (tagged: Tagged, path: ReadonlyArray<string>): Option.Option<ReadonlyArray<Signature>> =>
  Option.map(
    Array.findFirst(
      taggedMembers[tagged],
      ([patterns]) =>
        patterns.length === path.length &&
        Array.every(Array.zip(patterns, path), ([pattern, name]) => pattern.test(name))
    ),
    ([, signatures]) => signatures
  )

/** Globals that code passes point-free most often, `Array.map(xs, Number)`. */
const globalFunctions: ReadonlyArray<string> = [
  "Boolean",
  "Number",
  "String",
  "BigInt",
  "parseInt",
  "parseFloat",
  "encodeURIComponent",
  "decodeURIComponent",
  "encodeURI",
  "decodeURI",
  "isNaN",
  "isFinite"
]

/** A name that starts lower case: a function or a value, never a class, schema or tag. */
const isLowerCase = (name: string): boolean => /^[a-z]/.test(name)

const isEffect = (from: string): boolean => from === "effect" || String.startsWith(from, "effect/")

/** Whether an import names one of this repo's files, `./Template.ts`. */
const isRepoFile = (from: string): boolean => String.startsWith(from, ".") && String.endsWith(from, ".ts")

const property = (value: unknown, name: string): unknown =>
  Predicate.hasProperty(value, name) ? value[name] : undefined

/**
 * The module of Effect's an import path names: an entry point, `effect` or
 * `effect/http`, or one of an entry point's modules, `effect/String` or
 * `effect/http/HttpServerRequest`.
 */
const effectModuleOf = (from: string): unknown =>
  Option.getOrUndefined(
    Option.match(String.match(from, /^(effect(?:\/[a-z]+)?)\/([A-Z]\w*)$/u), {
      onNone: () => Record.get(effectModules, from),
      onSome: ([, entry = "", module = ""]) =>
        Option.map(Record.get(effectModules, entry), (exported) => property(exported, module))
    })
  )

/** The value of an export of Effect's: `Effect` for `import { Effect } from "effect"`, `Effect` for `import * as Effect from "effect/Effect"`. */
const effectExport = (imported: Import): unknown => {
  const module = effectModuleOf(imported.from)
  return imported.name === "*" ? module : property(module, imported.name)
}

/**
 * A workspace package's `package.json`: its name, and the barrel of each
 * entry point under the `@effect-comfy/source` condition.
 */
const manifestOf = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      exports: Schema.Record(
        Schema.String,
        Schema.Union([Schema.String, Schema.Struct({ "@effect-comfy/source": Schema.optional(Schema.String) })])
      )
    })
  )
)

const packagesDir = resolve(import.meta.dirname, "../../packages")

/** The namespaces a barrel exports, by name: `export * as Template from "./Template.ts"`. */
const namespacesOf = (barrel: string): ReadonlyMap<string, string> =>
  new Map(
    Array.map(
      Array.fromIterable(String.matchAll(readFileSync(barrel, "utf8"), /^export \* as (\w+) from "(\.\/[^"]+)"/gm)),
      (match) => [match[1] ?? "", resolve(dirname(barrel), match[2] ?? "")] as const
    )
  )

/**
 * The namespaces each entry point of a workspace package exports, by import
 * path: `export * as Template from "./Template.ts"` in
 * `packages/effect-comfy/src/workflow/index.ts` maps `effect-comfy/workflow`
 * and `Template` to that file.
 */
const barrels: ReadonlyMap<string, ReadonlyMap<string, string>> = new Map(
  Array.flatMap(readdirSync(packagesDir), (folder) => {
    const manifest = join(packagesDir, folder, "package.json")
    if (!existsSync(manifest)) {
      return []
    }
    return Option.match(manifestOf(readFileSync(manifest, "utf8")), {
      onNone: () => [],
      onSome: ({ name, exports }) =>
        Array.filterMap(Record.toEntries(exports), ([subpath, target]) =>
          Predicate.isString(target) || target["@effect-comfy/source"] === undefined
            ? Result.failVoid
            : Result.succeed([
                subpath === "." ? name : `${name}${String.slice(subpath, 1)}`,
                namespacesOf(join(packagesDir, folder, target["@effect-comfy/source"]))
              ] as const)
        )
    })
  })
)

const memberName = (node: Node | undefined): Option.Option<string> =>
  node?.type === "MemberExpression" && node.computed !== true
    ? Option.fromUndefinedOr(node.property?.name)
    : Option.none()

/**
 * The name a chain of members starts from, and the names after it, followed
 * by `after`: `RunEvent` and `["guards", "Started"]` for `RunEvent.guards.Started`.
 */
const chainOf = (
  node: Node | undefined,
  after: ReadonlyArray<string>
): Option.Option<readonly [root: Node, path: ReadonlyArray<string>]> =>
  node?.type === "Identifier"
    ? Option.some([node, after] as const)
    : Option.flatMap(memberName(node), (name) => chainOf(node?.object, [name, ...after]))

/**
 * Whether a call of `callee` with `argumentCount` arguments, in a file that
 * imports `imports`, calls one of Effect's functions that gives back a
 * function: `Schema.decodeUnknownResult(schema)`, as its overloads declare,
 * or `Function.dual(2, f)`.
 */
const effectCallGivesFunction = (
  imports: SourceImports,
  [head = "", ...members]: ReadonlyArray<string>,
  argumentCount: number
): boolean =>
  Option.exists(Option.fromUndefinedOr(imports.get(head)), ([from, name]) => {
    if (!isEffect(from)) {
      return false
    }
    const path = name === "*" ? members : [name, ...members]
    const [module = "", exported = ""] = Array.takeRight(qualifiedName([from, path]), 2)
    return (
      Option.exists(Record.get(makesFunction, module), (pattern) => pattern.test(exported)) ||
      Option.exists(effectFileOf(from), (file) => givesFunction(signaturesAt(file, path), argumentCount))
    )
  })

/**
 * Whether a declaration of one of this repo's files is a function: declared
 * with `function`, typed as one, written out as an arrow, or built by
 * `Effect.fn` or by a call of Effect's that gives back a function, as the
 * imports of its file name it.
 */
const declaresFunction = (declaration: SourceDeclaration, imports: SourceImports): boolean =>
  declaration.isFunctionDeclaration ||
  Array.isReadonlyArrayNonEmpty(signaturesOfType(declaration.type)) ||
  isFunctionExpression(declaration.init) ||
  /^Effect\.fn(?:Untraced)?\(/u.test(declaration.init) ||
  Option.exists(callOf(declaration.init), ([callee, argumentCount]) =>
    effectCallGivesFunction(imports, callee, argumentCount)
  )

/** What a module of this repo's declares when its file is missing: nothing. */
const emptySource: SourceModule = { declarations: new Map(), exports: new Map(), reexports: [], imports: new Map() }

/** The file that an import path of `file` names, when it is one of this repo's, `./Template.ts`. */
const repoPathOf = (from: string, file: string): Option.Option<string> =>
  isRepoFile(from) ? Option.some(resolve(dirname(file), from)) : Option.none()

const isNode = (value: unknown): value is Node => Predicate.hasProperty(value, "type") && Predicate.isString(value.type)

/** The fields of `node` the rule reads. */
const read = (node: AstNode | null | undefined): Node | undefined => (isNode(node) ? node : undefined)

/** Whether `call` is `pipe(...)` or `x.pipe(...)`, whose arguments transform its value. */
const isPipe = (call: Node): boolean =>
  (call.callee?.type === "Identifier" && call.callee.name === "pipe") ||
  Option.contains(memberName(call.callee), "pipe")

/** The arguments of `call` that are called back: all of them, but only the body of an `Effect.fn`. */
const callbacksOf = (call: Node): ReadonlyArray<Node> => {
  const all = call.arguments ?? []
  const callee = call.callee?.type === "CallExpression" ? call.callee.callee : call.callee
  const isFn = Option.exists(memberName(callee), (name) => name === "fn" || name === "fnUntraced")
  return isFn ? Array.take(all, 1) : all
}

/** An argument, or the values of an options object (`{ onSome: f }`) other than shorthands. */
const candidatesOf = (argument: Node): ReadonlyArray<Node> =>
  argument.type === "ObjectExpression"
    ? Array.filter(
        Array.map(
          Array.filter(argument.properties ?? [], (entry) => entry.type === "Property" && entry.shorthand !== true),
          (entry) => entry.value
        ),
        (value) => isNode(value)
      )
    : [argument]

const nameOf = (node: Node): string =>
  Match.value(node).pipe(
    Match.withReturnType<string>(),
    Match.when({ type: "Identifier" }, (id) => id.name ?? ""),
    Match.when({ type: "CallExpression" }, (call) => `${nameOf(call.callee ?? call)}(...)`),
    Match.when(
      { type: "MemberExpression" },
      (member) => `${member.object === undefined ? "" : nameOf(member.object)}.${member.property?.name ?? ""}`
    ),
    Match.orElse(() => "")
  )

// A type and a value can share a name, `type Place = ...` then `const Place =
// Data.taggedEnum<Place>()`, in either order: the value is what code calls.
const valueDefinitionOf = (variable: Variable): Option.Option<Definition> =>
  Option.orElse(
    Array.findFirst(variable.defs, (definition) => definition.type !== "Type"),
    () => Array.head(variable.defs)
  )

/** Where the file `context` lints declares a name, and what it imports under one. */
const bindingsIn = (context: Context) => {
  const variableOf = (id: Node): Option.Option<Variable> => {
    const lookUp = (scope: Scope | null): Option.Option<Variable> =>
      scope === null
        ? Option.none()
        : Option.orElse(Option.fromUndefinedOr(scope.set.get(id.name ?? "")), () => lookUp(scope.upper))
    return lookUp(context.sourceCode.getScope(id))
  }

  const definitionOf = (id: Node): Option.Option<Definition> =>
    Option.flatMap(variableOf(id), (variable) => valueDefinitionOf(variable))

  const importOf = (id: Node): Option.Option<Import> =>
    Option.flatMap(definitionOf(id), (definition) => {
      const from = property(read(definition.parent)?.source, "value")
      if (definition.type !== "ImportBinding" || !Predicate.isString(from)) {
        return Option.none()
      }
      return Option.some({
        from,
        name:
          definition.node.type === "ImportNamespaceSpecifier"
            ? "*"
            : (read(definition.node)?.imported?.name ?? "default")
      })
    })

  /**
   * Whether `id` names what no code can change: a `const`, a parameter never
   * assigned, or an import that `isConstant` says its module cannot change.
   * An import is a live binding of the export, which its module may assign.
   */
  const isUnchanging = (id: Node, isConstant: (imported: Import) => boolean): boolean =>
    Option.exists(variableOf(id), (variable) =>
      Option.exists(
        valueDefinitionOf(variable),
        (definition) =>
          (definition.type === "ImportBinding" && Option.exists(importOf(id), (imported) => isConstant(imported))) ||
          (definition.type === "Variable" && read(definition.parent)?.kind === "const") ||
          (definition.type === "Parameter" && !Array.some(variable.references, (reference) => reference.isWrite()))
      )
    )

  /**
   * What `node`, a name or a chain of members, reads from effect: the module
   * it is imported from and the names that lead to it there. `String.split`
   * with `import { String } from "effect"` is `effect` and `["String",
   * "split"]`; `R.ParsedSearchParams` with `import * as R from
   * "effect/http/HttpServerRequest"` is that module and `["ParsedSearchParams"]`.
   */
  const effectNameOf = (node: Node | undefined): Option.Option<EffectName> =>
    node?.type === "Identifier"
      ? Option.map(
          Option.filter(importOf(node), (imported) => isEffect(imported.from)),
          (imported) => [imported.from, imported.name === "*" ? [] : [imported.name]] as const
        )
      : Option.flatMap(memberName(node), (name) =>
          Option.map(effectNameOf(node?.object), ([from, path]) => [from, [...path, name]] as const)
        )

  return { definitionOf, importOf, effectNameOf, isUnchanging }
}

/**
 * The full name of an `EffectName`, from the import path after `effect`:
 * `["http", "HttpServerRequest", "ParsedSearchParams"]` whether it is read from
 * `effect/http` or `effect/http/HttpServerRequest`, `["Effect", "fn"]` whether
 * from `effect` or `effect/Effect`.
 */
const qualifiedName = ([from, path]: EffectName): ReadonlyArray<string> => [
  ...Array.drop(String.split(from, "/"), 1),
  ...path
]

/**
 * What the names a file uses are, for the rules that read calls: where each
 * is declared or imported from, and the signatures of what a call calls, one
 * of Effect's functions or a member of a `Tagged` value.
 */
const calleesIn = (context: Context) => {
  // Each repo file is read once per linted file, and one that is missing declares nothing.
  const sources = new Map<string, SourceModule>()
  const sourceAt = (file: string): SourceModule => {
    const found = sources.get(file) ?? (existsSync(file) ? sourceModuleOf(readFileSync(file, "utf8")) : emptySource)
    sources.set(file, found)
    return found
  }

  /** The declaration that an export of one of this repo's files names, with the imports of the file that holds it. */
  const exportedAt = (
    file: string,
    name: string
  ): Option.Option<readonly [declaration: SourceDeclaration, imports: SourceImports]> =>
    Option.map(
      exportedDeclarationOf(
        (at) => sourceAt(at),
        (from, at) => repoPathOf(from, at),
        file,
        name
      ),
      ([declaration, at]) => [declaration, sourceAt(at).imports] as const
    )

  const exportIsFunction = (file: string, name: string): boolean =>
    Option.exists(exportedAt(file, name), ([declaration, imports]) => declaresFunction(declaration, imports))
  const repoExportIsFunction = (from: string, name: string): boolean =>
    exportIsFunction(resolve(dirname(context.filename), from), name)

  // Each barrel a file imports from by path is read once per linted file.
  const namespacesByBarrel = new Map<string, ReadonlyMap<string, string>>()
  const namespacesAt = (barrel: string): ReadonlyMap<string, string> => {
    const found = namespacesByBarrel.get(barrel) ?? (existsSync(barrel) ? namespacesOf(barrel) : new Map())
    namespacesByBarrel.set(barrel, found)
    return found
  }

  /**
   * The file of this repo's module that `imported` names as a namespace:
   * `import * as Template from "./Template.ts"`, `import { Template } from
   * "../src/index.ts"` through a barrel, or `import { Template } from
   * "effect-comfy/workflow"` through one of the package's entry points.
   */
  const namespaceFileOf = (imported: Import): Option.Option<string> => {
    if (!isRepoFile(imported.from)) {
      return Option.fromUndefinedOr(barrels.get(imported.from)?.get(imported.name))
    }
    const file = resolve(dirname(context.filename), imported.from)
    return imported.name === "*" ? Option.some(file) : Option.fromUndefinedOr(namespacesAt(file).get(imported.name))
  }

  const { definitionOf, importOf, effectNameOf, isUnchanging: isUnchangingWith } = bindingsIn(context)

  /**
   * Whether the module an import names cannot change what it imports: a
   * namespace (`* as X`, or one a barrel exports with `export * as`), which
   * is always the same object, or a `const` or a function,
   * as effect's `.d.ts` or one of this repo's files declares it (TypeScript
   * and `no-func-assign` keep a function declaration from being assigned).
   * Anything else, a `let` or what a file the plugin cannot read exports, its
   * module may assign after it is imported.
   */
  const isConstantImport = (imported: Import): boolean =>
    imported.name === "*" ||
    Option.isSome(namespaceFileOf(imported)) ||
    (isEffect(imported.from)
      ? Option.exists(effectFileOf(imported.from), (file) => Option.isSome(declarationAt(file, [imported.name])))
      : isRepoFile(imported.from) &&
        Option.isSome(exportedAt(resolve(dirname(context.filename), imported.from), imported.name)))

  const isUnchanging = (id: Node): boolean => isUnchangingWith(id, (imported) => isConstantImport(imported))

  /** Whether `callee` is one of the Effect functions in `table`: `Effect.fn`, or `fn` imported from `effect/Effect`. */
  const isListed = (table: Readonly<Record<string, RegExp>>, callee: Node | undefined): boolean =>
    Option.exists(effectNameOf(callee), (name) => {
      const [module = "", exported = ""] = Array.takeRight(qualifiedName(name), 2)
      return Option.exists(Record.get(table, module), (pattern) => pattern.test(exported))
    })

  /**
   * Where `callee` is declared among effect's `.d.ts` files: the file of the
   * module it is imported from, and the names that lead to it there,
   * `["String", "split"]` for `String.split` with `import { String } from "effect"`.
   */
  const declarationOf = (
    callee: Node | undefined
  ): Option.Option<readonly [file: string, path: ReadonlyArray<string>]> =>
    Option.flatMap(effectNameOf(callee), ([from, path]) =>
      Option.map(effectFileOf(from), (file) => [file, path] as const)
    )

  /** The `Tagged` value that an export of one of this repo's files is. */
  const taggedExportAt = (file: string, name: string): Option.Option<Tagged> =>
    Option.flatMap(exportedAt(file, name), ([declaration]) => taggedOfInit(declaration.init))

  /** The module and name of the Effect function `call` calls, `Schema.TaggedUnion`. */
  const makerOf = (call: Node | undefined): Option.Option<string> =>
    call?.type === "CallExpression"
      ? Option.map(effectNameOf(call.callee), (name) => Array.join(Array.takeRight(qualifiedName(name), 2), "."))
      : Option.none()

  /**
   * What `init`, a `const`'s value, builds: `Schema.TaggedUnion({...})`,
   * `Data.taggedEnum<A>()`, or a pipe whose last step is `Schema.toTaggedUnion(tag)`.
   */
  const taggedInit = (init: Node | null | undefined): Option.Option<Tagged> => {
    if (init?.type !== "CallExpression") {
      return Option.none()
    }
    if (isPipe(init)) {
      return Option.as(
        Option.filter(
          makerOf(Option.getOrUndefined(Array.last(init.arguments ?? []))),
          (maker) => maker === "Schema.toTaggedUnion"
        ),
        "TaggedUnion" as const
      )
    }
    return Option.flatMap(makerOf(init), (maker) => Record.get(makesTagged, maker))
  }

  /**
   * The `Tagged` value a chain of members starts from, and the names of the
   * member it reads: `root` declared in this file, imported from one of this
   * repo's files, or a namespace of one (`ComfySchema` in `ComfySchema.RunEvent.guards.Started`).
   */
  const taggedValueOf = (
    root: Node,
    path: ReadonlyArray<string>
  ): Option.Option<readonly [tagged: Tagged, members: ReadonlyArray<string>]> => {
    const definition = Option.getOrUndefined(definitionOf(root))
    if (definition?.type === "Variable") {
      return read(definition.parent)?.kind === "const"
        ? Option.map(taggedInit(read(definition.node)?.init), (tagged) => [tagged, path] as const)
        : Option.none()
    }
    return Option.flatMap(importOf(root), (imported) => {
      const exported =
        isRepoFile(imported.from) && imported.name !== "*"
          ? Option.map(
              taggedExportAt(resolve(dirname(context.filename), imported.from), imported.name),
              (tagged) => [tagged, path] as const
            )
          : Option.none()
      const [name = "", ...members] = path
      return Option.orElse(exported, () =>
        Option.flatMap(namespaceFileOf(imported), (file) =>
          Option.map(taggedExportAt(file, name), (tagged) => [tagged, members] as const)
        )
      )
    })
  }

  /** The signatures of the member of a `Tagged` value that `node` reads, if it is a function. */
  const taggedMemberOf = (node: Node | undefined): Option.Option<ReadonlyArray<Signature>> =>
    Option.flatMap(chainOf(node, []), ([root, path]) =>
      Option.flatMap(taggedValueOf(root, path), ([tagged, members]) => taggedMemberAt(tagged, members))
    )

  /** The signatures of what `callee` names: one of Effect's functions, as its `.d.ts` declares it, or a member of a `Tagged` value. */
  const signaturesOf = (callee: Node | undefined): ReadonlyArray<Signature> =>
    Option.match(declarationOf(callee), {
      onSome: ([file, path]) => signaturesAt(file, path),
      onNone: () => Option.getOrElse(taggedMemberOf(callee), () => [])
    })

  return {
    definitionOf,
    importOf,
    effectNameOf,
    isUnchanging,
    isListed,
    taggedMemberOf,
    signaturesOf,
    namespaceFileOf,
    exportIsFunction,
    repoExportIsFunction
  }
}

/** Whether `overload` takes `count` arguments. */
const takes = (overload: Signature, count: number): boolean =>
  overload.minArguments <= count && count <= overload.maxArguments

/** Whether a function with these overloads can be called with its data first, in `count` arguments. */
const takesDataFirst = (signatures: ReadonlyArray<Signature>, count: number): boolean =>
  Array.some(signatures, (s) => !s.returnsFunction && s.selfFirst && takes(s, count))

/**
 * Whether a call with `count` arguments of a function with these overloads
 * calls a dual data-last: one of the overloads that take that many gives back
 * a function and does not take `self` first, and one that takes one more, its
 * data first, gives back the result. `String.slice(1)` is one, though
 * `String.slice(s)` is a whole call too. `Effect.fn("name")` and
 * `Context.Service<A, B>()` are not: neither has an overload that takes `self`
 * first. Nor is `Semaphore.withPermit(lock)`: it takes its data first, and
 * gives back a function of the effect that `withPermit(lock, effect)` takes second.
 */
const callsDataLast = (signatures: ReadonlyArray<Signature>, count: number): boolean =>
  Array.some(signatures, (s) => s.returnsFunction && !s.selfFirst && takes(s, count)) &&
  takesDataFirst(signatures, count + 1)

const noPointFree = {
  meta: {
    type: "suggestion" as const,
    docs: { description: "Pass callbacks as lambdas, never point-free, and build no function with flow." }
  },
  create: (context: Context) => {
    const {
      definitionOf,
      importOf,
      effectNameOf,
      isListed,
      taggedMemberOf,
      signaturesOf,
      namespaceFileOf,
      exportIsFunction,
      repoExportIsFunction
    } = calleesIn(context)

    /** Whether `call` gives back a function, as the overloads of what it calls declare. */
    const callGivesFunction = (call: Node): boolean => {
      const passed = call.arguments ?? []
      return (
        !Array.some(passed, (argument) => argument.type === "SpreadElement") &&
        givesFunction(signaturesOf(call.callee), passed.length)
      )
    }

    /** Whether an imported name is a function. */
    const importIsFunction = (imported: Import): boolean =>
      isEffect(imported.from)
        ? Predicate.isFunction(effectExport(imported))
        : isRepoFile(imported.from) && repoExportIsFunction(imported.from, imported.name)

    /** Whether `init`, a `const`'s value, is a function. */
    const initIsFunction = (init: Node | null | undefined): boolean => {
      if (init?.type === "ArrowFunctionExpression" || init?.type === "FunctionExpression") {
        return true
      }
      if (init?.type !== "CallExpression") {
        return false
      }
      const callee = init.callee
      // `Effect.fn("name")(function* () {})`
      if (callee?.type === "CallExpression") {
        return isListed({ Effect: /^(?:fn|fnUntraced)$/ }, callee.callee)
      }
      return isListed(makesFunction, callee) || callGivesFunction(init)
    }

    /** Whether `id` names a function: declared as one here, or imported as one. */
    const identifierIsFunction = (id: Node): boolean =>
      Option.match(definitionOf(id), {
        onNone: () => Array.contains(globalFunctions, id.name ?? ""),
        onSome: (definition) => {
          if (!isLowerCase(id.name ?? "")) {
            return false
          }
          if (definition.type === "FunctionName") {
            return true
          }
          if (definition.type === "Variable") {
            return read(definition.parent)?.kind === "const" && initIsFunction(read(definition.node)?.init)
          }
          return Option.exists(importOf(id), (imported) => importIsFunction(imported))
        }
      })

    /** Whether `member` reads a function: `Module.name` of an imported module, or a member of a `Tagged` value. */
    const memberIsFunction = (member: Node): boolean =>
      Option.isSome(taggedMemberOf(member)) ||
      Option.exists(memberName(member), (name) => {
        const object = member.object
        // `Match.string` and the like are patterns, which `Match.when` takes as they are.
        const isMatch = Option.exists(effectNameOf(object), (module) =>
          Option.contains(Array.last(qualifiedName(module)), "Match")
        )
        if (object?.type !== "Identifier" || !isLowerCase(name) || isMatch) {
          return false
        }
        return Option.exists(importOf(object), (imported) =>
          isEffect(imported.from)
            ? Predicate.isFunction(property(effectExport(imported), name))
            : Option.exists(namespaceFileOf(imported), (file) => exportIsFunction(file, name))
        )
      })

    /**
     * Whether `call` gives back a function: one of Effect's functions whose
     * overloads say so for that many arguments, `String.split(",")`,
     * `Schema.is(schema)`, or an arrow of this file's that is curried,
     * `(a) => (b) => ...`.
     */
    const callIsCurried = (call: Node): boolean => {
      const callee = call.callee
      if (callGivesFunction(call)) {
        return true
      }
      return (
        callee?.type === "Identifier" &&
        Option.exists(definitionOf(callee), (definition) => {
          const init = definition.type === "Variable" ? read(definition.node)?.init : undefined
          return (
            init?.type === "ArrowFunctionExpression" &&
            isNode(init.body) &&
            init.body.type === "ArrowFunctionExpression"
          )
        })
      )
    }

    const isFunction = (node: Node): boolean =>
      Match.value(node).pipe(
        Match.withReturnType<boolean>(),
        Match.when({ type: "Identifier" }, (id) => identifierIsFunction(id)),
        Match.when({ type: "MemberExpression" }, (member) => memberIsFunction(member)),
        Match.when({ type: "CallExpression" }, (call) => callIsCurried(call)),
        Match.orElse(() => false)
      )

    // `flow`, `Function.flow`, or `flow` imported under another name.
    const isFlow = (callee: Node | undefined): boolean =>
      Option.exists(effectNameOf(callee), ([, path]) => Option.contains(Array.last(path), "flow"))

    const report = (node: Node) => {
      const name = nameOf(node)
      // A dual called data-last reads best called data-first: `(x) => String.split(x, ",")`.
      const example =
        node.type === "CallExpression" && callsDataLast(signaturesOf(node.callee), (node.arguments ?? []).length)
          ? `(x) => ${nameOf(node.callee ?? node)}(x, ...)`
          : `(x) => ${name}(x)`
      context.report({
        node,
        message: `Pass a lambda that calls ${name}, such as ${example}, not ${name} point-free: it would receive every argument the caller passes and lose its generics.`
      })
    }

    return {
      CallExpression: (node: AstNode) => {
        const call = read(node)
        if (call === undefined) {
          return
        }
        if (isFlow(call.callee)) {
          context.report({ node: call, message: "Write the function out instead of composing it with flow." })
          return
        }
        if (isPipe(call)) {
          return
        }
        for (const candidate of Array.flatMap(callbacksOf(call), (argument) => candidatesOf(argument))) {
          if (isFunction(candidate)) {
            report(candidate)
          }
        }
      }
    }
  }
}

// What evaluating an expression can do that another one evaluated before or
// after it could see: call or build something, wait, or write. Reading a
// member can too, since a getter may run. A function's body runs later, so
// what it holds does none of these then.
const effectful = [
  "MemberExpression",
  "CallExpression",
  "NewExpression",
  "YieldExpression",
  "AwaitExpression",
  "AssignmentExpression",
  "UpdateExpression",
  "TaggedTemplateExpression",
  "ImportExpression"
]

const isOpen = (token: Token): boolean => token.value === "("

const dataFirst = {
  meta: {
    type: "suggestion" as const,
    fixable: "code" as const,
    docs: {
      description:
        'Call one of Effect\'s duals with its data first, String.endsWith(name, ".png"), not data-last and applied at once, String.endsWith(".png")(name).'
    }
  },
  create: (context: Context) => {
    const { signaturesOf, isUnchanging } = calleesIn(context)
    const code = context.sourceCode
    const slice = (from: number, to: number): string => String.slice(code.text, from, to)

    const childrenOf = (node: Node): ReadonlyArray<Node> =>
      Array.flatMap(
        Option.getOrElse(Record.get(code.visitorKeys, node.type), () => []),
        (key) => {
          const value = property(node, key)
          return Array.filter(Array.isArray(value) ? value : [value], (child) => isNode(child))
        }
      )

    const hasEffect = (node: Node): boolean =>
      Array.contains(effectful, node.type) ||
      (node.type === "UnaryExpression" && node.operator === "delete") ||
      (node.type !== "ArrowFunctionExpression" &&
        node.type !== "FunctionExpression" &&
        Array.some(childrenOf(node), (child) => hasEffect(child)))

    /**
     * Whether nothing evaluated before or after `node` can change what it
     * gives: a literal; a function, whose body runs later; an array or an
     * object of such, or `!`, `typeof` or `void` of one, in a cast or not; a
     * template, a sign (`-1`) or a computed key of literals only; or a name
     * no code can change. A member (`options.limit`) is not: a call can change it.
     */
    const isStable = (node: Node): boolean =>
      Match.value(unwrapped(node) ?? node).pipe(
        Match.withReturnType<boolean>(),
        Match.when({ type: "Literal" }, () => true),
        Match.when({ type: "ArrowFunctionExpression" }, () => true),
        Match.when({ type: "FunctionExpression" }, () => true),
        Match.when({ type: "Identifier" }, (id) => isUnchanging(id)),
        // A template, a sign or a computed key turns what it holds into a
        // string or a number, which runs its `toString` or `valueOf` unless
        // it is a literal.
        Match.when({ type: "TemplateLiteral" }, (template) =>
          Array.every(template.expressions ?? [], (part) => part.type === "Literal")
        ),
        Match.when({ type: "ArrayExpression" }, (array) =>
          Array.every(
            array.elements ?? [],
            (element) => element === null || (element.type !== "SpreadElement" && isStable(element))
          )
        ),
        Match.when({ type: "ObjectExpression" }, (object) =>
          Array.every(
            object.properties ?? [],
            (entry) =>
              entry.type === "Property" &&
              (entry.computed !== true || entry.key?.type === "Literal") &&
              isNode(entry.value) &&
              isStable(entry.value)
          )
        ),
        Match.when({ type: "UnaryExpression" }, (unary) =>
          Array.contains(["!", "typeof", "void"], unary.operator ?? "")
            ? isNode(unary.argument) && isStable(unary.argument)
            : unary.argument?.type === "Literal"
        ),
        Match.orElse(() => false)
      )

    // What a call's parentheses hold, as written, comments and all, without a
    // comma after the last argument.
    const inside = (open: Token, close: Token): string => {
      const last = code.getTokenBefore(close)
      return last !== null && last.value === "," && last.range[0] >= open.range[1]
        ? slice(open.range[1], last.range[0]) + slice(last.range[1], close.range[0])
        : slice(open.range[1], close.range[0])
    }

    /**
     * `F(args)(data)` written `F(data, args)`, from the text between each
     * call's own parentheses, so that an argument in parentheses or a comment
     * stays whole. None when either call has type arguments: those of the
     * data-last form (`Effect.map<A, B>(f)`) are not the data-first form's,
     * and those of the call of what it gives back have no place there. None
     * too with a comment between the two calls, which would have nowhere to go.
     */
    const rewritten = (call: Node, curried: Node): Option.Option<string> => {
      const callee = curried.callee
      const openArgs = callee === undefined ? null : code.getTokenAfter(callee, { filter: (token) => isOpen(token) })
      const closeArgs = code.getLastToken(curried)
      const openData = code.getTokenAfter(curried, { filter: (token) => isOpen(token) })
      const closeData = code.getLastToken(call)
      if (
        Predicate.isNotNullish(curried.typeArguments) ||
        Predicate.isNotNullish(call.typeArguments) ||
        openArgs === null ||
        closeArgs === null ||
        openData === null ||
        closeData === null ||
        code.commentsExistBetween(closeArgs, openData)
      ) {
        return Option.none()
      }
      return Option.some(
        `${slice(curried.range[0], openArgs.range[1])}${inside(openData, closeData)}, ${inside(openArgs, closeArgs)})`
      )
    }

    return {
      // `F(args)(data)`: the call of what a call of a dual, data-last, gives back.
      CallExpression: (node: AstNode) => {
        const call = read(node)
        const curried = call?.callee
        const passed = curried?.arguments ?? []
        const data = call?.arguments ?? []
        const [only] = data
        if (
          call === undefined ||
          curried?.type !== "CallExpression" ||
          call.optional === true ||
          curried.optional === true ||
          Array.isReadonlyArrayEmpty(passed) ||
          only === undefined ||
          data.length !== 1 ||
          Array.some([...passed, ...data], (argument) => argument.type === "SpreadElement") ||
          !callsDataLast(signaturesOf(curried.callee), passed.length)
        ) {
          return
        }
        const name = nameOf(curried.callee ?? curried)
        // Moved in front, the data is evaluated before the other arguments. That
        // changes nothing when neither does anything, or when the one that does
        // cannot change what the other gives; otherwise the order is left to
        // whoever writes it.
        const argumentsAct = Array.some(passed, (argument) => hasEffect(argument))
        const dataActs = hasEffect(only)
        const keepsOrder = argumentsAct
          ? !dataActs && isStable(only)
          : !dataActs || Array.every(passed, (argument) => isStable(argument))
        const text = keepsOrder ? rewritten(call, curried) : Option.none()
        context.report({
          node: call,
          message: `Call ${name} with its data first, ${name}(data, ...), not data-last and applied at once, ${name}(...)(data).`,
          ...(Option.isSome(text) ? { fix: (fixer: Fixer) => fixer.replaceTextRange(call.range, text.value) } : {})
        })
      }
    }
  }
}

// A key the code spells out or computes: a literal, arithmetic, a negation or
// a `.length`, which reads an array or a known field rather than a caller's key.
const isFixedKey = (key: Node | undefined): boolean =>
  key === undefined ||
  key.type === "Literal" ||
  (key.type === "TemplateLiteral" && Array.isReadonlyArrayEmpty(key.expressions ?? [])) ||
  key.type === "UnaryExpression" ||
  (key.type === "BinaryExpression" && Array.contains(["+", "-", "*", "/", "%"], key.operator ?? "")) ||
  Option.contains(memberName(key), "length")

// `record[key]` whose key comes from data.
const isKeyLookup = (node: Node | undefined): node is Node =>
  node?.type === "MemberExpression" && node.computed === true && !isFixedKey(node.property)

// The nodes that give the value of what they wrap: the casts and assertions of TypeScript, and
// the chain around `record?.[key]`.
const wrappers: ReadonlyArray<string> = [
  "ChainExpression",
  "TSAsExpression",
  "TSTypeAssertion",
  "TSNonNullExpression",
  "TSSatisfiesExpression"
]

/** `node` without the casts, assertions and chain around it: `record[key]` for `(record[key] as T)!`. */
const unwrapped = (node: Node | undefined): Node | undefined =>
  node !== undefined && Array.contains(wrappers, node.type) && isNode(node.expression)
    ? unwrapped(node.expression)
    : node

// The operators that fall back when a lookup finds nothing. A prototype's function is truthy, so
// `||` keeps it as `??` does, and `??=` and `||=` keep it rather than write the key.
const fallbacks: ReadonlyArray<string> = ["??", "||"]
const fallbackAssignments: ReadonlyArray<string> = ["??=", "||="]

/**
 * The expression that feeds into an outer fallback or optional step: `node`
 * unwrapped, stepping down the right side of any nested `??` or `||` chain
 * (`override ?? record[key] ?? 0` parses as `(override ?? record[key]) ?? 0`).
 */
const fallbackTarget = (node: Node | undefined): Node | undefined => {
  const target = unwrapped(node)
  return target?.type === "LogicalExpression" && Array.contains(fallbacks, target.operator ?? "")
    ? fallbackTarget(target.right)
    : target
}

const recordGet = {
  meta: {
    type: "problem" as const,
    docs: {
      description:
        "Read a record by a key from data with Record.get, not record[key] with ??, || or ?., and check the key with Record.has before writing it with ??= or ||=."
    }
  },
  create: (context: Context) => {
    const report = (node: Node) =>
      context.report({
        node,
        message:
          "Read this key with Record.get (or Array.get for an array): record[key] also finds Object.prototype's keys, such as toString."
      })
    const reportAssignment = (node: Node, operator: string) =>
      context.report({
        node,
        message: `Check this key with Record.has before writing it: record[key] ${operator} value also finds Object.prototype's keys, such as toString, and keeps that function instead of setting the key.`
      })
    return {
      LogicalExpression: (node: AstNode) => {
        const logical = read(node)
        const lookup = fallbackTarget(logical?.left)
        if (Array.contains(fallbacks, logical?.operator ?? "") && isKeyLookup(lookup)) {
          report(lookup)
        }
      },
      AssignmentExpression: (node: AstNode) => {
        const assignment = read(node)
        const lookup = unwrapped(assignment?.left)
        const operator = assignment?.operator ?? ""
        if (Array.contains(fallbackAssignments, operator) && isKeyLookup(lookup)) {
          reportAssignment(lookup, operator)
        }
      },
      MemberExpression: (node: AstNode) => {
        const member = read(node)
        const lookup = fallbackTarget(member?.object)
        if (member?.optional === true && isKeyLookup(lookup)) {
          report(lookup)
        }
      },
      CallExpression: (node: AstNode) => {
        const call = read(node)
        const lookup = fallbackTarget(call?.callee)
        if (call?.optional === true && isKeyLookup(lookup)) {
          report(lookup)
        }
      }
    }
  }
}

// `HttpServerRequest`'s exports that give a query as a record, with a repeated
// parameter as an array of its values.
const queryRecords: ReadonlyArray<string> = ["ParsedSearchParams", "searchParamsFromURL"]

const httpServerRequest = "effect/http/HttpServerRequest"

const searchParams = {
  meta: {
    type: "problem" as const,
    docs: { description: "Read a request's query with UrlParams.getFirst or getAll, not ParsedSearchParams." }
  },
  create: (context: Context) => {
    const { effectNameOf } = bindingsIn(context)
    const report = (node: Node, name: string) =>
      context.report({
        node,
        message: `Read the query with UrlParams.getFirst (or getAll), not ${name}: it gives a repeated parameter as an array, which a read that expects a string takes for absent, where a server such as aiohttp reads the first value.`
      })
    return {
      // `HttpServerRequest.ParsedSearchParams`, from `effect/http` or `effect/http/HttpServerRequest`.
      MemberExpression: (node: AstNode) => {
        const member = read(node)
        const [subpath, module, name = "", ...rest] = Option.match(effectNameOf(member), {
          onNone: () => [],
          onSome: (effectName) => qualifiedName(effectName)
        })
        if (
          member !== undefined &&
          subpath === "http" &&
          module === "HttpServerRequest" &&
          Array.isReadonlyArrayEmpty(rest) &&
          Array.contains(queryRecords, name)
        ) {
          report(member, name)
        }
      },
      // `import { ParsedSearchParams } from "effect/http/HttpServerRequest"`
      ImportDeclaration: (node: AstNode) => {
        const declaration = read(node)
        if (property(declaration?.source, "value") !== httpServerRequest) {
          return
        }
        for (const specifier of declaration?.specifiers ?? []) {
          const name = specifier.imported?.name ?? ""
          if (specifier.type === "ImportSpecifier" && Array.contains(queryRecords, name)) {
            report(specifier, name)
          }
        }
      }
    }
  }
}

/**
 * The invisible characters core `no-irregular-whitespace` already reports in
 * code and comments, which `no-invisible-characters` reports only inside a
 * string, a template or a regex, where the core rule does not look.
 */
const irregularWhitespace = /^[\u180E\u200B\uFEFF]$/u

/** A character's code point in hex, `200C` or `E0001`. */
const codePoint = (character: string): string =>
  String.padStart(String.toUpperCase(Option.getOrElse(String.codePointAt(character, 0), () => 0).toString(16)), 4, "0")

/** The escape that writes a code point: `\u200C`, or `\u{E0001}` above U+FFFF. */
const unicodeEscape = (hex: string): string => (String.length(hex) > 4 ? `\\u{${hex}}` : `\\u${hex}`)

// Reports the characters the library's code generator escapes (`invisible`,
// Unicode's `Default_Ignorable_Code_Point`), so a module it writes passes. An
// emoji built with U+FE0F or a zero-width joiner is written with escapes too.
const noInvisibleCharacters = {
  meta: {
    type: "problem" as const,
    docs: { description: "Write invisible characters as \\u escapes, never raw." }
  },
  create: (context: Context) => {
    // Where the core rule does not look: strings, template text and regexes.
    const literals: Array<AstNode["range"]> = []
    const inLiteral = (offset: number): boolean =>
      Array.some(literals, ([start, end]) => start <= offset && offset < end)
    return {
      Literal: (node: AstNode) => {
        const literal = read(node)
        if (literal !== undefined && (Predicate.isString(literal.value) || literal.regex !== undefined)) {
          literals.push(literal.range)
        }
      },
      TemplateElement: (node: AstNode) => {
        literals.push(node.range)
      },
      "Program:exit": () => {
        for (const match of String.matchAll(context.sourceCode.text, invisible)) {
          const start = match.index ?? 0
          // Core no-irregular-whitespace reports these outside literals. A file's
          // byte order mark is not in the text: oxlint takes it off first.
          if (irregularWhitespace.test(match[0]) && !inLiteral(start)) {
            continue
          }
          const hex = codePoint(match[0])
          context.report({
            node: { range: [start, start + match[0].length] },
            message: `Write the invisible character U+${hex} as ${unicodeEscape(hex)}: typed raw, it cannot be seen.`
          })
        }
      }
    }
  }
}

// `\p{Surrogate}` or `\P{Surrogate}` under any of its names (`Cs`,
// `General_Category=Surrogate`, `gc=Cs`, ...), unless its backslash is escaped.
const surrogateProperty = /(?<!\\)(?:\\\\)*\\[pP]\{(?:(?:General_Category|gc)=)?(?:Surrogate|Cs)\}/

// The pattern `new RegExp(...)` is given, when the code writes it out.
const patternOf = (node: Node | undefined): unknown =>
  node?.type === "TemplateLiteral" && Array.isReadonlyArrayEmpty(node.expressions ?? [])
    ? property(property(node.quasis?.[0], "value"), "cooked")
    : node?.type === "Literal"
      ? node.value
      : undefined

const wellFormed = {
  meta: {
    type: "suggestion" as const,
    docs: { description: "Find and replace lone surrogates with String.isWellFormed and String.toWellFormed." }
  },
  create: (context: Context) => {
    const check = (node: Node, pattern: unknown) => {
      if (Predicate.isString(pattern) && surrogateProperty.test(pattern)) {
        context.report({
          node,
          message:
            "Test for a lone surrogate with String.isWellFormed, and replace one with String.toWellFormed: \\p{Surrogate} copies what Effect's String does."
        })
      }
    }
    // `new RegExp("\\p{Surrogate}", "u")`, or `RegExp(...)` without `new`.
    const checkConstructor = (node: AstNode) => {
      const call = read(node)
      const pattern = call?.arguments?.[0]
      if (call?.callee?.type === "Identifier" && call.callee.name === "RegExp" && pattern !== undefined) {
        check(pattern, patternOf(pattern))
      }
    }
    return {
      Literal: (node: AstNode) => {
        const literal = read(node)
        if (literal !== undefined) {
          check(literal, property(literal.regex, "pattern"))
        }
      },
      NewExpression: checkConstructor,
      CallExpression: checkConstructor
    }
  }
}

export default {
  meta: { name: "effect-comfy" },
  rules: {
    "no-point-free": noPointFree,
    "data-first": dataFirst,
    "record-get": recordGet,
    "no-invisible-characters": noInvisibleCharacters,
    "well-formed": wellFormed,
    "search-params": searchParams
  }
}
