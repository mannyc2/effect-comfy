/** The types of an `Effect`, a `Stream`, a `Layer` or a `Result`: what it gives, how it fails, what it needs. */
import { Array, Effect, Option, Predicate, String } from "effect"
import type { Node, TypeNode } from "typescript/unstable/ast"
import { isTypeReferenceNode } from "typescript/unstable/ast/is"
import { type Type, TypeFlags } from "typescript/unstable/async"
import type { Names as Reached } from "../../src/reference/Data.ts"
import { Compiler } from "./compiler.ts"
import { Names } from "./names.ts"
import type { Returned } from "./signatures.ts"
import type { Part } from "./written.ts"

export type Read =
  | {
      readonly _tag: "Effect" | "Stream" | "Result"
      readonly gives: ReadonlyArray<Part>
      readonly fails: Reached
      readonly needs: Reached
    }
  | { readonly _tag: "Layer"; readonly gives: Reached; readonly fails: Reached; readonly needs: Reached }

export const none: Reached = { names: [], open: false }

export const merged = (sets: ReadonlyArray<Reached>): Reached => ({
  names: Array.dedupe(Array.flatMap(sets, ({ names }) => names)),
  open: Array.some(sets, ({ open }) => open)
})

// The compiler writes a path in small letters where the file system takes them for the same.
const isDeclaredIn = (path: string, module: string) =>
  String.endsWith(String.toLowerCase(path), `/node_modules/effect/dist/${String.toLowerCase(module)}.d.ts`)

export const makeChannels = Effect.gen(function* () {
  const compiler = yield* Compiler
  const names = yield* Names
  /** Types in an error or a service that have no name to lead to. */
  const nameless = new globalThis.Set<string>()

  const setOf: (type: Type) => Effect.Effect<Reached, Effect.Error<ReturnType<typeof compiler.symbols>>> =
    Effect.fnUntraced(function* (type: Type) {
      if ((type.flags & TypeFlags.Never) !== 0) {
        return none
      }
      if (type.isUnionType()) {
        const all = yield* compiler.ask(() => type.getTypes())
        return merged(yield* Effect.forEach(all, (each) => setOf(each)))
      }
      if (type.isTypeParameter() || type.isConditionalType() || type.isIndexedAccessType()) {
        return { names: [], open: true }
      }
      const symbol = yield* compiler.ask(() => type.getSymbol())
      const place = symbol === undefined ? Option.none() : yield* names.ofSymbol(symbol)
      if (Option.isNone(place)) {
        nameless.add(yield* compiler.ask((checker) => checker.typeToString(type)))
      }
      return { names: Option.toArray(place), open: false }
    })

  const setAt = Effect.fnUntraced(function* (node: TypeNode | undefined) {
    const type = node === undefined ? undefined : yield* compiler.ask((checker) => checker.getTypeAtLocation(node))
    return type === undefined ? none : yield* setOf(type)
  })

  // The kind that a type is a reference to, by the module of Effect's that declares it.
  const kindOf = Effect.fnUntraced(function* (type: Type) {
    const symbol = yield* compiler.ask(() => type.getSymbol())
    const path = symbol?.declarations[0]?.path ?? ""
    return Array.findFirst(
      ["Effect", "Stream", "Layer"] as const,
      (name) => symbol?.name === name && isDeclaredIn(path, name)
    )
  })

  const reach = (type: Type | undefined) => (type === undefined ? Effect.succeed(none) : setOf(type))

  const ofType = Effect.fnUntraced(function* (type: Type, written: ReadonlyArray<TypeNode>) {
    const kind = yield* kindOf(type)
    if (Option.isNone(kind) || !type.isTypeReference()) {
      return Option.none<Read>()
    }
    const [value, error, context] = yield* compiler.ask((checker) => checker.getTypeArguments(type))
    const fails = yield* reach(error)
    const needs = yield* reach(context)
    if (kind.value === "Layer") {
      return Option.some<Read>({ _tag: "Layer", gives: yield* reach(value), fails, needs })
    }
    const [node] = written
    const text = value === undefined ? "void" : yield* compiler.ask((checker) => checker.typeToString(value))
    return Option.some<Read>({ _tag: kind.value, gives: [node ?? text], fails, needs })
  })

  return {
    nameless,
    ofType,
    /** The channels of a value, by the type that the compiler finds for it. */
    ofValue: Effect.fnUntraced(function* (node: Node) {
      const type = yield* compiler.ask((checker) => checker.getTypeAtLocation(node))
      return type === undefined ? Option.none<Read>() : yield* ofType(type, [])
    }),
    ofReturned: Effect.fnUntraced(function* (returned: Returned) {
      if (Predicate.isTagged(returned, "Text")) {
        return Option.none<Read>()
      }
      if (Predicate.isTagged(returned, "Effect")) {
        const [gives, fails, needs] = returned.channels
        const read: Read = {
          _tag: "Effect",
          gives: [gives ?? "void"],
          fails: yield* setAt(fails),
          needs: yield* setAt(needs)
        }
        return Option.some(read)
      }
      const node = returned.type
      // One is a union of two types, so only its name tells.
      if (isTypeReferenceNode(node) && node.typeName.getText() === "Result.Result") {
        const [gives, fails] = node.typeArguments ?? []
        return Option.some<Read>({
          _tag: "Result",
          gives: [gives ?? "void"],
          fails: yield* setAt(fails),
          needs: none
        })
      }
      const type = yield* compiler.ask((checker) => checker.getTypeAtLocation(node))
      // The arguments as the source has them, when it names the type itself and not one that stands for it.
      const isDirect = isTypeReferenceNode(node) && /^(?:Effect\.Effect|Stream\.Stream)$/.test(node.typeName.getText())
      return type === undefined ? Option.none<Read>() : yield* ofType(type, isDirect ? (node.typeArguments ?? []) : [])
    }),
    setAt
  }
})
export type Channels = Effect.Success<typeof makeChannels>
