/**
 * What `@effect/platform-node` and `node:http` are for a program that runs in
 * the page: its network is the page's own, its files are kept in memory, and
 * `runMain` leaves the program to whoever runs it. Only code from
 * `samples/programs` gets this in place of the real ones, once the compiler has
 * checked it against those. What a terminal gives a program, `play` provides.
 */
import { Context, Effect, Fiber, Layer, ManagedRuntime, Option, Record, Scope } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Net from "../lab/Network.ts"
import { layerFiles } from "./files.ts"

/** What others call the machine that a program runs on. */
const machine = "studio"

export const NodeRuntime = { runMain: <A, E, R>(program: Effect.Effect<A, E, R>) => program }
export const NodeServices = { layer: layerFiles }
export const NodeFileSystem = { layer: layerFiles }
export const NodeSocket = { layerWebSocketConstructor: Net.layerSockets }
export const NodeHttpServer = {
  layer: (_: unknown, { host, port }: { readonly port: number; readonly host?: string }) =>
    Net.layerServer(port, host === "0.0.0.0" ? machine : undefined)
}
/** The page's network has its own way to listen. */
export const createServer = (): undefined => undefined

/** One run of a program, for what its files keep while they are loaded. */
class Run extends Context.Service<Run, { readonly atEnd: (end: Effect.Effect<void>) => Effect.Effect<void> }>()(
  "docs/program/Run"
) {}

export const layerRun = Layer.effect(
  Run,
  Effect.map(Effect.scope, (scope) => ({ atEnd: (end) => Scope.addFinalizer(scope, end) }))
)

/**
 * `ManagedRuntime.make`. A file that keeps one is loaded once, and each run has
 * a network of its own, so each run gets a runtime of its own too. It is that
 * of the fiber that calls `runPromise`: a function that a server calls has to
 * do so at once, before it waits for anything.
 */
export const managed = <R, E>(layer: Layer.Layer<R, E, Net.Wires>) => {
  const made = new WeakMap<Run["Service"], ManagedRuntime.ManagedRuntime<R, E>>()
  return {
    runPromise: <A, F>(effect: Effect.Effect<A, F, R>, options?: Effect.RunOptions): Promise<A> => {
      const context = Fiber.getCurrent()?.context ?? Context.empty()
      const started = Effect.gen(function* () {
        const { run, wires } = Option.getOrThrowWith(
          Option.all({ run: Context.getOption(context, Run), wires: Context.getOption(context, Net.Wires) }),
          () => new Error("Call `runtime.runPromise` before the function waits for anything")
        )
        const before = made.get(run)
        if (before !== undefined) {
          return before
        }
        // It builds its layer in a fiber of its own, which has none of what this one has, not its clock either.
        const own = Layer.succeedContext(Context.add(context, Net.Wires, wires))
        const runtime = ManagedRuntime.make(Layer.provide(layer, own))
        made.set(run, runtime)
        yield* run.atEnd(runtime.disposeEffect)
        return runtime
      })
      const inside = Effect.flatMap(started, (runtime) =>
        Effect.flatMap(runtime.contextEffect, (services) => Effect.provideContext(effect, services))
      )
      return Effect.runPromiseWith(context)(inside, options)
    }
  }
}

/** Where a web framework listens while someone works on their site. */
export const site = { host: "localhost", port: 3000 }

type Handler = (request: Request) => Promise<Response>

/** A web framework, as far as a route can tell: it gives each request to the function for its method. */
export const serve = (address: HttpRouter.PathInput, handlers: Readonly<Record<string, Handler>>) => {
  const answer = Effect.flatMap(HttpServerRequest.HttpServerRequest, ({ method }) =>
    Option.match(Record.get(handlers, method), {
      onNone: () => Effect.succeed(HttpServerResponse.empty({ status: 405 })),
      onSome: (handler) => HttpEffect.fromWebHandler(handler)
    })
  )
  return HttpRouter.serve(HttpRouter.add("*", address, answer), { disableLogger: true, disableListenLog: true }).pipe(
    Layer.provide(Net.layerServer(site.port, site.host)),
    Layer.launch
  )
}
