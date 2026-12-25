/**
 * Live types: a content mapper through which TypeScript asks a running ComfyUI
 * what it has, and hears when that changes.
 *
 * The file TypeScript asks about is effect-comfy's `live.comfy`, whose text is
 * not read. The answer is `ServerTypes.declarations`, which only tell TypeScript
 * more: a program compiles all the same without them, as when no ComfyUI is
 * running.
 */
import {
  Config,
  ConfigProvider,
  DateTime,
  Effect,
  FileSystem,
  Latch,
  Layer,
  Option,
  Path,
  RcMap,
  Record,
  Ref,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef
} from "effect"
import { ComfyClient } from "effect-comfy"
import { PoolRouting } from "effect-comfy/pool"
import { layerClient } from "./client.ts"
import { comfyBackend, HttpUrlFromString } from "./config.ts"
import * as ContentMapper from "./contentMapper.ts"
import * as ServerTypes from "./serverTypes.ts"

const Options = Schema.Struct({ url: Schema.optionalKey(HttpUrlFromString) })

// The ComfyUI the environment variables name, as for every command, or else the one at `url`.
const clientOf = (url: string | undefined) =>
  Layer.provide(layerClient, ConfigProvider.layerAdd(ConfigProvider.fromUnknown({ COMFYUI_URL: url })))

// Sends the calls of `effect` to the one of a host's ComfyUIs that `COMFY_BACKEND` names, when it is set.
const toBackend = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(comfyBackend, (backend) =>
    Option.isSome(backend) ? PoolRouting.withBackend(effect, backend.value) : effect
  )

// The declarations of a ComfyUI, kept current for as long as the scope is open.
const follow = Effect.fnUntraced(function* (url: string | undefined) {
  const declarations = yield* SubscriptionRef.make(ContentMapper.emptyModule)
  // What `declarations` were written from, or none to have the next look write them anew.
  const writtenFrom = yield* Ref.make(Option.none<ServerTypes.Contents>())
  // When to write them once more. A host keeps a node class for a minute, with the models it lists,
  // so what is written right after a change can still lack a new model.
  const againAt = yield* Ref.make(Option.none<DateTime.Utc>())

  const update = Effect.gen(function* () {
    const contents = yield* ServerTypes.contents
    const now = yield* DateTime.now
    const hasChanged = !Option.contains(yield* Ref.get(writtenFrom), contents)
    if (hasChanged || Option.exists(yield* Ref.get(againAt), (time) => DateTime.isLessThanOrEqualTo(time, now))) {
      yield* SubscriptionRef.set(declarations, yield* ServerTypes.declarations)
      yield* Ref.set(writtenFrom, Option.some(contents))
      yield* Ref.set(againAt, hasChanged ? Option.some(DateTime.add(now, { minutes: 1 })) : Option.none())
    }
  })
  // Each look has a client of its own, since a client keeps node classes for a minute too. It is made
  // here, so that a look also fails when an environment variable cannot be read. An editor stays open
  // for days, so a look neither starts a ComfyUI nor has it stay.
  const look = Layer.build(Layer.fresh(clientOf(url))).pipe(
    Effect.flatMap((client) => Effect.provideContext(ComfyClient.ifRunning(toBackend(update)), client)),
    Effect.scoped,
    // The declarations stay, but are written anew once ComfyUI answers again: it may have started
    // with other node classes, which `contents` cannot always tell.
    Effect.catchCause((cause) =>
      Effect.andThen(
        Ref.set(writtenFrom, Option.none()),
        Effect.logWarning("ComfyUI did not say what it has, so its types stay as they were", cause)
      )
    )
  )

  const looked = yield* Latch.make()
  yield* look.pipe(Effect.andThen(looked.open), Effect.repeat(Schedule.spaced("10 seconds")), Effect.forkScoped)
  // An editor stands still while a project opens, so what a slow ComfyUI has comes later.
  yield* Effect.timeoutOption(looked.await, "5 seconds")
  return declarations
})

// Whether a build of the project writes declaration files. TypeScript spells out
// the types it infers there, which would publish the names on somebody's server.
const writesDeclarations = (compilerOptions: Readonly<Record<string, unknown>>): boolean => {
  const isOn = (option: string) => Option.contains(Record.get(compilerOptions, option), true)
  return (isOn("declaration") || isOn("composite")) && !isOn("noEmit")
}

/** Serves TypeScript over `Stdio`. */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    // Projects share a server. It outlives them for a while, because TypeScript
    // closes a project and opens it again to ask for its latest types.
    const servers = yield* RcMap.make({
      lookup: (url: string | undefined) => follow(url),
      idleTimeToLive: "1 minute"
    })

    // TypeScript asks again when a file it watches changes. This one stands for
    // the servers. All of a user's projects share it, and it is never removed,
    // because TypeScript kills a mapper it is done with.
    const home = yield* Config.String("HOME").pipe(
      // On Windows.
      Config.orElse(() => Config.String("USERPROFILE")),
      Config.withDefault(".")
    )
    const stampFile = path.resolve(home, ".cache", "effect-comfy", "changed")
    const stamp = Effect.gen(function* () {
      yield* fs.makeDirectory(path.dirname(stampFile), { recursive: true })
      yield* fs.writeFileString(stampFile, DateTime.formatIso(yield* DateTime.now))
    }).pipe(Effect.ignore({ log: "Warn" }))
    // TypeScript can miss a change that comes before it has started to watch, so it is told more than
    // once. For a minute at most, since every open editor hears it, even when the one it is for does not.
    const stamps = Effect.repeat(stamp, Schedule.upTo(Schedule.spaced("5 seconds"), { duration: "1 minute" }))
    if (!(yield* Effect.orElseSucceed(fs.exists(stampFile), () => false))) {
      yield* stamp
    }

    return ContentMapper.layer({
      options: Options,
      openProject: Effect.fnUntraced(function* ({ compilerOptions, options }) {
        if (writesDeclarations(compilerOptions)) {
          return ContentMapper.nothing
        }
        const latest = yield* RcMap.get(servers, options.url?.href)
        const declarations = yield* SubscriptionRef.get(latest)
        // Until TypeScript closes the project, to open it again.
        yield* SubscriptionRef.changes(latest).pipe(
          Stream.changes,
          Stream.filter((now) => now !== declarations),
          Stream.switchMap(() => Stream.fromEffect(stamps)),
          Stream.runDrain,
          Effect.forkScoped
        )
        return {
          identity: declarations,
          watchedFiles: [stampFile],
          transform: () => Effect.succeed(declarations)
        }
      })
    })
  })
)
