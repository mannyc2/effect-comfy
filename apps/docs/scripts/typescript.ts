/**
 * TypeScript as the site shows it: checked by the compiler, with the type of
 * every name in it, and the color of its wire for one that holds a node's
 * output. What was read once is kept, by its text and the library's sources.
 */
import { Array, Context, Effect, FileSystem, Layer, Option, Schema, Semaphore, String } from "effect"
import { Digest } from "effect/crypto"
import { createTwoslasherAsync } from "twoslash"
import { Code } from "../src/data/Doc.ts"
import { linesOf, type Mark } from "../src/engine/tokens.ts"
import { problemTold, told } from "./types.ts"

/** Code that the site was to show, and that doesn't compile. */
export class WrongSample extends Schema.TaggedError<WrongSample, { readonly brand: unique symbol }>()("WrongSample", {
  file: Schema.String,
  problems: Schema.Array(Schema.String)
}) {
  override get message() {
    return Array.join([this.file, ...this.problems], "\n")
  }
}

export class TypeScript extends Context.Service<
  TypeScript,
  {
    /** Reads code of a file in `samples`, or one that could be there. What is above `// ---cut---` is not shown. */
    readonly read: (
      name: string,
      source: string,
      options?: { readonly isWrong?: boolean }
    ) => Effect.Effect<Code, WrongSample>
  }
>()("docs/TypeScript") {}

// The type of a value that is a node's output, or of a node with one output.
const wires = [
  /^(?:const|\(property\)|let|\(parameter\)) [\w$]+\??: (?:Graph\.)?Output<"([^"]+)">$/,
  /^const [\w$]+: (?:Graph\.)?CalledNode<readonly \[readonly \["[^"]*", "([^"]+)"\]\]>$/
]
const wireOf = (type: string): Option.Option<string> =>
  Option.firstSomeOf(Array.map(wires, (wire) => Option.flatMapNullishOr(String.match(type, wire), ([, name]) => name)))

/** Where the code is, for what it imports from beside it. */
const placed = (name: string, source: string): string =>
  Array.join([`// @filename: ${name}`, ...(/^\/\/ ---cut---$/m.test(source) ? [] : ["// ---cut---"]), source], "\n")

const make = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const { digestHex } = yield* Digest.Digest
  const folder = ".generated/types"
  yield* fs.makeDirectory(folder, { recursive: true })
  const nodes = yield* fs.readFileString("samples/nodes.ts")
  // TypeScript's language server keeps all types of every sample until it ends, about 300 MB of them. One server for the
  // hundred files of `samples/programs` needed 26 GB. So each sample has its own, and only one runs at a time.
  const turn = yield* Semaphore.make(1)
  const twoslash = Effect.acquireRelease(
    Effect.sync(() =>
      createTwoslasherAsync({
        vfsRoot: `${process.cwd()}/samples`,
        compilerOptions: {
          customConditions: ["@effect-comfy/source"],
          // ESNext, by the bundler's rules, for the newest target.
          module: 99,
          moduleResolution: 100,
          target: 99,
          strict: true,
          allowImportingTsExtensions: true,
          noEmit: true,
          // Types are made shorter here, where they say the least.
          noErrorTruncation: true,
          types: ["node"]
        }
      })
    ),
    (each) => Effect.promise(() => each.close())
  )

  const check = Effect.fnUntraced(function* (name: string, source: string, isWrong: boolean) {
    const found = yield* Effect.flatMap(twoslash, (ask) =>
      Effect.tryPromise({
        try: () => ask(placed(name, source), "ts", { handbookOptions: { noErrorValidation: true } }),
        catch: (cause) => new WrongSample({ file: name, problems: [globalThis.String(cause)] })
      })
    ).pipe(Effect.scoped, (asking) => turn.withPermit(asking))
    const problems = Array.map(found.errors, ({ line, text }) => ({ line, text: problemTold(text) }))
    if (isWrong !== Array.isArrayNonEmpty(problems)) {
      return yield* new WrongSample({
        file: name,
        problems: Array.map(problems, ({ line, text }) => `${line}: ${text}`)
      })
    }
    const wrong = new Set(Array.map(found.errors, ({ start }) => start))
    const marks = Array.flatMap(found.nodes, (node): ReadonlyArray<Mark> => {
      if (node.type !== "hover") {
        return []
      }
      const wire = Option.getOrUndefined(wireOf(node.text))
      return [
        {
          start: node.start,
          end: node.start + node.length,
          token: {
            ...Option.match(told(node.text), { onNone: () => ({}), onSome: (type) => ({ type }) }),
            ...(wire !== undefined && { wire }),
            ...(wrong.has(node.start) && { error: true as const })
          }
        }
      ]
    })
    const text = String.trimEnd(found.code)
    const code: Code = { source: text, lines: linesOf(text, marks), ...(isWrong && { errors: problems }) }
    return code
  })

  const Kept = Schema.fromJsonString(Code)
  return TypeScript.of({
    read: Effect.fnUntraced(function* (name, source, { isWrong = false } = {}) {
      const key = yield* Effect.orDie(
        digestHex(Digest.sha256, new TextEncoder().encode(`${nodes}\n${name}\n${isWrong}\n${source}`))
      )
      const file = `${folder}/${key}.json`
      const kept = yield* Effect.option(
        Effect.flatMap(fs.readFileString(file), (text) => Schema.decodeEffect(Kept)(text))
      )
      if (Option.isSome(kept)) {
        return kept.value
      }
      const code = yield* check(name, source, isWrong)
      yield* Effect.orDie(Effect.flatMap(Schema.encodeEffect(Kept)(code), (text) => fs.writeFileString(file, text)))
      return code
    })
  })
})

export const layer = Layer.effect(TypeScript, make).pipe(Layer.provide(Digest.layerWebCrypto))
