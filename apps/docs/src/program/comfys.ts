/** The ComfyUIs that a program in the page can call. They run from the start, and each can end and come back as new. */
import { Array, Context, Effect, Exit, HashMap, Layer, Option, Ref, Scope } from "effect"
import * as Net from "../lab/Network.ts"
import * as Comfy from "./comfy.ts"

// As many as any program here talks to: one on its own machine, and two on others.
const machines = ["127.0.0.1", "gpu-0", "gpu-1"]
const port = 8188
const hostOf = (machine: string): string => `${machine}:${port}`

export const hosts = Array.map(machines, (machine) => hostOf(machine))

export class Comfys extends Context.Service<
  Comfys,
  {
    /** It ends as in a crash, with its queue and its history. */
    readonly stop: (host: string) => Effect.Effect<void>
    readonly start: (host: string) => Effect.Effect<void>
  }
>()("docs/program/Comfys") {}

const serverOf = (machine: string) =>
  Comfy.layerAt(new URL(`http://${hostOf(machine)}`)).pipe(Layer.provide(Net.layerServer(port, machine)))

export const layer = Layer.effect(
  Comfys,
  Effect.gen(function* () {
    const all = yield* Effect.scope
    const context = yield* Effect.context<Layer.Services<ReturnType<typeof serverOf>>>()
    const running = yield* Ref.make(HashMap.empty<string, Scope.Closeable>())
    const start = Effect.fnUntraced(function* (machine: string) {
      const own = yield* Scope.fork(all)
      yield* Ref.update(running, (each) => HashMap.set(each, hostOf(machine), own))
      yield* Layer.buildWithScope(serverOf(machine), own)
    })
    yield* Effect.forEach(machines, (machine) => start(machine), { concurrency: machines.length })
    return Comfys.of({
      stop: (host) =>
        Effect.flatMap(Ref.get(running), (each) =>
          Option.match(HashMap.get(each, host), {
            onNone: () => Effect.void,
            onSome: (own) => Scope.close(own, Exit.void)
          })
        ),
      start: (host) =>
        Option.match(
          Array.findFirst(machines, (machine) => hostOf(machine) === host),
          { onNone: () => Effect.void, onSome: (machine) => Effect.provideContext(start(machine), context) }
        )
    })
  })
)
