/** Runs a program in the page, and tells what it does. */
import {
  Array,
  Cause,
  Clock,
  ConfigProvider,
  Console,
  Context,
  Deferred,
  Effect,
  Exit,
  Fiber,
  HashMap,
  Layer,
  Option,
  Predicate,
  Queue,
  Record,
  Schema,
  Scope,
  Sink,
  Stdio,
  Stream,
  String,
  Terminal
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import type { ApiWorkflow } from "effect-comfy/workflow"
import * as Net from "../lab/Network.ts"
import * as Calls from "./calls.ts"
import * as Comfy from "./comfy.ts"
import { Disk } from "./files.ts"
import { type Away, lineMark, type Set, type Stop } from "./forPage.ts"
import { inspect } from "./inspect.ts"
import { Output } from "./Output.ts"
import { plain } from "./plain.ts"

/** What a module of `samples/programs` leaves for a page to run, as `forPage` makes it. */
export const Module = Schema.Struct({
  make: Schema.declare((u): u is (set: Set) => Effect.Effect<unknown, unknown> => Predicate.isFunction(u))
})
export type Module = typeof Module.Type

/** How a program ended. It can fail with anything: here that is only shown. */
type End = Exit.Exit<unknown, unknown>

/** A program on a machine of its own, as far as it can tell. */
export interface Part {
  readonly main: Effect.Effect<End>
  readonly env: Readonly<Record<string, string>>
}

/** The program of a module, with its values as they are unless `set` has others. */
export const partOf = ({ make }: Module, env: Part["env"], set: Set = (_, value) => value): Part => ({
  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- it is up to a program what it fails with
  main: Effect.exit(Effect.suspend(() => make(set))),
  env
})

/** A program, and what it finds when it starts. */
export interface Start extends Part {
  readonly args: ReadonlyArray<string>
  /** What runs while it does, from before it starts. */
  readonly beside: ReadonlyArray<Part>
  /** What calls it, for a server: it starts once that one listens, and when it has done, both have. */
  readonly caller?: Part | undefined
  /** Its files, each with its address on the site. */
  readonly files: ReadonlyArray<readonly [path: string, address: string]>
  readonly away?: ReadonlyArray<Away>
  /** Left out for one that nobody stops. A server that others call can't be. */
  readonly stop?: Stop | undefined
  /** Whether to tell what it asks of a ComfyUI, and what it hears back. */
  readonly hasTalk?: boolean
  /** Hears of the workflows that it has a ComfyUI run. */
  readonly onTaken?: (workflow: ApiWorkflow.Nodes) => void
}

/** A line is what `forPage` put before what the program prints. */
const readLine = (args: ReadonlyArray<unknown>): readonly [line: number | undefined, rest: ReadonlyArray<unknown>] => {
  const [first, ...rest] = args
  if (!Predicate.hasProperty(first, lineMark)) {
    return [undefined, args]
  }
  const line = first[lineMark]
  return [Predicate.isNumber(line) ? line : undefined, rest]
}

/** A console with some calls of its own. */
export const consoleWith = (console: Console.Console, own: Partial<Console.Console>): Console.Console => ({
  // oxlint-disable-next-line typescript/no-misused-spread -- a console's calls are its own, and none needs `this`
  ...console,
  ...own
})

// As many as any program here talks to: some by a port of its own machine, some by the name of theirs.
const comfys: ReadonlyArray<readonly [port: number, name?: string]> = [
  [8188],
  [8189],
  [8190],
  [8188, "gpu-0"],
  [8188, "gpu-1"]
]
/** They run from the start. Each can stop, and come back as new. */
class Comfys extends Context.Service<
  Comfys,
  { readonly stop: (host: string) => Effect.Effect<void>; readonly start: (host: string) => Effect.Effect<void> }
>()("docs/program/Comfys") {}

const layerComfys = Layer.effect(
  Comfys,
  Effect.gen(function* () {
    const all = yield* Effect.scope
    let running = HashMap.empty<string, Scope.Closeable>()
    const start = Effect.fnUntraced(function* (host: string) {
      const [name = "", port = ""] = String.split(host, ":")
      const own = yield* Scope.fork(all)
      running = HashMap.set(running, host, own)
      yield* Layer.build(
        Comfy.layerAt(new URL(`http://${host}`)).pipe(Layer.provide(Net.layerServer(Number(port), name)))
      ).pipe(Scope.provide(own))
    })
    const context = yield* Effect.context<Effect.Services<ReturnType<typeof start>>>()
    const stop = (host: string) =>
      Option.match(HashMap.get(running, host), {
        onNone: () => Effect.void,
        onSome: (own) => Scope.close(own, Exit.void)
      })
    yield* Effect.forEach(comfys, ([port, name = "127.0.0.1"]) => start(`${name}:${port}`), {
      concurrency: comfys.length
    })
    return Comfys.of({ stop, start: (host) => Effect.provideContext(start(host), context) })
  })
)

/** What ComfyUI says of a prompt as it works on it, as far as it is of use here. */
const Frame = Schema.fromJsonString(
  Schema.Union([
    Schema.Struct({
      type: Schema.Literal("executing"),
      data: Schema.Struct({ node: Schema.NullOr(Schema.String), prompt_id: Schema.String })
    }),
    Schema.Struct({
      type: Schema.Literal("progress"),
      data: Schema.Struct({ value: Schema.Int, max: Schema.Int, prompt_id: Schema.String })
    }),
    Schema.Struct({
      type: Schema.Literals(["execution_interrupted", "execution_error"]),
      data: Schema.Struct({ prompt_id: Schema.String })
    })
  ])
)
const frameIn = Schema.decodeUnknownOption(Frame)

const endsWithPicture = (path: string): boolean => /\.(?:png|jpe?g|webp)$/.test(path)
const isSame = (one: Uint8Array, other: Uint8Array): boolean =>
  one.length === other.length && one.every((byte, index) => byte === other[index])

const decoder = new TextDecoder()
const isHeard = Net.Traffic.isAnyOf(["Heard", "Lost"])

// The page has built some of the same layers for itself, over the real network.
const isolated = <A, E, R>(program: Effect.Effect<A, E, R>) =>
  Effect.provideService(program, Layer.CurrentMemoMap, Layer.makeMemoMapUnsafe())

const running = (part: Part, says: Console.Console): Effect.Effect<End> =>
  isolated(part.main).pipe(
    Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromEnv({ env: part.env })),
    Effect.provideService(Console.Console, says)
  )

export const play = ({ args, away = [], beside, caller, env, files, hasTalk = false, main, onTaken, stop }: Start) =>
  Stream.callback<Output, never, Comfy.Shelf>((queue) =>
    Effect.gen(function* () {
      const shelf = yield* Comfy.Shelf
      const clock = yield* Clock.Clock
      const console = yield* Console.Console
      let start = clock.currentTimeMillisUnsafe()
      const now = () => clock.currentTimeMillisUnsafe() - start
      const tell = (output: Output) => void Queue.offerUnsafe(queue, output)
      // What is left of a program that was killed says nothing more: a real one would have no time to.
      let isKilled = false
      const print = (
        text: string,
        by: { readonly isError?: boolean; readonly line?: number | undefined; readonly isCaller?: boolean } = {}
      ) =>
        tell(
          Output.cases.Printed.make({
            at: now(),
            text: plain(text),
            ...(by.line !== undefined && { line: by.line }),
            ...(by.isError === true && { isError: true as const }),
            ...(by.isCaller === true && { isCaller: true as const })
          })
        )
      const consoleOf = (who: "program" | "caller", onPrint: () => void = () => {}): Console.Console => {
        const log = (isError: boolean, all: ReadonlyArray<unknown>) => {
          if (isKilled) {
            return
          }
          const [line, rest] = readLine(all)
          const text = Array.join(
            Array.map(rest, (each) => inspect(each)),
            " "
          )
          // The lines of a caller are in another file than the one that is shown.
          print(text, who === "caller" ? { isError, isCaller: true } : { isError, line })
          onPrint()
        }
        return consoleWith(console, {
          log: (...all) => log(false, all),
          info: (...all) => log(false, all),
          warn: (...all) => log(true, all),
          error: (...all) => log(true, all)
        })
      }
      const pipe = (isError: boolean) =>
        Sink.forEach((each: string | Uint8Array) =>
          Effect.sync(() => print(String.trimEnd(Predicate.isString(each) ? each : decoder.decode(each)), { isError }))
        )
      let prompts = HashMap.empty<string, Comfy.Prompt>()
      const told = new Set<string>()
      const follow = Calls.following()
      // Said over a cable, whether or not the client is there to hear it.
      const hear = ({ traffic }: Net.Noted) => {
        if (!isHeard(traffic)) {
          if (hasTalk && !isKilled) {
            Option.map(follow(traffic, now()), (output) => tell(output))
          }
          return
        }
        const { host: server, text } = traffic
        const isLost = Net.Traffic.guards.Lost(traffic) && { isLost: true as const }
        const { Stepped, Took, Worked } = Output.cases
        Option.map(frameIn(text), ({ data, type }) => {
          const { prompt_id: prompt } = data
          const taken = HashMap.get(prompts, prompt)
          if (Option.isSome(taken) && !told.has(prompt)) {
            told.add(prompt)
            const { kept, picture } = taken.value
            tell(Took.make({ at: now(), server, prompt, picture, kept }))
          }
          if ("value" in data) {
            return tell(Stepped.make({ at: now(), prompt, step: data.value, steps: data.max, ...isLost }))
          }
          const node = type === "executing" && "node" in data ? Option.fromNullOr(data.node) : Option.none()
          const work = Option.flatMap(Option.all([node, taken]), ([id, { works }]) =>
            Option.map(Record.get(works, id), (each) => ({ id, ...each }))
          )
          return tell(
            Worked.make({ at: now(), server, prompt, ...(Option.isSome(work) && { node: work.value }), ...isLost })
          )
        })
      }
      let served = HashMap.empty<string, Uint8Array>()
      const bytes = (address: string) =>
        Effect.tap(shelf.bytes(address), (each) =>
          Effect.sync(() => void (served = HashMap.set(served, address, each)))
        )
      const given = yield* Effect.forEach(files, ([path, address]) =>
        Effect.map(shelf.bytes(address), (each) => [path, each] as const)
      )
      const machine = Layer.mergeAll(
        layerComfys.pipe(
          Layer.provideMerge(Net.layer()),
          Layer.provideMerge([
            Layer.succeed(Comfy.Shelf, { bytes }),
            Layer.succeed(Comfy.Taken, (prompt) => {
              const { id, picture, server } = prompt
              prompts = HashMap.set(prompts, id, prompt)
              tell(Output.cases.Queued.make({ at: now(), server, prompt: id, picture }))
              onTaken?.(prompt.workflow)
            })
          ])
        ),
        Layer.succeed(
          Disk,
          Disk.of({
            given: HashMap.fromIterable(given),
            onWrite: (file) =>
              Effect.sync(() => {
                const { line, path } = file
                const picture = HashMap.findFirst(
                  served,
                  (each, href) => endsWithPicture(href) && isSame(each, file.bytes)
                )
                tell(
                  Output.cases.Saved.make({
                    at: now(),
                    path,
                    ...(line !== undefined && { line }),
                    ...(Option.isSome(picture) && { href: picture.value[0] }),
                    ...(!endsWithPicture(path) && { text: decoder.decode(file.bytes) })
                  })
                )
              })
          })
        ),
        Layer.succeed(
          Stdio.Stdio,
          Stdio.make({
            args: Effect.succeed(args),
            stdout: () => pipe(false),
            stderr: () => pipe(true),
            stdin: Stream.empty
          })
        ),
        Layer.succeed(
          Terminal.Terminal,
          Terminal.make({
            columns: Effect.succeed(80),
            rows: Effect.succeed(24),
            size: Effect.tap(Queue.unbounded<Terminal.Size, Cause.Done>(), (sizes) =>
              Queue.offer(sizes, { columns: 80, rows: 24 })
            ),
            readInput: Queue.unbounded<Terminal.UserInput, Cause.Done>(),
            readLine: Effect.never,
            display: (text) => Effect.sync(() => print(text))
          })
        ),
        Layer.succeed(
          ChildProcessSpawner.ChildProcessSpawner,
          ChildProcessSpawner.make(() => Effect.die(new Error("A page starts no other program")))
        )
      )
      const listening = yield* Deferred.make<void>()
      const others = Effect.forEach(
        beside,
        (each) =>
          Effect.forkChild(
            running(
              each,
              consoleWith(console, {
                log: () => void Deferred.doneUnsafe(listening, Effect.void),
                info: () => {},
                warn: () => {},
                error: () => {}
              })
            )
          ),
        { discard: true }
      )
      const all = Effect.gen(function* () {
        yield* others
        if (beside.length > 0) {
          yield* Effect.race(Deferred.await(listening), Effect.sleep("250 millis"))
        }
        const { plug, pull, traffic } = yield* Net.Network
        const servers = yield* Comfys
        const missing = Array.filter(away, ({ from }) => from === 0)
        yield* Effect.forEach(missing, ({ host }) => pull(host), { discard: true })
        yield* Effect.forkChild(Stream.runForEach(traffic, (noted) => Effect.sync(() => hear(noted))))
        yield* Effect.yieldNow
        start = clock.currentTimeMillisUnsafe()
        tell(Output.cases.Began.make({ at: 0 }))
        for (const { host } of missing) {
          tell(Output.cases.Cut.make({ at: 0, server: host }))
        }
        yield* Effect.forEach(
          away,
          ({ from, host, restarts, to }) =>
            Effect.gen(function* () {
              if (from > 0) {
                yield* Effect.sleep(from)
                yield* pull(host)
                tell(
                  Output.cases.Cut.make({ at: now(), server: host, ...(restarts && { restarts: true as const }) })
                )
              }
              if (restarts) {
                yield* servers.stop(host)
              }
              if (Option.isSome(to)) {
                yield* Effect.sleep(to.value - from)
                if (restarts) {
                  yield* servers.start(host)
                }
                yield* plug(host)
                tell(Output.cases.Joined.make({ at: now(), server: host }))
              }
            }).pipe(Effect.forkChild),
          { discard: true }
        )
        const own = { main, env }
        /** Runs it until it is stopped, and then from its start again, with the same files. */
        const twice = Effect.fnUntraced(function* ({ again, at, by }: Stop) {
          const first = yield* Effect.forkChild(running(own, consoleOf("program")))
          const early = yield* Effect.timeoutOption(Fiber.join(first), at)
          if (Option.isSome(early)) {
            return early.value
          }
          tell(Output.cases.Stopped.make({ at: now(), by }))
          const hosts = Array.map(by === "kill" ? comfys : [], ([port, name = "127.0.0.1"]) => `${name}:${port}`)
          isKilled = by === "kill"
          yield* Effect.forEach(hosts, (host) => pull(host), { discard: true })
          yield* Fiber.interrupt(first)
          yield* Effect.sleep(Math.max(0, again - now()))
          yield* Effect.forEach(hosts, (host) => plug(host), { discard: true })
          isKilled = false
          tell(Output.cases.Started.make({ at: now() }))
          return yield* running(own, consoleOf("program"))
        })
        if (caller === undefined) {
          return yield* (stop === undefined ? running(own, consoleOf("program")) : twice(stop))
        }
        const listens = yield* Deferred.make<void>()
        const server = yield* Effect.forkChild(
          running(
            own,
            consoleOf("program", () => Deferred.doneUnsafe(listens, Effect.void))
          )
        )
        yield* Effect.raceAll([Deferred.await(listens), Effect.sleep("250 millis"), Fiber.join(server)])
        // Its caller only hears that it is gone, so it says itself what it failed with.
        const failed = Effect.filterOrElse(
          Fiber.join(server),
          (end) => Exit.isFailure(end),
          () => Effect.never
        )
        return yield* Effect.raceFirst(failed, running(caller, consoleOf("caller")))
      })
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each run has a network, servers and files of its own
      const exit = yield* isolated(Effect.provide(all, machine))
      // Node's `runMain` has nothing to say of a program that was stopped, either.
      if (Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)) {
        print(problemOf(exit.cause), { isError: true })
      }
      tell(Output.cases.Ended.make({ at: now() }))
      Queue.endUnsafe(queue)
    })
  )

/** What went wrong, without where: a reader knows none of the files in a stack. */
const problemOf = (cause: Cause.Cause<unknown>): string =>
  Array.join(
    Array.map(Cause.prettyErrors(cause), ({ message, name }) => `${name}: ${message}`),
    "\n"
  )
