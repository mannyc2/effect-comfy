/**
 * Runs the programs of `samples/programs`, and writes what they are and what
 * they did: `data/programs/<path>.json`, for `GetProgram`. A file with no
 * `runMain` and no test is only there for others to import.
 */
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Array, Effect, FileSystem, Layer, Option, Schema, String } from "effect"
import { Digest } from "effect/crypto"
import { Fonts } from "effect-comfy/draw"
import { linesOf } from "../src/engine/tokens.ts"
import { settingsIn, setupOf, withoutNotes } from "../src/program/forPage.ts"
import { Beside, Output, Program } from "../src/program/Output.ts"
import { site } from "../src/program/platform.ts"
import { contents } from "./comfy.ts"
import { publishData } from "./files.ts"
import { graphOf } from "./programs/graph.ts"
import { layerShelf, record, workflowOf } from "./programs/record.ts"
import * as Sources from "./programs/sources.ts"
import { nodeSpecs } from "./specs.ts"
import * as TypeScript from "./typescript.ts"

const folder = `${process.cwd()}/samples/programs`
// Runs take as long as they take, so one that nothing changed for is kept.
const keptIn = ".generated/programs"
const engine = [
  "src/program",
  "src/lab/Network.ts",
  "src/engine/levels.ts",
  "src/engine/placement.ts",
  "src/engine/placing.ts",
  "scripts/comfy.ts",
  "scripts/programs",
  "samples/saved",
  "samples/files"
]

const Kept = Schema.fromJsonString(Program)
const isPicture = (name: string): boolean => /\.(?:png|jpe?g|webp)$/.test(name)
const nameOf = ({ id, text }: Sources.Source): string =>
  Option.getOrElse(setupOf(text).name, () => `${String.replace(id, /^.*\//, "")}.ts`)

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const { digestHex } = yield* Digest.Digest
  const typescript = yield* TypeScript.TypeScript
  yield* contents
  yield* fs.makeDirectory(keptIn, { recursive: true })
  const { specs } = yield* nodeSpecs
  const sources = yield* Sources.read(folder)
  const engineText = Array.flatten(yield* Effect.forEach(engine, (place) => Sources.textsIn(place)))
  const codeOf = ({ id, text }: Sources.Source) => typescript.read(`programs/${id}.ts`, withoutNotes(text))

  const filesOf = Effect.fnUntraced(function* ({ id, text }: Sources.Source) {
    const setup = setupOf(text)
    const given = yield* Effect.forEach(
      setup.files,
      Effect.fnUntraced(function* ([name, address]) {
        if (isPicture(name)) {
          return Beside.cases.Picture.make({ name, href: address })
        }
        const source = String.trimEnd(yield* fs.readFileString(`.generated/public${address}`))
        return Beside.cases.Code.make({ name, code: { source, lines: linesOf(source, []) } })
      })
    )
    const imported = yield* Effect.forEach(sources.besideOf(id), (each) =>
      Effect.map(codeOf(each), (code) =>
        Beside.cases.Code.make({
          name: nameOf(each),
          code,
          ...(Array.contains([...setup.beside, ...Option.toArray(setup.caller)], each.id) && {
            isRunning: true as const
          })
        })
      )
    )
    return [...given, ...imported]
  })

  // What there is to read comes first, for the runs to have the machine to themselves.
  const read = yield* Effect.forEach(
    sources.programs,
    (source) =>
      Effect.gen(function* () {
        const texts = [source.id, ...sources.allOf(source.id), ...Array.map(engineText, ([, each]) => each)]
        const key = yield* digestHex(Digest.sha256, new TextEncoder().encode(Array.join(texts, "\n")))
        const file = `${keptIn}/${key}.json`
        const kept = yield* Effect.option(
          Effect.flatMap(fs.readFileString(file), (each) => Schema.decodeEffect(Kept)(each))
        )
        return { source, key, file, kept, code: yield* codeOf(source), files: yield* filesOf(source) }
      }),
    { concurrency: 8 }
  )
  const ran = yield* Effect.forEach(
    read,
    (each) =>
      Option.match(each.kept, {
        onSome: () => Effect.succeed({ ...each, run: Option.none() }),
        onNone: () =>
          Effect.map(record(folder, each.source.id), (run) => ({
            ...each,
            run: Option.some(run)
          }))
      }),
    { concurrency: 12 }
  )
  yield* Effect.forEach(
    ran,
    Effect.fnUntraced(function* ({ code, file, files, kept, run, source }) {
      const { args, caller, hasGraph, hasQueue, open, talk, visit } = setupOf(source.text)
      // A page that calls it is to be seen itself.
      const seen = Option.orElse(visit, () => Option.flatMap(caller, (id) => setupOf(sources.textOf(id)).visit))
      const outputs = Option.getOrElse(
        Option.orElse(
          Option.map(run, (each) => each.outputs),
          () => Option.map(kept, (each) => each.outputs)
        ),
        (): ReadonlyArray<Output> => []
      )
      const workflow = Option.flatMap(run, ({ taken }) =>
        hasGraph ? workflowOf(outputs, taken, files) : Option.none()
      )
      const made = Option.map(
        Array.findLast(outputs, (each) => Output.guards.Took(each)),
        ({ picture }) => picture
      )
      const graph = yield* Option.match(workflow, {
        onNone: () => Effect.succeed(Option.flatMapNullishOr(kept, (each) => each.graph)),
        onSome: (each) => Effect.asSome(graphOf({ workflow: each, source: code.source, specs, made }))
      })
      const whole: Program = {
        id: source.id,
        file: nameOf(source),
        code,
        settings: settingsIn(code.source),
        outputs,
        ...(Option.isSome(args) && { args: args.value }),
        ...(files.length > 0 && { files }),
        ...(Option.isSome(open) && { open: open.value }),
        ...Option.match(seen, {
          onNone: () =>
            Option.match(caller, {
              onNone: () => ({}),
              onSome: (id) => ({ caller: nameOf({ id, text: sources.textOf(id) }) })
            }),
          onSome: ({ words }) => ({ page: `${site.host}:${site.port}`, args: words })
        }),
        ...(Option.isSome(graph) && { graph: graph.value }),
        ...(Option.isSome(talk) && { talk: talk.value }),
        ...(hasQueue && { hasQueue: true as const })
      }
      yield* fs.writeFileString(file, yield* Schema.encodeEffect(Kept)(whole))
      yield* publishData(`programs/${source.id}`, Program, whole)
    })
  )
  // What nothing asked for this time is of a program that is no more, or was other.
  const used = Array.map(read, ({ key }) => `${key}.json`)
  const old = Array.difference(yield* fs.readDirectory(keptIn), used)
  yield* Effect.forEach(old, (name) => fs.remove(`${keptIn}/${name}`), { discard: true })
})

NodeRuntime.runMain(
  program.pipe(
    Effect.provide(
      Layer.mergeAll(TypeScript.layer, layerShelf, Digest.layerWebCrypto, Fonts.layer).pipe(
        Layer.provideMerge(NodeServices.layer)
      )
    )
  )
)
