/** What the commands print. Each runs against a fake ComfyUI, in a folder with the files that it reads. */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- NodeHttpServer.layer takes Node's createServer
import { createServer } from "node:http"
import { NodeHttpServer } from "@effect/platform-node"
import {
  Array,
  ConfigProvider,
  Console,
  Context,
  Deferred,
  Effect,
  Equal,
  FileSystem,
  Layer,
  Option,
  Path,
  Predicate,
  Record,
  Redacted,
  Schema,
  String
} from "effect"
import { Tool } from "effect/ai"
import { ComfyClient, ComfyConnection, ComfyRpcs } from "effect-comfy"
import { ClusterClient, ClusterRpcs } from "effect-comfy/host"
import { RunRecords } from "effect-comfy/records"
import * as Cli from "../../../cli/src/Cli.ts"
import * as Client from "../../../cli/src/internal/client.ts"
import { commandOf } from "./calls.ts"
import { jsonOf } from "../../src/value/json.ts"
import { type Call, calls, files, occupyPool, onFake, poolCalls, startBackends, untilHealthy } from "./session.ts"

/** A command that failed, or that went on for too long. */
export class CommandFailed extends Schema.TaggedError<CommandFailed, { readonly brand: unique symbol }>()(
  "CommandFailed",
  {
    command: Schema.String,
    /** What it had printed by then. */
    printed: Schema.String,
    cause: Schema.Defect()
  }
) {
  override get message(): string {
    return `${this.command} failed. It printed: ${this.printed}`
  }
}

/** A command that ran. */
export interface Ran {
  /** What it called, with the ids of its own session. */
  readonly call: Option.Option<Call>
  readonly printed: string
  /** The files that it wrote. */
  readonly wrote: ReadonlyArray<{ readonly name: string; readonly content: Uint8Array }>
}

/** The folder that the commands say they are in. */
const home = "/home/me"

const token = "a-token"

/** Runs a command, which fails with whatever the command failed with. */
type Comfy<R> = (words: ReadonlyArray<string>) => Effect.Effect<void, { readonly cause: unknown }, R>

const commandOfCli =
  <E, R>(
    cli: (words: ReadonlyArray<string>) => Effect.Effect<void, E, R>,
    config: Readonly<Record<string, string>>
  ): Comfy<R> =>
  (words) =>
    cli(words).pipe(
      Effect.mapError((cause) => ({ cause })),
      // Nothing of the machine that builds this.
      Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))
    )

/** A console whose lines go somewhere else. */
const consoleTo = (write: (...all: ReadonlyArray<unknown>) => void): Console.Console => ({
  ...globalThis.console,
  log: (...all) => write(...all),
  error: (...all) => write(...all)
})

/** Runs a command until it ends, or until it has printed `take` lines, and gives what is on the screen then. */
const screenOf = Effect.fnUntraced(function* <R>(
  comfy: Comfy<R>,
  words: ReadonlyArray<string>,
  { meanwhile = Effect.void, take }: Pick<Call, "meanwhile" | "take"> = {}
) {
  const lines: Array<string> = []
  const enough = yield* Deferred.make<void>()
  const write = (...all: ReadonlyArray<unknown>) => {
    lines.push(
      Array.join(
        Array.map(all, (each) => (Predicate.isString(each) ? each : jsonOf(each))),
        " "
      )
    )
    // The list of a pool can be empty until its backends have answered.
    if (Array.filter(lines, (line) => line !== "[]").length === take) {
      Deferred.doneUnsafe(enough, Effect.void)
    }
  }
  yield* meanwhile
  const failed = (cause: unknown) =>
    new CommandFailed({
      command: Array.join(["comfy", ...words], " "),
      printed: Array.join(lines, "\n"),
      cause
    })
  yield* Effect.raceFirst(
    Effect.mapError(comfy(words), ({ cause }) => failed(cause)),
    Deferred.await(enough)
  ).pipe(
    Effect.provideService(
      Console.Console,
      consoleTo((...all) => write(...all))
    ),
    Effect.timeout("20 seconds"),
    Effect.catchTag("TimeoutError", (cause) => failed(cause))
  )
  return Array.join(lines, "\n")
})

const server = ({ host, maxPayload }: Cli.Address) =>
  NodeHttpServer.layer(createServer, { port: 0, host, websocket: { maxPayload } })

/** A new folder with the files that the commands read, which they take for the one they are in. */
const makeFolder = Effect.fnUntraced(function* (given: Readonly<Record<string, Uint8Array | string>>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const folder = yield* fs.realPath(yield* fs.makeTempDirectoryScoped())
  const write = Effect.forEach(
    Record.toEntries(given),
    ([name, content]) =>
      Predicate.isString(content)
        ? fs.writeFileString(path.join(folder, name), content)
        : fs.writeFile(path.join(folder, name), content),
    { discard: true }
  )
  yield* write
  const inside = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.provideService(Path.Path, { ...path, resolve: (...parts) => path.resolve(folder, ...parts) }),
      // `run` reads the file it is given as it is.
      Effect.provideService(
        FileSystem.FileSystem,
        FileSystem.make({ ...fs, readFile: (name) => fs.readFile(path.resolve(folder, name)) })
      )
    )
  const contents = Effect.flatMap(fs.readDirectory(folder), (names) =>
    Effect.forEach(
      Array.filter(names, (name) => !String.startsWith(name, ".")),
      (name) => Effect.map(fs.readFile(path.join(folder, name)), (content) => ({ name, content }))
    )
  )
  const before = yield* contents
  /** Runs a command, and gives what it printed and the files that weren't there before. */
  const run = Effect.fnUntraced(function* <R>(
    comfy: Comfy<R>,
    words: ReadonlyArray<string>,
    call: Pick<Call, "meanwhile" | "take"> = {}
  ) {
    const printed = yield* inside(screenOf(comfy, words, call))
    const wrote = Array.filter(
      yield* contents,
      ({ content, name }) => !Array.some(before, (each) => each.name === name && Equal.equals(each.content, content))
    )
    const ran: Ran = {
      call: Option.none(),
      printed: String.replaceAll(String.replaceAll(printed, folder, home), /(ws:\/\/127\.0\.0\.1):\d+/g, "$1:8189"),
      wrote
    }
    // The next one finds the folder as this one did.
    yield* Effect.forEach(wrote, ({ name }) => fs.remove(path.join(folder, name)), { discard: true })
    yield* write
    return ran
  })
  return { inside, run }
})

const asking = ({ _tag, annotations }: { readonly _tag: string; readonly annotations: Context.Context<never> }) =>
  Context.get(annotations, Tool.Destructive) && !Context.get(annotations, Tool.Readonly) ? [_tag] : []

/** The procedures whose command asks for `--yes`. */
const destructive = new Set([
  ...Array.flatMap(Array.fromIterable(ComfyRpcs.ComfyRpcs.requests.values()), (rpc) => asking(rpc)),
  ...Array.flatMap(Array.fromIterable(ClusterRpcs.AllClusterRpcs.requests.values()), (rpc) => asking(rpc))
])

const wordsOf = (call: Call, options: { readonly isPool: boolean }) =>
  Array.map(
    Array.flatten(commandOf(call, { ...options, destroys: destructive.has(call.procedure) })),
    ({ value }) => value
  )

/** The commands about one ComfyUI, which a fake in this process answers. */
const makeSingle = Effect.fnUntraced(function* (
  records?: Layer.Layer<RunRecords.RunRecords, never, FileSystem.FileSystem | Path.Path>
) {
  const { run } = yield* makeFolder(files)
  const client = Layer.succeed(ComfyClient.ComfyClient, yield* ComfyClient.ComfyClient)
  const connection = Layer.succeed(ComfyConnection.ComfyConnection, yield* ComfyConnection.ComfyConnection)
  const cli = Cli.run({ version: "0.0.0", server, client, logClient: client, connection, records })
  const comfy = commandOfCli(cli, { COMFY_HOST_TOKEN: token })
  return (words: ReadonlyArray<string>, call?: Pick<Call, "meanwhile" | "take">) => run(comfy, words, call)
})

/** Those of the procedures, in the order of the session. */
const single = onFake(
  Effect.gen(function* () {
    const run = yield* makeSingle()
    return yield* Effect.forEach(yield* calls, (call) =>
      Effect.map(
        run(wordsOf(call, { isPool: false }), call),
        (ran) => [call.procedure, { ...ran, call: Option.some(call) }] as const
      )
    )
  })
)

/** Those that are no procedure's. */
const own = (samples: Readonly<Record<string, ReadonlyArray<string>>>) =>
  onFake(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const directory = yield* fs.makeTempDirectoryScoped()
      const run = yield* makeSingle(RunRecords.layerWith({ directory }))
      // What `trace` tells of.
      for (const seed of ["1", "2"]) {
        yield* run(["run", "workflow.json", "--set", `KSampler.seed=${seed}`])
      }
      return yield* Effect.forEach(Record.toEntries(samples), ([name, words]) =>
        // A server goes on until someone stops it.
        Effect.map(run(words, name === "serve" ? { take: 1 } : {}), (ran) => [name, ran] as const)
      )
    })
  )

/** The commands about a pool, which ask a `comfy serve` with two backends. */
const pool = Effect.gen(function* () {
  const backends = Record.map(yield* startBackends, ({ baseUrl, ...backend }) => ({ ...backend, url: baseUrl.href }))
  const { inside, run } = yield* makeFolder({ "host.json": jsonOf({ backends }) })
  const cli = Cli.run({
    version: "0.0.0",
    server,
    client: Client.layerClient,
    logClient: Client.layerLogClient,
    connection: Client.layerConnection
  })
  // The host prints its address once it listens.
  const address = yield* Deferred.make<string>()
  const listening = consoleTo((line) =>
    Option.map(
      Option.flatMap(
        Option.liftPredicate(line, (each) => Predicate.isString(each)),
        (text) => String.match(text, /ws:\S+/)
      ),
      ([url]) => Deferred.doneUnsafe(address, Effect.succeed(url))
    )
  )
  yield* inside(commandOfCli(cli, { COMFY_HOST_TOKEN: token })(["serve", "--config", "host.json"])).pipe(
    Effect.provideService(Console.Console, listening),
    Effect.forkScoped
  )
  const url = yield* Effect.timeout(Deferred.await(address), "20 seconds")
  const context = yield* Layer.build(
    Layer.mergeAll(
      ClusterClient.layerComfyClient({ url, token: Redacted.make(token) }),
      ClusterClient.layerControlRemote({ url, token: Redacted.make(token) })
    )
  )
  yield* untilHealthy(Context.get(context, ClusterClient.ClusterControl))
  const client = Context.get(context, ComfyClient.ComfyClient)
  yield* occupyPool(client)

  const comfy = commandOfCli(cli, { COMFY_HOST_URL: url, COMFY_HOST_TOKEN: token })
  return yield* Effect.forEach(poolCalls(client), (call) =>
    Effect.map(
      run(comfy, wordsOf(call, { isPool: true }), call),
      (ran) => [call.procedure, { ...ran, call: Option.some(call) }] as const
    )
  )
}).pipe(Effect.scoped)

/** What each command printed, by the procedure that it calls, or by its own name for the ones in `samples`. */
export const terminal = (samples: Readonly<Record<string, ReadonlyArray<string>>>) =>
  Effect.map(
    Effect.all([single, own(samples), pool], { concurrency: 3 }),
    (all): ReadonlyMap<string, Ran> => new Map(Array.flatten(all))
  )
