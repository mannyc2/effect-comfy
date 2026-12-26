/** A node runs once for each call it is in, whatever ComfyUI's cache has and whatever the connection does. */
import { assert, describe, it } from "@effect/vitest"
import { Effect, Fiber, Latch, MutableRef, Predicate, Queue, String } from "effect"
import { TestClock } from "effect/testing"
import { ComfySchema } from "../../src/index.ts"
import { type NodeSession, SessionError } from "../../src/session/index.ts"
import { answers, answersAfter, first, lost, only, passes, passesAfter, refused, type Router } from "../network.ts"
import { type FakeBridge, heldCount, inTime, openSession } from "./FakeBridge.ts"
import { Add, Count, Loader, Paint, Sample, Save, saved, SaveOn } from "./nodes.ts"

type Session = NodeSession.NodeSession["Service"]
/** How a call that must fail does. */
const failureOf = <A, E>(call: Effect.Effect<A, E>) => Effect.orDie(Effect.flip(call))

type Runs = Readonly<Record<string, number>>
type Failure = NodeSession.StepError | SessionError.UnexpectedValue

const notAsked = new SessionError.ValueNotHeld({ reason: "NotAsked" })

describe("a node", () => {
  it.effect.each<readonly [when: string, program: (session: Session) => Effect.Effect<unknown, Failure>, Runs]>([
    [
      "runs again when it is run again, though ComfyUI's cache has it",
      (session) => {
        const node = Count()
        return Effect.map(Effect.replicateEffect(session.run(node), 3), (found) =>
          assert.deepStrictEqual(found, [1, 2, 3])
        )
      },
      { Count: 3 }
    ],
    [
      "runs beside an equal one of the same step",
      (session) =>
        Effect.gen(function* () {
          const model = yield* session.run(Loader({ name: "a.safetensors" }).MODEL)
          yield* session.run({ first: Sample({ model }), second: Sample({ model }) })
          const found = yield* session.run({ first: Count(), second: Count() })
          assert.sameMembers([found.first, found.second], [1, 2])
        }),
      { Loader: 1, Sample: 2, Count: 2 }
    ],
    [
      "does not run again when what it gave is read",
      (session) =>
        Effect.gen(function* () {
          const count = Count()
          yield* session.run(count)
          assert.strictEqual(yield* session.run(Add({ a: count, b: 1 })), 2)
        }),
      { Count: 1, Add: 1 }
    ],
    [
      "does not run again for an output that was not asked for, until it is asked for itself",
      (session) =>
        Effect.gen(function* () {
          const loader = Loader({ name: "a.safetensors" })
          const clip = yield* session.run(loader.CLIP)
          const read = failureOf(session.run(Sample({ model: loader.MODEL })))
          assert.deepStrictEqual(yield* read, notAsked)
          yield* session.release(clip)
          assert.deepStrictEqual(yield* read, notAsked)
          yield* session.run({ model: loader.MODEL, latent: Sample({ model: loader.MODEL }) })
          yield* session.run(Sample({ model: loader.MODEL }))
        }),
      { Loader: 2, Sample: 2 }
    ],
    [
      "runs with each step that reads it when no step asked for it",
      (session) => {
        const part = Count()
        return Effect.map(Effect.replicateEffect(session.run(Add({ a: part })), 2), (found) =>
          assert.deepStrictEqual(found, [1, 2])
        )
      },
      { Count: 2, Add: 2 }
    ]
  ])("%s", ([_when, program, runs]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* program(session)
      assert.deepStrictEqual((yield* fake.state).runs, runs)
    })
  )
})

const collect = "/api/effect_comfy/steps/collect"

/** ComfyUI's history was cleared, or has had too many prompts since. */
const historyGone = only("/api/history", answers({}))

/** ComfyUI is still checking the first prompt as the client looks for it, so it shows it nowhere. */
const hidesTheFirst = (): Router => {
  const posts = MutableRef.make(0)
  return ({ path }) => {
    if (path === "/api/prompt") {
      return MutableRef.incrementAndGet(posts) === 1 ? lost : passes
    }
    if (MutableRef.get(posts) !== 1) {
      return passes
    }
    return path === "/api/queue"
      ? answers({ queue_running: [], queue_pending: [] })
      : historyGone({ method: "GET", path })
  }
}

describe("a step whose connection drops", () => {
  it.effect.each<readonly [when: string, routes: () => Router]>([
    ["as ComfyUI answers that it is queued", () => first("/api/prompt", lost)],
    ["so that it is sent twice", hidesTheFirst],
    ["as its results are asked for", () => first(collect, lost)],
    ["before its results are asked for", () => first(collect, refused)]
  ])("runs once, and gives what it ran: %s", ([_when, routes]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(routes())
      assert.strictEqual(yield* inTime(session.run(Count())), 1)
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )
})

/** Long enough for a session to give up a step, which it does in the background. */
const aMoment = Effect.repeat(TestClock.adjust("100 millis"), { times: 10 })

describe("a second call with the prompt id of a step", () => {
  it.effect("gives what the first one ran, though that never heard of it", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const node = Count()
      const isGone = MutableRef.make(false)
      yield* fake.reach(({ path }) => {
        if (MutableRef.get(isGone)) {
          return refused
        }
        MutableRef.set(isGone, path === "/api/prompt")
        return passes
      })
      const error = yield* inTime(Effect.flip(session.run(node, { promptId })))
      assert.isTrue(Predicate.isTagged(error, "ComfyRequestError"))
      yield* fake.reach(passes)
      const again = session.run(node, { promptId })
      assert.deepStrictEqual([yield* again, yield* again], [1, 1])
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )

  it.effect("gives it at once when ComfyUI's history no longer has the prompt", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const node = Count()
      const earlier = yield* session.hold(node, { promptId })
      yield* fake.reach(historyGone)
      // No time passes here, so nothing is asked again and again.
      assert.strictEqual(yield* session.run(node, { promptId }), 1)
      assert.strictEqual(yield* session.run(earlier), 1)
    })
  )

  it.effect.each<
    readonly [
      how: string,
      ask: (
        fake: FakeBridge["Service"],
        session: Session,
        promptId: ComfySchema.PromptId
      ) => Effect.Effect<unknown, Failure>
    ]
  >([
    [
      "is interrupted",
      Effect.fnUntraced(function* (fake, session, promptId) {
        const isAsking = yield* Latch.make()
        yield* fake.reach(only(collect, passesAfter(Effect.andThen(isAsking.open, Effect.never))))
        const asking = yield* Effect.forkChild(session.run(Paint(), { promptId }))
        yield* isAsking.await
        yield* Fiber.interrupt(asking)
      })
    ],
    [
      "asks for a report that ComfyUI no longer has",
      Effect.fnUntraced(function* (fake, session, promptId) {
        yield* fake.reach(historyGone)
        const error = yield* failureOf(session.report({ saved: SaveOn({ image: Paint() }) }, { promptId }))
        assert.isTrue(Predicate.isTagged(error, "PromptNotFound"))
      })
    ]
  ])("leaves the values of the first one when it %s", ([_how, ask]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const image = yield* session.run(Paint(), { promptId })
      yield* inTime(ask(fake, session, promptId))
      yield* fake.reach(passes)
      yield* aMoment
      assert.deepStrictEqual(yield* session.report({ saved: Save({ image }) }), { saved })
    })
  )

  it.effect("leaves the step to a first one that still waits for it", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const asking = yield* Queue.unbounded<void>()
      const goesOn = yield* Latch.make()
      yield* fake.reach(only(collect, passesAfter(Effect.andThen(Queue.offer(asking, undefined), goesOn.await))))
      const run = session.run(Count(), { promptId })
      const waiting = yield* Effect.forkChild(run)
      yield* Queue.take(asking)
      const second = yield* Effect.forkChild(run)
      yield* Queue.take(asking)
      yield* Fiber.interrupt(second)
      yield* aMoment
      yield* goesOn.open
      assert.strictEqual(yield* Fiber.join(waiting), 1)
    })
  )

  it.effect("fails when the first one was interrupted, and runs nothing", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      yield* fake.reach(only("/api/prompt", answersAfter(Effect.never)))
      const running = yield* Effect.forkChild(session.run(Count(), { promptId }))
      yield* fake.until((state) => heldCount(state) === 1)
      yield* Fiber.interrupt(running)
      yield* fake.until((state) => heldCount(state) === 0)
      yield* fake.reach(historyGone)
      const error = yield* Effect.flip(session.run(Count(), { promptId }))
      assert.deepStrictEqual(error, new SessionError.PromptIdUsed({ promptId }))
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )

  it.effect("fails when the first one was another session's", () =>
    Effect.gen(function* () {
      const { another, fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      yield* (yield* another()).run(Count(), { promptId })
      const error = yield* Effect.flip(session.run(Count(), { promptId }))
      assert.deepStrictEqual(error, new SessionError.PromptIdUsed({ promptId }))
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )
})

/** The connection drops as the step is queued, and ComfyUI's history does not have it afterwards. */
const losesTheRun = (): Router => {
  const losesTheAnswer = first("/api/prompt", lost)
  return (request) => (String.startsWith(request.path, "/api/history") ? historyGone(request) : losesTheAnswer(request))
}

describe("a step that ComfyUI's history loses as it ends", () => {
  it.effect("gives its values, which the add-on has", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(losesTheRun())
      assert.strictEqual(yield* inTime(session.run(Count())), 1)
    })
  )

  it.effect.each<readonly [what: string, ask: (session: Session) => Effect.Effect<unknown, Failure>]>([
    ["what its nodes report", (session) => session.report({ saved: Save({ image: Paint() }) })],
    [
      "whether a node without outputs ran",
      (session) => session.run({ image: Paint(), saved: Save({ image: Paint() }) })
    ]
  ])("fails when only the history could say %s", ([_what, ask]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(losesTheRun())
      const error = yield* inTime(failureOf(ask(session)))
      assert.isTrue(Predicate.isTagged(error, "PromptNotFound"))
      yield* fake.until((state) => heldCount(state) === 0)
    })
  )
})
