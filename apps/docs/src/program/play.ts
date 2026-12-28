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
  Equal,
  Exit,
  Fiber,
  HashMap,
  Layer,
  Option,
  Predicate,
  Queue,
  Record,
  Ref,
  Schema,
  Sink,
  Stdio,
  Stream,
  String,
  Terminal
} from "effect"
import { ChildProcessSpawner } from "effect/process"
import type { ApiWorkflow } from "effect-comfy/workflow"
import type { DidNotLoad } from "../app/chunk.ts"
import * as Net from "../lab/Network.ts"
import { Visitor } from "./browser.ts"
import * as Calls from "./calls.ts"
import * as Comfy from "./comfy.ts"
import * as Comfys from "./comfys.ts"
import { Disk } from "./files.ts"
import { type Away, lineMark, type Set, type Stop, type Visit } from "./forPage.ts"
import { inspect } from "./inspect.ts"
import { Output, type Seen } from "./Output.ts"
import * as Pipes from "./pipes.ts"
import { plain } from "./plain.ts"
import { layerRun } from "./server.ts"

/** The files of the site by their addresses, from which a program and its ComfyUI have theirs. */
export class Site extends Context.Service<
  Site,
  { readonly bytes: (address: string) => Effect.Effect<Uint8Array, DidNotLoad> }
>()("docs/program/Site") {}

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
  /** What its file is called, for another program to start it by. */
  readonly file?: string
}

/** The program of a module, with its values as they are unless `set` has others. */
export const partOf = ({ make }: Module, env: Part["env"], set: Set = (_, value) => value): Part => ({
  // oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- it is up to a program what it fails with
  main: Effect.exit(Effect.suspend(() => make(set))),
  env
})

/** A program, and what it finds when it starts. */
export interface Start extends Part {
  /** What runs while it does, from before it starts. */
  readonly beside: ReadonlyArray<Part>
  /** What calls it, for a server: it starts once that one listens, and when it has done, both have. */
  readonly caller?: Part | undefined
  /** Its files, each with its address on the site. */
  readonly files: ReadonlyArray<readonly [path: string, address: string]>
  readonly away?: ReadonlyArray<Away>
  /** What someone does in the web page, if one of these is the script of one, and what they press besides. */
  readonly visit?: Visit | undefined
  readonly presses?: Stream.Stream<string>
  /** Left out for one that nobody stops. One with a caller can't be. */
  readonly stop?: Stop | undefined
  /** Whether to tell what it asks of a ComfyUI, and what it hears back. */
  readonly hasTalk?: boolean
  /** Hears of the workflows that it has a ComfyUI run. */
  readonly onTaken?: (workflow: ApiWorkflow.ApiWorkflow) => void
  /** Hears what it failed with, if it does. */
  readonly onFailed?: (problem: string) => void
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

/** One that others can start by its name, and so talk to over its standard input and output. */
interface Startable {
  readonly part: Part
  readonly pipe: Pipes.Pipe
}
const startable = (part: Part) => Effect.map(Pipes.make, (pipe): Startable => ({ part, pipe }))
/** One that serves over its standard input stops itself when that ends, so it is interrupted without an end of its own. */
const endOf = (exit: Exit.Exit<End>): End => (Exit.isSuccess(exit) ? exit.value : exit)
const runningPiped = ({ part, pipe }: Startable, says: Console.Console): Effect.Effect<End> =>
  running(part, says).pipe(
    Effect.provideService(Stdio.Stdio, pipe.stdio),
    Effect.onExit((exit) => pipe.end(endOf(exit)))
  )

const nobody: Visit = { words: "", pause: 0, presses: [] }

export const play = ({
  away = [],
  beside,
  caller,
  env,
  file,
  files,
  hasTalk = false,
  main,
  onFailed,
  onTaken,
  presses = Stream.empty,
  stop,
  visit = nobody
}: Start) =>
  Stream.callback<Output, DidNotLoad, Site>((queue) =>
    Effect.gen(function* () {
      const shelf = yield* Site
      const clock = yield* Clock.Clock
      const console = yield* Console.Console
      let start = clock.currentTimeMillisUnsafe()
      const now = () => clock.currentTimeMillisUnsafe() - start
      const tell = (output: Output) => void Queue.offerUnsafe(queue, output)
      // A real one that is killed has no time to say or ask anything more. This one has, while it ends.
      let isKilled = false
      const print = (
        text: string,
        by: { readonly isError?: boolean; readonly line?: number | undefined; readonly isCaller?: boolean } = {}
      ) =>
        isKilled
          ? undefined
          : tell(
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
      const lacking = yield* Deferred.make<never, DidNotLoad>()
      const bytes = (address: string) =>
        shelf.bytes(address).pipe(
          Effect.tap((each) => Effect.sync(() => void (served = HashMap.set(served, address, each)))),
          // It is the page that has no such file, and not ComfyUI. So the program hears nothing of it, and is stopped.
          Effect.catch((error) => Effect.andThen(Deferred.fail(lacking, error), Effect.never))
        )
      const hrefOf = (written: Uint8Array) =>
        Option.map(
          HashMap.findFirst(served, (each, href) => endsWithPicture(href) && isSame(each, written)),
          ([href]) => href
        )
      let looks: ReadonlyArray<Seen> = []
      const visitor = Visitor.of({
        visit,
        presses,
        hrefOf,
        onSee: (page) =>
          Effect.sync(() => {
            if (!Equal.equals(page, looks)) {
              looks = page
              tell(Output.cases.Shown.make({ at: now(), page }))
            }
          })
      })
      const given = yield* Effect.forEach(files, ([path, address]) =>
        Effect.map(shelf.bytes(address), (each) => [path, each] as const)
      )
      const diskOf = Effect.fnUntraced(function* (who: "program" | "caller") {
        return Disk.of({
          files: yield* Ref.make(HashMap.fromIterable(given)),
          onWrite: ({ bytes: written, line, path }) =>
            Effect.sync(() => {
              const href = hrefOf(written)
              tell(
                Output.cases.Saved.make({
                  at: now(),
                  path,
                  ...(who === "program" && line !== undefined && { line }),
                  ...(Option.isSome(href) && { href: href.value }),
                  ...(!endsWithPicture(path) && { text: decoder.decode(written) })
                })
              )
            })
        })
      })
      const own = yield* startable({ main, env, ...(file !== undefined && { file }) })
      const others = yield* Effect.forEach(beside, (part) => startable(part))
      // One that has a caller is there for it to start. The one that a reader starts isn't.
      const startables = caller === undefined ? others : [...others, own]
      const machine = Layer.mergeAll(
        Comfys.layer.pipe(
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
        Layer.effect(Disk, diskOf("program")),
        Layer.succeed(Visitor, visitor),
        layerRun,
        Layer.succeed(
          Stdio.Stdio,
          Stdio.make({
            args: Effect.succeed([]),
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
          ChildProcessSpawner.make((command) =>
            Option.match(
              Array.findFirst(startables, ({ part }) => part.file !== undefined && Pipes.runs(command, part.file)),
              {
                onNone: () => Effect.die(new Error("A page starts no program but those beside this one")),
                onSome: (started) => Effect.succeed(started.pipe.handle)
              }
            )
          )
        )
      )
      const listening = yield* Deferred.make<void>()
      const startOthers = Effect.forEach(
        others,
        (each) =>
          Effect.forkChild(
            runningPiped(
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
        yield* startOthers
        if (beside.length > 0) {
          yield* Effect.race(Deferred.await(listening), Effect.sleep("250 millis"))
        }
        const { plug, pull, traffic } = yield* Net.Network
        const comfys = yield* Comfys.Comfys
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
                tell(Output.cases.Cut.make({ at: now(), server: host, ...(restarts && { restarts: true as const }) }))
              }
              yield* restarts ? comfys.stop(host) : Effect.void
              if (Option.isSome(to)) {
                yield* Effect.sleep(to.value - from)
                yield* plug(host)
                tell(Output.cases.Joined.make({ at: now(), server: host }))
                // It calls itself as it starts, so the way to it has to be there.
                yield* restarts ? comfys.start(host) : Effect.void
              }
            }).pipe(Effect.forkChild),
          { discard: true }
        )
        /** Until someone stops it, and then from its start again. It finds the files that it wrote. */
        const twice = Effect.fnUntraced(function* ({ again, at, by }: Stop) {
          const first = yield* Effect.forkChild(running(own.part, consoleOf("program")))
          const early = yield* Effect.timeoutOption(Fiber.join(first), at)
          if (Option.isSome(early)) {
            return early.value
          }
          tell(Output.cases.Stopped.make({ at: now(), by }))
          // Nor does ComfyUI hear that a killed one is gone, or what it had still wanted.
          const unheard = by === "kill" ? Comfys.hosts : []
          isKilled = by === "kill"
          yield* Effect.forEach(unheard, (host) => pull(host), { discard: true })
          yield* Fiber.interrupt(first)
          yield* Effect.sleep(Math.max(0, again - now()))
          yield* Effect.forEach(unheard, (host) => plug(host), { discard: true })
          isKilled = false
          tell(Output.cases.Started.make({ at: now() }))
          return yield* running(own.part, consoleOf("program"))
        })
        if (caller === undefined) {
          return yield* stop === undefined ? running(own.part, consoleOf("program")) : twice(stop)
        }
        const listens = yield* Deferred.make<void>()
        const server = yield* Effect.forkChild(
          runningPiped(
            own,
            consoleOf("program", () => Deferred.doneUnsafe(listens, Effect.void))
          )
        )
        yield* Effect.raceAll([Deferred.await(listens), Effect.sleep("250 millis"), Fiber.await(server)])
        // Its caller only hears that it is gone, so it says itself what it failed with.
        const failed = Effect.filterOrElse(
          Effect.map(Fiber.await(server), (exit) => endOf(exit)),
          (end) => Exit.isFailure(end) && !Cause.hasInterruptsOnly(end.cause),
          () => Effect.never
        )
        const calling = Effect.provideService(running(caller, consoleOf("caller")), Disk, yield* diskOf("caller"))
        return yield* Effect.raceFirst(failed, calling)
      })
      // oxlint-disable-next-line effecttsgo/strict-effect-provide -- each run has a network, servers and files of its own
      const exit = yield* Effect.raceFirst(isolated(Effect.provide(all, machine)), Deferred.await(lacking))
      // Node's `runMain` has nothing to say of a program that was stopped, either.
      const isFailed = Exit.isFailure(exit) && !Cause.hasInterruptsOnly(exit.cause)
      if (isFailed) {
        const problem = problemOf(exit.cause)
        print(problem, { isError: true })
        onFailed?.(problem)
      }
      tell(Output.cases.Ended.make({ at: now(), ...(isFailed && { how: "failed" }) }))
      Queue.endUnsafe(queue)
    })
  )

/** What went wrong, without where: a reader knows none of the files in a stack. */
const problemOf = (cause: Cause.Cause<unknown>): string =>
  Array.join(
    Array.map(Cause.prettyErrors(cause), ({ message, name }) => `${name}: ${message}`),
    "\n"
  )
