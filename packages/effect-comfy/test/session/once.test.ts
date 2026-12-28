/** A node runs once for each call it is in, whatever ComfyUI's cache has and whatever the connection does. */
import { assert, describe, it } from "@effect/vitest"
import { Duration, Effect, Fiber, Latch, MutableRef, Predicate, Queue, String } from "effect"
import { TestClock } from "effect/testing"
import { ComfySchema } from "../../src/index.ts"
import { type NodeSession, SessionError } from "../../src/session/index.ts"
import {
  answers,
  answersAfter,
  first,
  inTime,
  lost,
  only,
  passes,
  passesAfter,
  proxyError,
  refused,
  type Router
} from "../network.ts"
import { type FakeBridge, hasFinished, heldCount, openSession } from "./FakeBridge.ts"
import { Add, Count, Fail, Loader, Paint, Sample, Save, saved, SaveOn, Wait } from "./nodes.ts"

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
      "does not run again to be read in a step that asks for what it gave",
      (session) =>
        Effect.gen(function* () {
          const count = Count()
          const again = yield* session.hold(count)
          assert.deepStrictEqual(yield* session.run({ again, sum: Add({ a: count, b: 1 }) }), { again: 1, sum: 2 })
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

/**
 * ComfyUI is still checking the first prompt as the client looks for it, so it
 * shows it nowhere, nor the next `looks` times after the second one was sent.
 */
const hidesTheFirst = (looks = 0): Router => {
  const posts = MutableRef.make(0)
  const later = MutableRef.make(looks)
  return (request) => {
    if (request.path === "/api/prompt") {
      return MutableRef.incrementAndGet(posts) === 1 ? lost : passes
    }
    const isHistory = String.startsWith(request.path, "/api/history")
    if (MutableRef.get(posts) > 1) {
      return isHistory && MutableRef.getAndDecrement(later) > 0 ? historyGone(request) : passes
    }
    return request.path === "/api/queue" ? answers({ queue_running: [], queue_pending: [] }) : historyGone(request)
  }
}

describe("a step whose connection drops", () => {
  it.effect.each<readonly [when: string, routes: () => Router]>([
    ["as ComfyUI answers that it is queued", () => first("/api/prompt", lost)],
    ["so that it is sent twice", () => hidesTheFirst()],
    ["as its results are asked for", () => first(collect, lost)],
    ["before its results are asked for", () => first(collect, refused)],
    ["to a proxy, which answers for it that there are no results yet", () => first(collect, proxyError(503))]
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

/** The connection is gone for good as soon as ComfyUI has the prompt. */
const goneOnceQueued = (): Router => {
  const isGone = MutableRef.make(false)
  return ({ path }) => {
    if (MutableRef.get(isGone)) {
      return refused
    }
    MutableRef.set(isGone, path === "/api/prompt")
    return passes
  }
}

describe("a step of which nothing was heard once it was queued", () => {
  it.effect("is let go of when it has no prompt id, as nobody can ask for it again", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(goneOnceQueued())
      yield* inTime(failureOf(session.run(Count())))
      yield* fake.reach(passes)
      yield* inTime(fake.until((state) => state.workflows.length === 1 && heldCount(state) === 0))
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )

  it.effect("is let go of once a second call for it is interrupted", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      yield* fake.reach(goneOnceQueued())
      yield* inTime(failureOf(session.run(Count(), { promptId })))
      const isAsking = yield* Latch.make()
      yield* fake.reach(only(collect, passesAfter(Effect.andThen(isAsking.open, Effect.never))))
      const second = yield* Effect.forkChild(session.run(Count(), { promptId }))
      yield* isAsking.await
      assert.strictEqual(heldCount(yield* fake.state), 1)
      yield* Fiber.interrupt(second)
      yield* fake.until((state) => heldCount(state) === 0)
    })
  )
})

describe("a step that is sent twice", () => {
  it.effect("reports once ComfyUI shows its end", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(hidesTheFirst(3))
      assert.deepStrictEqual(yield* inTime(session.report({ saved: Save({ image: Paint() }) })), { saved })
      assert.deepStrictEqual((yield* fake.state).runs, { Paint: 1, Save: 1 })
    })
  )

  it.effect("says at once how its nodes failed", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      yield* fake.reach(hidesTheFirst())
      const [took, error] = yield* inTime(Effect.timed(failureOf(session.run(Fail({ after: 1 })))))
      assert.isTrue(Predicate.isTagged(error, "RunFailed"))
      assert.isBelow(Duration.toSeconds(took), 5)
    })
  )
})

describe("a second call with the prompt id of a step", () => {
  it.effect("gives what the first one ran, though that never heard of it", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const node = Count()
      yield* fake.reach(goneOnceQueued())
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

  it.effect("waits for the step with the first one while it runs", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const run = session.run(Wait(), { promptId })
      const both = yield* Effect.forkChild(Effect.all([run, run], { concurrency: 2 }))
      yield* fake.until(({ runs }) => runs["Wait"] === 1)
      yield* aMoment
      yield* fake.gate.open
      assert.deepStrictEqual(yield* inTime(Fiber.join(both)), [1, 1])
      assert.deepStrictEqual((yield* fake.state).runs, { Wait: 1 })
    })
  )

  /** Two calls of one step that ran, both of which now ask for its results until `goesOn` opens. */
  const twoCalls = Effect.gen(function* () {
    const { fake, session } = yield* openSession()
    const promptId = yield* ComfySchema.randomPromptId
    const asking = yield* Queue.unbounded<void>()
    const goesOn = yield* Latch.make()
    yield* fake.reach(only(collect, passesAfter(Effect.andThen(Queue.offer(asking, undefined), goesOn.await))))
    const call = Effect.forkChild(session.run(Count(), { promptId }))
    const one = yield* Effect.tap(call, () => Queue.take(asking))
    const two = yield* Effect.tap(call, () => Queue.take(asking))
    return { fake, goesOn, one, two }
  })

  it.effect("fails when the first one's step is given up meanwhile", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      const isLettingGo = yield* Latch.make()
      const letsGo = yield* Latch.make()
      yield* fake.reach(({ path }) => {
        if (path === "/api/prompt") {
          return answersAfter(Effect.never)
        }
        return path === "/api/effect_comfy/values/release"
          ? passesAfter(Effect.andThen(isLettingGo.open, letsGo.await))
          : passes
      })
      const running = yield* Effect.forkChild(session.run(Count(), { promptId }))
      yield* fake.until((state) => hasFinished(state, promptId))
      yield* Fiber.interrupt(running)
      yield* isLettingGo.await
      const isGone = Effect.andThen(
        letsGo.open,
        fake.until((state) => heldCount(state) === 0)
      )
      yield* fake.reach(only(collect, answersAfter(isGone)))
      const error = yield* failureOf(inTime(session.run(Count(), { promptId })))
      assert.deepStrictEqual(error, new SessionError.PromptIdUsed({ promptId }))
    })
  )

  it.effect("leaves the step to a first one that still waits for it", () =>
    Effect.gen(function* () {
      const { goesOn, one, two } = yield* twoCalls
      yield* Fiber.interrupt(two)
      yield* aMoment
      yield* goesOn.open
      assert.strictEqual(yield* Fiber.join(one), 1)
    })
  )

  it.effect("lets go of the step as the last one that waits for it", () =>
    Effect.gen(function* () {
      const { fake, one, two } = yield* twoCalls
      yield* Fiber.interrupt(one)
      yield* Fiber.interrupt(two)
      yield* fake.until((state) => heldCount(state) === 0)
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )

  it.effect.each<readonly [history: string, routes: Router]>([
    ["has the prompt", () => passes],
    ["no longer has the prompt", historyGone]
  ])("fails when the first one was interrupted, and runs nothing: ComfyUI's history %s", ([_history, routes]) =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      yield* fake.reach(only("/api/prompt", answersAfter(Effect.never)))
      const running = yield* Effect.forkChild(session.run(Count(), { promptId }))
      yield* fake.until((state) => heldCount(state) === 1)
      yield* Fiber.interrupt(running)
      yield* fake.until((state) => heldCount(state) === 0)
      yield* fake.reach(routes)
      const error = yield* Effect.flip(inTime(session.run(Count(), { promptId })))
      assert.deepStrictEqual(error, new SessionError.PromptIdUsed({ promptId }))
      assert.deepStrictEqual((yield* fake.state).runs, { Count: 1 })
    })
  )

  it.effect.each<readonly [history: string, routes: Router]>([
    ["has the prompt", () => passes],
    ["no longer has the prompt", historyGone]
  ])("fails when the first one was another session's: ComfyUI's history %s", ([_history, routes]) =>
    Effect.gen(function* () {
      const { another, fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      yield* (yield* another()).run(Count(), { promptId })
      yield* fake.reach(routes)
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

describe("a step that ComfyUI loses", () => {
  it.effect("fails, as nobody knows whether it ran", () =>
    Effect.gen(function* () {
      const { fake, session } = yield* openSession()
      const promptId = yield* ComfySchema.randomPromptId
      // As when someone clears the queue, which tells nobody.
      yield* fake.reach(only("/api/prompt", answers({ prompt_id: promptId, number: 1, node_errors: {} })))
      const error = yield* inTime(failureOf(session.run(Count(), { promptId })))
      assert.isTrue(Predicate.isTagged(error, "PromptNotFound"))
    })
  )
})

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
