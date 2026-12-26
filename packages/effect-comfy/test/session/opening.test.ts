/** How a session opens, stays open and closes. */
import { assert, describe, it } from "@effect/vitest"
import { Cause, Context, Duration, Effect, Exit, Fiber, Formatter, Layer, Ref, Tracer } from "effect"
import type { ComfyConnection } from "../../src/index.ts"
import { NodeSession } from "../../src/session/index.ts"
import { answers, first, only, proxyError, refused, type Route, type Router, silent } from "../network.ts"
import { FakeBridge, heldCount, inTime, layer, openSession } from "./FakeBridge.ts"
import { Count, Paint, Save, saved } from "./nodes.ts"

const opening = (route: Route): Router => only("/api/effect_comfy/sessions/open", route)

/** What the add-on answers when it speaks another protocol. */
const speaks = (protocol: number) =>
  answers({ error: { type: "wrong_protocol", message: "", version: "9.9.9", protocol } }, 409)

describe("opening a session", () => {
  it.effect.each<readonly [when: string, routes: Router, error: string, says: string]>([
    ["has no add-on", opening(proxyError(404)), "BridgeMissing", "effect-comfy-bridge"],
    ["has no such route to post to", opening(proxyError(405)), "BridgeMissing", "effect-comfy-bridge"],
    ["has an older add-on", opening(speaks(0)), "BridgeMismatch", "custom_nodes"],
    ["has a newer add-on", opening(speaks(2)), "BridgeMismatch", "Install a newer effect-comfy"],
    [
      "has too many sessions",
      opening(answers({ error: { type: "too_many_sessions", message: "Too many sessions" } }, 503)),
      "ComfyRequestError",
      "Too many sessions"
    ],
    ["is not there", () => refused, "ComfyRequestError", ""],
    // Another server at this address, which has neither the add-on nor ComfyUI's own routes.
    [
      "is not a ComfyUI",
      ({ path }) => (path === "/api/system_stats" ? refused : proxyError(404)),
      "ComfyRequestError",
      ""
    ]
  ])("says what is wrong when ComfyUI %s", ([_when, routes, name, says]) =>
    Effect.gen(function* () {
      const context = yield* Layer.build(layer)
      yield* Context.get(context, FakeBridge).reach(routes)
      const error = yield* inTime(Effect.flip(Effect.provideContext(NodeSession.make(), context)))
      assert.strictEqual(error.name, name)
      assert.include(error.message, says)
    })
  )

  it.effect("takes no lease without an end", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(layer)
      const opened = yield* Effect.exit(Effect.provideContext(NodeSession.make({ lease: "Infinity" }), context))
      assert.isTrue(Exit.isFailure(opened) && Cause.hasDies(opened.cause))
      assert.include(Formatter.format(opened), "lease")
    })
  )

  it.effect("keeps the session's key out of every span", () =>
    Effect.gen(function* () {
      const seen: Array<readonly [key: string, value: unknown]> = []
      const tracer = Tracer.make({
        span: (options) => {
          const span = new Tracer.NativeSpan(options)
          const attribute = span.attribute.bind(span)
          span.attribute = (key, value) => {
            seen.push([key, value])
            attribute(key, value)
          }
          return span
        }
      })
      yield* Effect.gen(function* () {
        const { session } = yield* openSession()
        yield* session.run(Count())
      }).pipe(Effect.withTracer(tracer))
      const attributes = Formatter.format(seen)
      assert.include(attributes, "/api/effect_comfy/steps/collect")
      assert.notInclude(attributes, "key-1")
    })
  )
})

describe("an open session", () => {
  it.effect("tells ComfyUI three times in each lease that the program is there, though one is lost", () =>
    Effect.gen(function* () {
      const { fake } = yield* openSession({ lease: "90 seconds" })
      assert.deepStrictEqual((yield* fake.state).leases, [90])
      yield* fake.reach(first("/api/effect_comfy/sessions/renew", refused))
      const [took] = yield* inTime(Effect.timed(fake.until(({ renewals }) => renewals === 2)))
      assert.strictEqual(Math.floor(Duration.toSeconds(took)), 90)
    })
  )
})

/** A program that uses a session and then does `next`. */
const using = Effect.fnUntraced(
  function* <E>(fake: FakeBridge["Service"], next: Effect.Effect<void, E>) {
    const session = yield* NodeSession.make()
    yield* session.run(Paint())
    assert.strictEqual(heldCount(yield* fake.state), 1)
    yield* next
  },
  (program) => Effect.scoped(program)
)

describe("a session that closes", () => {
  it.effect.each<
    readonly [
      how: string,
      program: (fake: FakeBridge["Service"]) => Effect.Effect<unknown, never, ComfyConnection.ComfyConnection>
    ]
  >([
    ["is done", (fake) => Effect.orDie(using(fake, Effect.void))],
    ["fails", (fake) => Effect.exit(using(fake, Effect.fail("over")))],
    [
      "is interrupted",
      (fake) =>
        Effect.gen(function* () {
          const running = yield* Effect.forkChild(using(fake, Effect.never))
          yield* fake.until((state) => heldCount(state) === 1)
          yield* Fiber.interrupt(running)
        })
    ]
  ])("lets go of everything when the program %s", ([_how, program]) =>
    Effect.gen(function* () {
      const context = yield* Layer.build(layer)
      const fake = Context.get(context, FakeBridge)
      yield* Effect.provideContext(program(fake), context)
      const { runs, sessions } = yield* fake.state
      assert.deepStrictEqual([runs, sessions], [{ Paint: 1 }, {}])
    })
  )

  it.effect("still answers what the scope does as it closes, before it", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(layer)
      const reports = yield* Ref.make<unknown>(undefined)
      yield* Effect.gen(function* () {
        const session = yield* NodeSession.make()
        const image = yield* session.run(Paint())
        yield* Effect.addFinalizer(() =>
          Effect.flatMap(Effect.exit(session.report({ saved: Save({ image }) })), (exit) => Ref.set(reports, exit))
        )
      }).pipe(Effect.scoped, Effect.provideContext(context))
      assert.deepStrictEqual(yield* Ref.get(reports), Exit.succeed({ saved }))
    })
  )

  it.effect("does not wait for a ComfyUI that does not answer", () =>
    Effect.gen(function* () {
      const context = yield* Layer.build(layer)
      const fake = Context.get(context, FakeBridge)
      const program = Effect.provideContext(using(fake, fake.reach(silent)), context)
      const [took] = yield* inTime(Effect.timed(program))
      assert.isBelow(Duration.toSeconds(took), 11)
    })
  )
})
