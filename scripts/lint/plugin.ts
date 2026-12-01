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
 * - `effect-comfy/record-get`: read a record by a key the code does not spell
 *   out with `Record.get`, never `record[key]` followed by `??` or `?.`. On a
 *   plain object, `record[key]` also finds `Object.prototype`'s keys
 *   (`toString`, `constructor`), so a caller's `"toString"` reads a function
 *   where the code expects nothing. A literal key (`inputs["seed"]`, `row[0]`)
 *   is allowed, and so is an index the code computes (`row[i - 1]`,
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
 * of Effect's modules, an export of one of this repo's files that is an
 * arrow, an `Effect.fn` or typed as a function (also through a workspace
 * package's entry points, `import { Template } from "effect-comfy/workflow"`),
 * and `Number`, `Boolean` and the like. Whether a call of Effect's gives back
 * a function, its overloads in effect's published `.d.ts` say: a dual called
 * data-last (`String.split(",")`, `Array.map(f)`, `Option.getOrElse(f)`), a
 * curried function (`String.replace(a, b)`, `Schema.decodeUnknownSync(s)`).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the rule reads the files a module imports from
import { existsSync, readdirSync, readFileSync } from "node:fs"
// oxlint-disable-next-line effecttsgo/node-builtin-import -- the rule resolves the files a module imports from
import { dirname, join, resolve } from "node:path"
import { Array, Match, Option, Predicate, Record, Result, Schema, String } from "effect"
import { invisible } from "../../packages/effect-comfy/src/internal/invisible.ts"
import { type Module, type Signature, givesFunction, moduleOf } from "./declarations.ts"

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
  readonly optional?: boolean
  readonly expressions?: ReadonlyArray<Node>
  readonly quasis?: ReadonlyArray<Node>
  readonly regex?: unknown
}

interface Definition {
  readonly type: string
  readonly node: AstNode
  readonly parent?: AstNode | null
}

interface Variable {
  readonly defs: ReadonlyArray<Definition>
}

interface Scope {
  readonly set: ReadonlyMap<string, Variable>
  readonly upper: Scope | null
}

interface Context {
  readonly filename: string
  readonly sourceCode: { readonly text: string; getScope(node: AstNode): Scope }
  report(diagnostic: { readonly node: Pick<AstNode, "range">; readonly message: string }): void
}

interface Import {
  readonly from: string
  // The exported name, `*` for a namespace.
  readonly name: string
}

// Effect's entry points this repo imports from, read to tell its functions from its values.
const effectModules: Readonly<Record<string, unknown>> = {
  effect: await import("effect"),
  "effect/ai": await import("effect/ai"),
  "effect/cli": await import("effect/cli"),
  "effect/crypto": await import("effect/crypto"),
  "effect/encoding": await import("effect/encoding"),
  "effect/http": await import("effect/http"),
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

const effectDist = resolve(import.meta.dirname, "../../node_modules/effect/dist")

/**
 * The `.d.ts` file of what an import from effect names, as its `exports` map
 * them: `effect/http` is `http/index.d.ts`, `effect/String` is `String.d.ts`.
 */
const effectFileOf = (from: string): Option.Option<string> => {
  const subpath = from === "effect" ? "" : String.slice("effect/".length)(from)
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
 * The signatures of what `path` names in the module of `file`: `["String",
 * "split"]` in effect's `index.d.ts` is `split` in `String.d.ts`. Namespaces
 * and aliases are followed to the file that declares the function, a few
 * files deep at most, which also ends a cycle.
 */
const signaturesAt = (file: string, path: ReadonlyArray<string>, hops = 0): ReadonlyArray<Signature> => {
  const [name, ...rest] = path
  if (name === undefined || hops > 8) {
    return []
  }
  const module = moduleAt(file)
  // The file's imports spell the `.d.ts` file of a module as its source, `./Parser.ts`.
  const fileOf = (from: string) =>
    from === "" ? file : resolve(dirname(file), String.replace(/\.ts$/u, ".d.ts")(from))
  return Option.match(Option.fromUndefinedOr(module.declarations.get(name)), {
    onNone: () => Array.flatMap(module.reexports, (from) => signaturesAt(fileOf(from), path, hops + 1)),
    onSome: (declaration) =>
      Match.valueTags(declaration, {
        Function: ({ signatures }) => (Array.isReadonlyArrayEmpty(rest) ? signatures : []),
        Namespace: ({ from }) => signaturesAt(fileOf(from), rest, hops + 1),
        Alias: (alias) => signaturesAt(fileOf(alias.from), [...alias.path, ...rest], hops + 1)
      })
  })
}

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

// An exported arrow, `Effect.fn` or function, or a `const` typed as a function.
const functionExport =
  /^export (?:const (\w+)(?:: (?:<[^>]*>)?\(| = (?:Effect\.fn(?:Untraced)?\b|(?:<[^>]*>)?\(|async\b|function\b)|: [^=]+ = (?:Effect\.fn(?:Untraced)?\b|(?:<[^>]*>)?\())|function\*? ?(\w+))/gm

/** A name that starts lower case: a function or a value, never a class, schema or tag. */
const isLowerCase = (name: string): boolean => /^[a-z]/.test(name)

const isEffect = (from: string): boolean => from === "effect" || String.startsWith("effect/")(from)

/** Whether an import names one of this repo's files, `./Template.ts`. */
const isRepoFile = (from: string): boolean => String.startsWith(".")(from) && String.endsWith(".ts")(from)

const property = (value: unknown, name: string): unknown =>
  Predicate.hasProperty(value, name) ? value[name] : undefined

/** The module of Effect's an import path names by itself: `String` for `effect/String`. */
const submoduleOf = (from: string): Option.Option<string> =>
  Option.map(String.match(/^effect\/([A-Z]\w*)$/u)(from), ([, submodule]) => submodule ?? "")

/** The value of an export of Effect's: `Effect` for `import { Effect } from "effect"`, `Effect` for `import * as Effect from "effect/Effect"`. */
const effectExport = (imported: Import): unknown => {
  const module = Option.match(submoduleOf(imported.from), {
    onNone: () => effectModules[imported.from],
    onSome: (submodule) => property(effectModules["effect"], submodule)
  })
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
      Array.fromIterable(String.matchAll(/^export \* as (\w+) from "(\.\/[^"]+)"/gm)(readFileSync(barrel, "utf8"))),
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
                subpath === "." ? name : `${name}${String.slice(1)(subpath)}`,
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

/** The `export const`s of one of this repo's files that are functions. */
const functionExportsOf = (file: string): ReadonlySet<string> =>
  new Set(
    Array.filter(
      Array.map(
        Array.fromIterable(String.matchAll(functionExport)(readFileSync(file, "utf8"))),
        (match) => match[1] ?? match[2]
      ),
      (name) => Predicate.isNotUndefined(name)
    )
  )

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
    Match.orElse((member) => `${member.object?.name ?? ""}.${member.property?.name ?? ""}`)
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
    Option.flatMap(variableOf(id), (variable) => Array.head(variable.defs))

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

  return { definitionOf, importOf }
}

const noPointFree = {
  meta: {
    type: "suggestion" as const,
    docs: { description: "Pass callbacks as lambdas, never point-free, and build no function with flow." }
  },
  create: (context: Context) => {
    // Each repo file is read once per linted file.
    const exportsByFile = new Map<string, ReadonlySet<string>>()
    const exportIsFunction = (file: string, name: string): boolean => {
      const found = exportsByFile.get(file) ?? functionExportsOf(file)
      exportsByFile.set(file, found)
      return found.has(name)
    }
    const repoExportIsFunction = (from: string, name: string): boolean =>
      exportIsFunction(resolve(dirname(context.filename), from), name)

    /**
     * The file of this repo's module that `imported` names as a namespace:
     * `import * as Template from "./Template.ts"`, or `import { Template } from
     * "effect-comfy/workflow"` through one of the package's entry points.
     */
    const namespaceFileOf = (imported: Import): Option.Option<string> =>
      isRepoFile(imported.from)
        ? imported.name === "*"
          ? Option.some(resolve(dirname(context.filename), imported.from))
          : Option.none()
        : Option.fromUndefinedOr(barrels.get(imported.from)?.get(imported.name))

    const { definitionOf, importOf } = bindingsIn(context)

    const isEffectImport = (node: Node | undefined): boolean =>
      node?.type === "Identifier" && Option.exists(importOf(node), (imported) => isEffect(imported.from))

    /** The Effect module `node` names: `Effect` for `import { Effect } from "effect"` or `import * as Effect from "effect/Effect"`. */
    const effectModuleOf = (node: Node | undefined): Option.Option<string> =>
      node?.type === "Identifier"
        ? Option.flatMap(
            Option.filter(importOf(node), (imported) => isEffect(imported.from)),
            (imported) =>
              imported.name === "*" ? Array.last(String.split(imported.from, "/")) : Option.some(imported.name)
          )
        : Option.none()

    /**
     * The Effect module and function `callee` names: `Effect.fn` for `Effect.fn`
     * (`import { Effect } from "effect"`), or for `fn` imported by name from
     * `effect/Effect`.
     */
    const effectFunctionOf = (callee: Node | undefined): Option.Option<readonly [module: string, name: string]> =>
      callee?.type === "Identifier"
        ? Option.flatMap(importOf(callee), (imported) =>
            Option.flatMap(submoduleOf(imported.from), (module) =>
              imported.name === "*" ? Option.none() : Option.some([module, imported.name] as const)
            )
          )
        : Option.flatMap(effectModuleOf(callee?.object), (module) =>
            Option.map(memberName(callee), (name) => [module, name] as const)
          )

    /** Whether `callee` is one of the Effect functions in `table`. */
    const isListed = (table: Readonly<Record<string, RegExp>>, callee: Node | undefined): boolean =>
      Option.exists(effectFunctionOf(callee), ([module, name]) => table[module]?.test(name) === true)

    /**
     * Where `callee` is declared among effect's `.d.ts` files: the file of the
     * module it is imported from, and the names that lead to it there,
     * `["String", "split"]` for `String.split` with `import { String } from "effect"`.
     */
    const declarationOf = (
      callee: Node | undefined
    ): Option.Option<readonly [file: string, path: ReadonlyArray<string>]> => {
      const fromEffect = (node: Node | undefined) =>
        node?.type === "Identifier"
          ? Option.filter(importOf(node), (imported) => isEffect(imported.from))
          : Option.none<Import>()
      if (callee?.type === "Identifier") {
        return Option.flatMap(
          Option.filter(fromEffect(callee), (imported) => imported.name !== "*"),
          (imported) => Option.map(effectFileOf(imported.from), (file) => [file, [imported.name]] as const)
        )
      }
      return Option.flatMap(memberName(callee), (name) =>
        Option.flatMap(fromEffect(callee?.object), (imported) =>
          Option.map(
            effectFileOf(imported.from),
            (file) => [file, imported.name === "*" ? [name] : [imported.name, name]] as const
          )
        )
      )
    }

    /** Whether `call`, of one of Effect's functions, gives back a function, as its overloads declare. */
    const callGivesFunction = (call: Node): boolean => {
      const passed = call.arguments ?? []
      return (
        !Array.some(passed, (argument) => argument.type === "SpreadElement") &&
        Option.exists(declarationOf(call.callee), ([file, path]) =>
          givesFunction(signaturesAt(file, path), passed.length)
        )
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

    /** Whether `member`, `Module.name`, reads a function of an imported module. */
    const memberIsFunction = (member: Node): boolean =>
      Option.exists(memberName(member), (name) => {
        const object = member.object
        // `Match.string` and the like are patterns, which `Match.when` takes as they are.
        if (object?.type !== "Identifier" || !isLowerCase(name) || Option.contains(effectModuleOf(object), "Match")) {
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

    const isFlow = (callee: Node | undefined): boolean =>
      callee?.type === "Identifier"
        ? callee.name === "flow" && Option.exists(importOf(callee), (imported) => isEffect(imported.from))
        : Option.contains(memberName(callee), "flow") && isEffectImport(callee?.object)

    /** Whether `call`, of one of Effect's functions, can also be made with its data first, one argument more. */
    const hasDataFirst = (call: Node): boolean => {
      const count = (call.arguments ?? []).length + 1
      return Option.exists(declarationOf(call.callee), ([file, path]) =>
        Array.some(
          signaturesAt(file, path),
          (s) => !s.returnsFunction && s.minArguments <= count && count <= s.maxArguments
        )
      )
    }

    const report = (node: Node) => {
      const name = nameOf(node)
      // A dual called data-last reads best called data-first: `(x) => String.split(x, ",")`.
      const example =
        node.type === "CallExpression" && hasDataFirst(node)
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

const recordGet = {
  meta: {
    type: "problem" as const,
    docs: { description: "Read a record by a key from data with Record.get, not record[key] with ?? or ?." }
  },
  create: (context: Context) => {
    const report = (node: Node) =>
      context.report({
        node,
        message:
          "Read this key with Record.get (or Array.get for an array): record[key] also finds Object.prototype's keys, such as toString."
      })
    return {
      LogicalExpression: (node: AstNode) => {
        const logical = read(node)
        if (logical?.operator === "??" && isKeyLookup(logical.left)) {
          report(logical.left)
        }
      },
      MemberExpression: (node: AstNode) => {
        const member = read(node)
        if (member?.optional === true && isKeyLookup(member.object)) {
          report(member.object)
        }
      },
      CallExpression: (node: AstNode) => {
        const call = read(node)
        if (call?.optional === true && isKeyLookup(call.callee)) {
          report(call.callee)
        }
      }
    }
  }
}

// `HttpServerRequest`'s exports that give a query as a record, with a repeated
// parameter as an array of its values.
const queryRecords: ReadonlyArray<string> = ["ParsedSearchParams", "searchParamsFromURL"]

const httpServerRequest = "effect/http/HttpServerRequest"

// `HttpServerRequest` as `effect/http` exports it, or its module whole.
const isHttpServerRequest = (imported: Import): boolean =>
  (imported.from === "effect/http" && imported.name === "HttpServerRequest") ||
  (imported.from === httpServerRequest && imported.name === "*")

const searchParams = {
  meta: {
    type: "problem" as const,
    docs: { description: "Read a request's query with UrlParams.getFirst or getAll, not ParsedSearchParams." }
  },
  create: (context: Context) => {
    const { importOf } = bindingsIn(context)
    const report = (node: Node, name: string) =>
      context.report({
        node,
        message: `Read the query with UrlParams.getFirst (or getAll), not ${name}: it gives a repeated parameter as an array, which a read that expects a string takes for absent, where a server such as aiohttp reads the first value.`
      })
    return {
      // `HttpServerRequest.ParsedSearchParams`
      MemberExpression: (node: AstNode) => {
        const member = read(node)
        const object = member?.object
        if (member === undefined || object?.type !== "Identifier") {
          return
        }
        const name = Option.filter(memberName(member), (exported) => Array.contains(queryRecords, exported))
        if (Option.isSome(name) && Option.exists(importOf(object), (imported) => isHttpServerRequest(imported))) {
          report(member, name.value)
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
  String.padStart(4, "0")(String.toUpperCase(Option.getOrElse(String.codePointAt(character, 0), () => 0).toString(16)))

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
        for (const match of String.matchAll(invisible)(context.sourceCode.text)) {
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
    "record-get": recordGet,
    "no-invisible-characters": noInvisibleCharacters,
    "well-formed": wellFormed,
    "search-params": searchParams
  }
}
