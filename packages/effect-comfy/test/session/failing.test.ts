/** What is left when a step fails, and what a session says of values and steps it does not have. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Exit, Fiber, Latch, Predicate, Schema, Scope, Stream } from "effect"
import { HttpClientResponse } from "effect/http"
import { Graph } from "../../src/graph/index.ts"
import { type NodeSession, SessionError } from "../../src/session/index.ts"
import { only, passesAfter, type Route } from "../network.ts"
import { type FakeBridge, heldCount, openSession } from "./FakeBridge.ts"
import { Add, Count, Fail, Odd, Paint, Save } from "./nodes.ts"

type Session = NodeSession.NodeSession["Service"]
type Failure = NodeSession.StepError | SessionError.NotAPicture | SessionError.UnexpectedValue

const decodeJson = HttpClientResponse.schemaBodyJson(Schema.Record(Schema.String, Schema.Unknown))

describe("a step that fails", () => {
  it.effect("leaves the values of earlier ones, and nothing of its own", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const earlier = yield* session.hold(Count())
      const error = yield* Effect.flip(session.run({ other: Count(), failed: Fail({ after: earlier }) }))
      assert.deepStrictEqual([error.name, error.message], ["RunFailed", "No such sampler"])
      yield* fake.until((state) => heldCount(state) === 1)
      assert.strictEqual(yield* session.run(earlier), 1)
    })
  )

  it.effect("is cancelled when ComfyUI queued it without one of its nodes", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const nodeErrors = { "2": { errors: [], dependent_outputs: ["2"], class_type: "Save" } }
      const withoutSave: Route = {
        isCut: false,
        answer: (request, passed) =>
          Effect.gen(function* () {
            const queued = yield* Effect.orDie(decodeJson(yield* passed))
            return HttpClientResponse.fromWeb(request, Response.json({ ...queued, node_errors: nodeErrors }))
          })
      }
      yield* fake.reach(only("/api/prompt", withoutSave))
      const error = yield* Effect.flip(session.run(Count()))
      assert.isTrue(
        Predicate.isTagged(error, "PromptValidationError") && error.errorType === "prompt_outputs_failed_validation"
      )
      yield* fake.until((state) => state.workflows.length === 1 && heldCount(state) === 0)
    })
  )
})

/** Values that a session cannot use, and why. */
const strangers = ({ another, session }: Effect.Success<ReturnType<typeof openSession>>) =>
  Effect.gen(function* () {
    const released = yield* session.hold(Count())
    yield* session.release(released)
    const { result } = Graph.buildWith((graph) => graph.add(Count, {}))
    return [
      ["Released", released],
      ["Released", yield* session.hold(Odd({ gives: "nothing" }))],
      ["OtherSession", yield* (yield* another()).hold(Count())],
      ["OtherWorkflow", result]
    ] as const
  })

describe("a value that the session does not hold", () => {
  it.effect("is refused with the reason, before anything is queued", () =>
    Effect.gen(function* () {
      const opened = yield* openSession()
      const { fake, session } = opened
      const values = yield* strangers(opened)
      const before = (yield* fake.state).workflows.length
      const errors = yield* Effect.forEach(values, ([, a]) => Effect.flip(session.run(Add({ a }))))
      assert.deepStrictEqual(
        errors,
        Array.map(values, ([reason]) => new SessionError.ValueNotHeld({ reason }))
      )
      assert.strictEqual((yield* fake.state).workflows.length, before)
    })
  )

  it.effect("can be neither looked at nor released when it is another session's, which keeps it", () =>
    Effect.gen(function* () {
      const { another, session } = yield* openSession()
      const other = yield* another()
      const theirs = yield* other.run(Paint())
      const errors = yield* Effect.all([
        Effect.flip(session.inspect(theirs)),
        Effect.flip(Stream.runDrain(session.pictures(theirs))),
        Effect.flip(session.release(theirs))
      ])
      const refused = new SessionError.ValueNotHeld({ reason: "OtherSession" })
      assert.deepStrictEqual(errors, [refused, refused, refused])
      assert.strictEqual((yield* Stream.runCollect(other.pictures(theirs))).length, 1)
    })
  )

  it.effect("fails the step that was waiting to read it", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const held = yield* session.hold(Count())
      const latch = yield* Latch.make()
      yield* fake.reach(only("/api/prompt", passesAfter(latch.await)))
      const waiting = yield* Effect.forkChild(Effect.flip(session.run(Add({ a: held }))))
      yield* Effect.yieldNow
      yield* session.release(held)
      yield* latch.open
      assert.deepStrictEqual(yield* Fiber.join(waiting), new SessionError.ValueNotHeld({ reason: "Released" }))
    })
  )
})

/** Every call of a session. */
const calls: ReadonlyArray<
  readonly [name: string, call: (session: Session, held: NodeSession.Held<"IMAGE">) => Effect.Effect<unknown, Failure>]
> = [
  ["run", (session) => session.run(Count())],
  ["run, of what reads a held value", (session, image) => session.run(Save({ image }))],
  ["hold", (session) => session.hold(Count())],
  ["report", (session, image) => session.report({ saved: Save({ image }) })],
  ["inspect", (session, image) => session.inspect(image)],
  ["pictures", (session, image) => Stream.runDrain(session.pictures(image))],
  ["give", (session) => session.give("IMAGE", new Uint8Array([0x89]))],
  ["release", (session, image) => session.release(image)]
]

describe("a session that is over", () => {
  it.effect.each<
    readonly [how: string, end: (scope: Scope.Closeable, fake: FakeBridge["Service"]) => Effect.Effect<void>]
  >([
    ["ComfyUI restarted", (_, fake) => fake.restart],
    ["its scope closed", (scope) => Scope.close(scope, Exit.void)]
  ])("says so in every call, and runs nothing, after %s", ([_how, end]) =>
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const { fake, session } = yield* Scope.provide(openSession(), scope)
      const image = yield* session.run(Paint())
      yield* end(scope, fake)
      const failed = yield* Effect.forEach(calls, ([name, call]) =>
        Effect.map(Effect.exit(call(session, image)), (exit) => [name, exit] as const)
      )
      assert.deepStrictEqual(
        failed,
        Array.map(calls, ([name]) => [name, Exit.fail(new SessionError.SessionEnded({}))] as const)
      )
      assert.deepStrictEqual((yield* fake.state).runs, { Paint: 1 })
    })
  )
})
