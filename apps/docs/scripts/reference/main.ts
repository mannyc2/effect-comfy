/**
 * Writes the data of the reference: every export of the library, read from its
 * source, by the TypeScript compiler and as it runs.
 */
import { NodeRuntime, NodeServices, NodeSocket } from "@effect/platform-node"
import { Array, Effect, Fiber, FileSystem, Layer, Option, Record, String } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { CommandsData, ErrorsData, Glossary, Index, LayersData, Listing, ModulePage } from "../../src/reference/Data.ts"
import { fileOf } from "../../src/reference/peek/known.ts"
import { publish, publishData } from "../files.ts"
import { recordedVersions } from "../recordings.ts"
import * as Compiler from "./compiler.ts"
import { makeExports } from "./exports.ts"
import { makeCatching, makeHandling } from "./handling.ts"
import { listingOf } from "./listing.ts"
import { errorsOf, unplaced } from "./mishaps.ts"
import { commandsOf, samples } from "./commands.ts"
import { makeKnown } from "./known.ts"
import { jsonOf } from "../../src/value/json.ts"
import { layersOf, makeTogether, readLayers } from "./layers.ts"
import * as Metrics from "../metrics.ts"
import { tools } from "../../../cli/src/Cli.ts"
import { callFor } from "./calls.ts"
import { packageFolder, readLibrary } from "./library.ts"
import { commandsText, errorsText, indexText, layersText, moduleTexts } from "./markdown/pages.ts"
import * as Names from "./names.ts"
import { placeOf } from "./names.ts"
import { codesOf, indexOf, makePages } from "./pages.ts"
import * as Platforms from "./platforms.ts"
import { relationsOf, usersOf } from "./relations.ts"
import * as Samples from "./samples.ts"
import { session } from "./session.ts"
import { withoutSubject } from "./subjects.ts"
import { terminal } from "./terminal.ts"
import { makeTones } from "./tones.ts"
import { wantNone } from "./unlisted.ts"
import { makeValues, unloaded } from "./values.ts"
import { versionOrder } from "./versions.ts"

/** Every address in the pages, wherever it is. */
const placesIn = (pages: ReadonlyArray<ModulePage>): ReadonlyArray<string> =>
  Array.dedupe(
    Array.flatMap(pages, (page) =>
      Array.map(
        Array.fromIterable(String.matchAll(jsonOf(page), /"((?:\/reference\/|https:\/\/)[^"\\]+)"/g)),
        ([, to = ""]) => to
      )
    )
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  // They take a while, and the compiler answers meanwhile. `mcp` talks with an agent and prints nothing.
  const running = yield* Effect.forkChild(
    Effect.all([session, terminal(Record.remove(samples, "mcp"))], { concurrency: 2 })
  )
  const root = yield* fs.realPath(packageFolder)
  const { entries: entryPoints, version } = yield* readLibrary(root)
  yield* wantNone(unloaded(entryPoints), "`entryPoints` in scripts/reference/values.ts")
  const modules = Array.flatMap(entryPoints, ({ modules: inside }) => inside)

  const own = yield* Effect.gen(function* () {
    const read = yield* makeExports(makeValues(entryPoints))
    const pages = yield* Effect.forEach(
      modules,
      (module) =>
        Effect.map(
          Effect.forEach(module.exports, (exported) => read(module, exported), { concurrency: 8 }),
          (entries) => ({ module, entries })
        ),
      { concurrency: 4 }
    )
    return { names: yield* Names.Names, pages }
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- which names there are is known only after the library is read
  }).pipe(Effect.provide(Names.layer(entryPoints)))

  const entries = Array.flatMap(own.pages, ({ entries: each }) => each)
  yield* wantNone(unplaced(entries), "`mishaps` in scripts/reference/mishaps.ts")
  yield* wantNone(
    withoutSubject(Array.flatMap(entries, ({ name, procedure }) => (Option.isSome(procedure) ? [name] : []))),
    "`subjects` in scripts/reference/subjects.ts"
  )
  const codes = Array.dedupe(Array.flatMap(own.pages, ({ entries: each, module }) => codesOf(module, each)))
  const laid = yield* Samples.layOut(codes)
  yield* Samples.write(laid, entryPoints, Platforms.packages)

  const read = yield* Effect.gen(function* () {
    const [texts, providers] = yield* Effect.all([Samples.read(laid), Platforms.readProviders], { concurrency: 2 })
    return { names: yield* Names.Names, codes: texts, providers }
  }).pipe(
    // oxlint-disable-next-line effecttsgo/strict-effect-provide -- a second compiler, for the project of the samples that are written by now
    Effect.provide(
      Names.layer(entryPoints).pipe(
        Layer.provideMerge(Compiler.layer(yield* fs.realPath(`${Samples.folder}/tsconfig.json`)))
      )
    )
  )

  // What the CLI and its MCP server have a command and a tool for.
  const client = placeOf({ entry: "client", name: "ComfyClient" }, "ComfyClient")
  const cluster = placeOf({ entry: "host", name: "ClusterClient" }, "ClusterControl")
  const [called, ran] = yield* Fiber.join(running)
  const answered = new Map(Array.map(called, (each) => [each.call.procedure, each] as const))
  const calls = new Map(
    Array.flatten(
      yield* Effect.forEach(
        entries,
        Effect.fnUntraced(function* ({ name, procedure, to }) {
          const each = answered.get(name)
          if (Option.isNone(procedure) || each === undefined) {
            return []
          }
          const { destroys, isStream, reads } = procedure.value
          const call = yield* callFor(each, {
            isStream,
            reads,
            destroys,
            client: each.isPool ? cluster : client,
            // The command for a file streams it.
            command:
              name === "GetAssetContent" || name === "GetImage"
                ? Option.none()
                : Option.flatMap(Option.fromNullishOr(ran.get(name)), ({ call: made, printed }) =>
                    Option.map(made, (one) => ({ call: one, printed }))
                  ),
            hasTool: Array.some(tools, (tool) => tool === name)
          })
          return [[to, call] as const]
        })
      )
    )
  )

  const known = makeKnown({ modules, entries, providers: read.providers, names: [own.names, read.names] })
  const related = Array.map(entries, (entry) => ({ entry, relations: relationsOf(entry) }))
  const users = usersOf(related)
  const single = new Set(Array.flatMap(entries, ({ kind, to }) => (kind === "error" ? [to] : [])))
  // A name for several of them, such as `RunErrors`, is one too.
  const isErrors = ({ lists }: (typeof entries)[number]) =>
    lists.length > 0 && Array.every(lists, ({ items }) => Array.every(items, (item) => single.has(item)))
  const errors = new Set([...single, ...Array.flatMap(entries, (entry) => (isErrors(entry) ? [entry.to] : []))])
  // Effect's own have it in their name.
  const tones = makeTones((to) => errors.has(to) || /^https:.*#\w+Error$/.test(to))
  const layers = readLayers({ entries, providers: read.providers, known })
  const makes = makePages({
    names: known,
    users,
    codes: new Map(Array.zip(codes, read.codes)),
    find: own.names.inComment,
    calls,
    handling: makeHandling(entries),
    together: makeTogether(layers),
    tones,
    entryPoints,
    isOut: (since) => versionOrder(since, version) <= 0
  })

  const pages = Array.map(own.pages, ({ entries: each, module }) => makes.pageOf(module, each))
  yield* Effect.forEach(
    pages,
    (page) =>
      Effect.andThen(
        publishData(`reference/${page.entry}/${page.name}`, ModulePage, page),
        Effect.forEach(moduleTexts(page), ([address, text]) => publish(`${address}.md`, text), { discard: true })
      ),
    { concurrency: 8 }
  )
  const comfys = yield* recordedVersions
  const index = indexOf({ version, comfys, entryPoints, find: own.names.inComment })
  yield* publishData("reference/index", Index, index)
  yield* publish("reference.md", indexText(index))

  yield* publishData("reference/exports", Listing, listingOf({ read: related, known, tones }))
  const errorsData = errorsOf({ entries, pages: makes, catching: makeCatching(entries) })
  yield* publishData("reference/errors", ErrorsData, errorsData)
  yield* publish("reference/errors.md", errorsText(errorsData))
  const procedures = Array.flatMap(entries, ({ name, procedure, to }) =>
    Option.isSome(procedure)
      ? Array.map(
          Option.toArray(Option.fromNullishOr(calls.get(to))),
          (call) => [name, { call: tones.call(call), named: known.named(to) }] as const
        )
      : []
  )
  const commands = yield* commandsOf({
    calls: new Map(procedures),
    ran,
    find: Option.match(
      Array.findFirst(modules, ({ name }) => name === "ComfyRpcs"),
      { onNone: () => () => Option.none(), onSome: (module) => own.names.inComment(module) }
    )
  })
  yield* publishData("reference/commands", CommandsData, commands)
  yield* publish("reference/commands.md", commandsText(commands))

  const layersData = yield* layersOf(layers, known)
  yield* publishData("reference/layers", LayersData, layersData)
  yield* publish("reference/layers.md", layersText(layersData))

  // Any page can lead to any export, and the pages of the reference also to names of Effect.
  const places = Array.dedupe([
    ...Array.map(modules, (module) => placeOf(module)),
    ...Array.map(entries, ({ to }) => to),
    ...placesIn(pages)
  ])
  const said = Array.flatMap(places, (to) =>
    Option.toArray(
      Option.map(Option.all({ file: fileOf(to), each: known.known(to) }), ({ each, file }) => ({ to, file, each }))
    )
  )
  yield* Effect.forEach(
    Record.toEntries(Array.groupBy(said, ({ file }) => file)),
    ([file, names]) =>
      publishData(
        `reference/known/${file}`,
        Glossary,
        Record.fromEntries(Array.map(names, ({ each, to }) => [to, each] as const))
      ),
    { concurrency: 8, discard: true }
  )
  yield* Effect.log(
    `${pages.length} modules, ${entries.length} exports, ${codes.length} samples, ${places.length} names`
  )
})

const compiler = Layer.unwrap(
  Effect.map(
    Effect.flatMap(FileSystem.FileSystem, (fs) => fs.realPath(packageFolder)),
    (root) => Compiler.layer(`${root}/tsconfig.json`)
  )
)

/** What the commands run on, and the calls to a pool. */
const network = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor, SecureRandom.layerWebCrypto)

NodeRuntime.runMain(
  Effect.provide(program, Layer.mergeAll(compiler, Metrics.layer, network).pipe(Layer.provideMerge(NodeServices.layer)))
)
