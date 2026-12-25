/** Questions to the TypeScript compiler about one project. */
import { Array, Context, Effect, Layer, Option, Schema } from "effect"
import type { Node, SourceFile } from "typescript/unstable/ast"
import { isShorthandPropertyAssignment } from "typescript/unstable/ast/is"
import {
  API,
  type Checker,
  type NodeHandle,
  type Program,
  type Symbol,
  SymbolFlags,
  type Type
} from "typescript/unstable/async"

/** The compiler gave no answer. Its API is not stable, so a new version of it can do this. */
export class CompilerError extends Schema.TaggedError<CompilerError, { readonly brand: unique symbol }>()(
  "CompilerError",
  {
    cause: Schema.Defect()
  }
) {}

export class Compiler extends Context.Service<
  Compiler,
  {
    readonly ask: <A>(question: (checker: Checker, program: Program) => Promise<A>) => Effect.Effect<A, CompilerError>
    /** A file of the project. */
    readonly file: (path: string) => Effect.Effect<SourceFile, CompilerError>
    /** A type as the compiler writes it, or `unknown` where it finds none. */
    readonly textOf: (type: Type | undefined) => Effect.Effect<string, CompilerError>
    /** What each of these names stands for, through every import and export of it. */
    readonly symbols: (nodes: ReadonlyArray<Node>) => Effect.Effect<ReadonlyArray<Option.Option<Symbol>>, CompilerError>
    /** What a symbol stands for, when it is an import or an export of another. */
    readonly target: (symbol: Symbol) => Effect.Effect<Symbol, CompilerError>
    /** The nodes that declare a symbol. */
    readonly declarations: (symbol: Symbol) => Effect.Effect<ReadonlyArray<Node>, CompilerError>
  }
>()("docs/Compiler") {}

/** One declaration, the same for every symbol that has it. */
export const declarationKey = ({ index, path }: NodeHandle): string => `${path}#${index}`

const attempt = <A>(ask: () => Promise<A>) =>
  Effect.tryPromise({ try: ask, catch: (cause) => new CompilerError({ cause }) })

/** The project of a `tsconfig.json`. */
export const layer = (config: string) =>
  Layer.effect(
    Compiler,
    Effect.gen(function* () {
      const api = yield* Effect.acquireRelease(
        Effect.sync(() => new API({ cwd: process.cwd() })),
        (each) => Effect.promise(() => each.close())
      )
      const snapshot = yield* attempt(() => api.updateSnapshot({ openProjects: [config] }))
      const { checker, program } = yield* Effect.mapError(
        Effect.fromOption(Array.head(snapshot.getProjects())),
        (cause) => new CompilerError({ cause })
      )
      const ask = <A>(question: (checker: Checker, program: Program) => Promise<A>) =>
        attempt(() => question(checker, program))
      const target = (symbol: Symbol) =>
        (symbol.flags & SymbolFlags.Alias) === 0 ? Effect.succeed(symbol) : ask((of) => of.getAliasedSymbol(symbol))
      // In `{ overwrite }` a name is that of a property and of its value. The compiler answers for the property.
      const valueOf = (node: Node) =>
        node.parent !== undefined && isShorthandPropertyAssignment(node.parent)
          ? ask((of) => of.getShorthandAssignmentValueSymbol(node.parent))
          : Effect.undefined
      return Compiler.of({
        ask,
        file: (path) =>
          Effect.filterOrFail(
            ask((_, of) => of.getSourceFile(path)),
            (file) => file !== undefined,
            () => new CompilerError({ cause: `${path} is not in ${config}` })
          ),
        textOf: (type) => (type === undefined ? Effect.succeed("unknown") : ask((of) => of.typeToString(type))),
        target,
        symbols: Effect.fnUntraced(function* (nodes) {
          const found = Array.isReadonlyArrayEmpty(nodes) ? [] : yield* ask((of) => of.getSymbolAtLocation([...nodes]))
          return yield* Effect.forEach(
            Array.zip(nodes, found),
            Effect.fnUntraced(function* ([node, own]) {
              const symbol = (yield* valueOf(node)) ?? own
              return symbol === undefined ? Option.none() : Option.some(yield* target(symbol))
            }),
            { concurrency: 16 }
          )
        }),
        declarations: (symbol) =>
          Effect.map(
            Effect.forEach(symbol.declarations, (handle) => attempt(() => handle.resolve()), {
              concurrency: 16
            }),
            (nodes) => Array.filter(nodes, (node) => node !== undefined)
          )
      })
    })
  )
