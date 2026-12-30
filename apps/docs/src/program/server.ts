/**
 * What a web framework is for a file with a function for each method, when that
 * file runs here: a site on the page's network that gives each request to the
 * function for it. Only code from `samples/programs` gets this.
 */
import { Context, Effect, Fiber, Layer, ManagedRuntime, Option, Record, Scope } from "effect"
import { HttpEffect, HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http"
import * as Net from "../lab/Network.ts"

/** Where a framework listens while someone works on their site. */
export const site = { host: "localhost", port: 3000 }

/** One run of a program, for what its files keep while they are loaded. */
class Run extends Context.Service<Run, { readonly atEnd: (end: Effect.Effect<void>) => Effect.Effect<void> }>()(
  "docs/program/Run"
) {}

export const layerRun = Layer.effect(
  Run,
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    return Run.of({ atEnd: (end) => Scope.addFinalizer(scope, end) })
  })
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
        const here = Option.all({ run: Context.getOption(context, Run), wires: Context.getOption(context, Net.Wires) })
        if (Option.isNone(here)) {
          return yield* Effect.die("Call `runtime.runPromise` before the function waits for anything")
        }
        const { run, wires } = here.value
        const before = made.get(run)
        if (before !== undefined) {
          return before
        }
        // It builds its layer in a fiber of its own, which has none of what this one has, not its clock either.
        const own = Layer.succeedContext(Context.add(context, Net.Wires, wires))
        // oxlint-disable-next-line effect/noManagedRuntimeInEffect -- a program calls this as `ManagedRuntime.make`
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

type Handler = (request: Request) => Promise<Response>

/** The site, with this one route. */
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
