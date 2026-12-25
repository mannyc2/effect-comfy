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
  Duration,
  Effect,
  Equal,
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
import { comfyBackend, hostUrl, HttpUrlFromString } from "./config.ts"
import * as ContentMapper from "./contentMapper.ts"
import { comfyTarget } from "./local.ts"
import * as ServerTypes from "./serverTypes.ts"

const Options = Schema.Struct({ url: Schema.optionalKey(HttpUrlFromString) })

// Has `effect` read the environment variables as every command does, with `url` for a ComfyUI they do not name.
const withUrl = <A, E, R>(effect: Effect.Effect<A, E, R>, url: string | undefined) =>
  Effect.updateService(effect, ConfigProvider.ConfigProvider, (environment) =>
    ConfigProvider.orElse(environment, ConfigProvider.fromUnknown({ COMFYUI_URL: url }))
  )

// Where the calls go, to tell the user. Only the origin, since the rest of an address can hold a password.
const address = Effect.gen(function* () {
  const host = yield* hostUrl
  return Option.isSome(host) ? host.value.origin : (yield* comfyTarget).baseUrl.origin
  // The look that follows says which variable cannot be read.
}).pipe(Effect.orElseSucceed(() => "ComfyUI"))

// Sends the calls of `effect` to the one of a host's ComfyUIs that `COMFY_BACKEND` names, when it is set.
const toBackend = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.flatMap(comfyBackend, (backend) =>
    Option.isSome(backend) ? PoolRouting.withBackend(effect, backend.value) : effect
  )

/** The last time a ComfyUI was asked for everything. */
interface Asked {
  readonly contents: ServerTypes.Contents
  /** How often in a row it has failed to answer. */
  readonly failures: number
  /** When to ask once more, though `contents` are what they were. */
  readonly againAt: Option.Option<DateTime.Utc>
}

// To answer, ComfyUI looks through all its folders. One that fails each time is asked less and less often.
const pauseAfter = (failures: number): Duration.Duration =>
  Duration.min(Duration.seconds(10 * 2 ** (failures - 1)), Duration.minutes(5))

// The declarations of a ComfyUI, kept current for as long as the scope is open.
const follow = Effect.fnUntraced(function* (url: string | undefined) {
  const server = yield* withUrl(address, url)
  const declarations = yield* SubscriptionRef.make(ContentMapper.emptyModule)
  // None to have the next look ask, whatever it finds.
  const asked = yield* Ref.make(Option.none<Asked>())

  const update = Effect.gen(function* () {
    // Once ComfyUI answers again, it is asked for everything: it may have started with other node
    // classes, which `contents` cannot always tell. But one that failed to answer that before can be
    // too busy with it for a look, and keeps its pause.
    const contents = yield* Effect.tapCause(ServerTypes.contents, () =>
      Ref.update(asked, (last) => Option.filter(last, ({ failures }) => failures > 0))
    )
    const last = Option.filter(yield* Ref.get(asked), (before) => Equal.equals(before.contents, contents))
    const now = yield* DateTime.now
    const isDue = Option.match(last, {
      onNone: () => true,
      onSome: ({ againAt }) => Option.exists(againAt, (time) => DateTime.isLessThanOrEqualTo(time, now))
    })
    if (!isDue) {
      return
    }
    const failures = Option.match(last, { onNone: () => 0, onSome: (before) => before.failures })
    const askAgainAfter = Effect.fnUntraced(function* (pause: Duration.Duration, failed: number) {
      const againAt = Option.some(DateTime.addDuration(yield* DateTime.now, pause))
      yield* Ref.set(asked, Option.some({ contents, failures: failed, againAt }))
    })
    const written = yield* Effect.tapCause(ServerTypes.declarations, () =>
      askAgainAfter(pauseAfter(failures + 1), failures + 1)
    )
    yield* SubscriptionRef.set(declarations, written)
    // A host keeps a node class for a minute, with the models it lists, so what is written right after
    // a change can still lack a new model.
    yield* Option.isNone(last) || failures > 0
      ? askAgainAfter(Duration.minutes(1), 0)
      : Ref.set(asked, Option.some({ contents, failures: 0, againAt: Option.none() }))
  })
  // Each look has a client of its own, since a client keeps node classes for a minute too. It is made
  // here, so that a look also fails when an environment variable cannot be read. An editor stays open
  // for days, so a look neither starts a ComfyUI nor has it stay.
  const look = withUrl(Layer.build(Layer.fresh(layerClient)), url).pipe(
    Effect.flatMap((client) => Effect.provideContext(ComfyClient.ifRunning(toBackend(update)), client)),
    Effect.scoped,
    Effect.catchCause((cause) =>
      Effect.flatMap(SubscriptionRef.get(declarations), (kept) =>
        Effect.logWarning(
          kept === ContentMapper.emptyModule
            ? `${server} did not say what it has, so there are no types of it`
            : `${server} did not say what it has, so its types stay as they were`,
          cause
        )
      )
    )
  )

  const looked = yield* Latch.make()
  yield* look.pipe(Effect.andThen(looked.open), Effect.repeat(Schedule.spaced("10 seconds")), Effect.forkScoped)
  // An editor stands still while a project opens, so what a slow ComfyUI has comes later.
  if (Option.isNone(yield* Effect.timeoutOption(looked.await, "5 seconds"))) {
    yield* Effect.logInfo(`${server} takes longer than five seconds to say what it has, so its types come later`)
  }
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
    // In a folder of its own: `/root/.cache/effect-comfy` is too close to the top of the disk for TypeScript,
    // which watches no folder that has fewer than five parts to its path.
    const stampFile = path.resolve(home, ".cache", "effect-comfy", "live-types", "changed")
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
          yield* Effect.logWarning(
            "This project gets no types from ComfyUI, since it writes declaration files, which would hold them: turn off `declaration` and `composite`, or set `noEmit`"
          )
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
