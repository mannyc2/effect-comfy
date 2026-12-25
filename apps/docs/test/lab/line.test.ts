import { NodeFileSystem } from "@effect/platform-node"
import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option, Predicate, Random, Stream, String } from "effect"
import { Scene, Text } from "effect-diagram"
import * as FontFiles from "effect-diagram/FontFiles"
import { TestClock } from "effect/testing"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay, TestAnimationFrames, TestMediaQueries } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import { DidNotLoad } from "../../src/app/chunk.ts"
import * as Bench from "../../src/lab/bench.ts"
import { drawRecord } from "../../src/lab/line/draw.ts"
import * as Lab from "../../src/lab/line/lab.ts"
import { LineNoDeps } from "../../src/lab/line/Line.ts"
import { MoveCable, RunLine } from "../../src/lab/line/RunLine.ts"
import { Seen } from "../../src/lab/line/Seen.ts"
import { storyOf } from "../../src/lab/line/story.ts"
import { jsonOf } from "../../src/value/json.ts"
import { letRunsEnd } from "./clock.ts"

const { Answered, Asked, Began, Finished, Got, Knocked, Plugged, Pulled, Stepped, Took, Unanswered } = Seen.cases
const { guards } = Seen

const textsOf = (seen: ReadonlyArray<Seen>) => Array.map(storyOf(seen).rows, ({ text }) => text)

const begins = [Began.make({ at: 0, promptId: "abcdef" }), Asked.make({ at: 1, question: "find" })]
const stepAt = (at: number, step: number, isHeard: boolean) => Stepped.make({ at, step, of: 28, isHeard })

describe("the story of a run over the cable", () => {
  it("begins with the cable that was out before the program asked", () => {
    const seen = [
      Began.make({ at: 0, promptId: "abcdef" }),
      Pulled.make({ at: 0 }),
      Knocked.make({ at: 45 }),
      Knocked.make({ at: 545 }),
      Plugged.make({ at: 900 })
    ]
    assert.deepStrictEqual(textsOf(seen), ["The cable is out", "Are you there? 2 times", "Back in after 0.9 s"])
    assert.strictEqual(storyOf(seen).pulls, 1)
    assert.isFalse(storyOf(seen).isBack)
  })

  it("has what ComfyUI says while the cable is out as lost, until the program hears it again", () => {
    const seen = [
      ...begins,
      Answered.make({ at: 90, question: "find" }),
      Asked.make({ at: 91, question: "run" }),
      Took.make({ at: 136 }),
      Answered.make({ at: 181, question: "run" }),
      stepAt(900, 1, true),
      stepAt(1200, 2, true),
      Pulled.make({ at: 1300 }),
      stepAt(1500, 3, false),
      Plugged.make({ at: 1600 }),
      stepAt(1800, 4, false),
      Asked.make({ at: 1900, question: "find" }),
      Answered.make({ at: 1990, question: "find", place: "runs" }),
      stepAt(2100, 5, true)
    ]
    const { heard, rows, taken } = storyOf(seen)
    assert.deepStrictEqual(
      Array.map(rows, ({ isLost, text }) => [text, isLost]),
      [
        ["Do you have prompt abcd?", false],
        ["No", false],
        ["Run this as prompt abcd", false],
        ["Queued", false],
        ["Steps 1 to 2", false],
        ["The cable is out", false],
        ["Steps 3 to 4", true],
        ["Back in after 0.3 s", false],
        ["Do you have prompt abcd?", false],
        ["It runs", false],
        ["Step 5", false]
      ]
    )
    assert.deepStrictEqual([heard, taken], [5, 1])
  })
})

const Fonts = Text.layerTables.pipe(
  Layer.provide(FontFiles.layer({ Recursive: `${import.meta.dirname}/../../fonts/recursive.ttf` })),
  Layer.provide(NodeFileSystem.layer)
)

layer(Fonts)("the record of a run over the cable", (test) => {
  test.effect("draws a field for each time the cable was out, and the last one to the end", () =>
    Effect.gen(function* () {
      const { rows } = storyOf([
        ...begins,
        Pulled.make({ at: 100 }),
        Unanswered.make({ at: 100, question: "find" }),
        Plugged.make({ at: 900 }),
        Pulled.make({ at: 1000 }),
        Knocked.make({ at: 1500 })
      ])
      const { height, marks } = yield* drawRecord(rows, "wide")
      const fields = Array.filter(marks, ({ id }) => String.startsWith(id, "outages/"))
      const ends = Array.map(fields, (mark) => (Predicate.isTagged(mark, "Rect") ? [mark.y, mark.y + mark.height] : []))
      const [[firstFrom = 0, firstTo = 0] = [], [lastFrom = 0, lastTo = 0] = []] = ends
      assert.strictEqual(ends.length, 2)
      assert.isTrue(firstFrom < firstTo && firstTo < lastFrom && lastFrom < lastTo, jsonOf(ends))
      assert.strictEqual(lastTo, height - 14)
    })
  )
})

const drawings = { wide: Scene.empty(100, 10), narrow: Scene.empty(100, 10) }
/** The run of the site's build. */
const kept = [
  Began.make({ at: 0, promptId: "kept" }),
  Took.make({ at: 1 }),
  Stepped.make({ at: 2, step: 28, of: 28, isHeard: true }),
  Finished.make({ at: 3, isHeard: true }),
  Got.make({ at: 4, href: "/kept.webp" })
]

/** The figure on a lab. `log` has what was seen of its last run, once that has begun. */
const opened = Effect.fnUntraced(function* (lab: Bench.Lab<void, Seen, Bench.Failure>) {
  const log: Array<Seen> = [...kept]
  const { root, ...play } = yield* HtmlPlay.make(
    LineNoDeps.pipe(
      Component.provide(
        Layer.mergeAll(
          RunLine.toLayer(() =>
            Stream.map(lab.run(), (seen) => {
              log.splice(0, guards.Began(seen) ? log.length : 0)
              log.push(seen)
              return { seen, drawings }
            })
          ),
          MoveCable.toLayer(({ isIn }) => lab.move(0, isIn))
        )
      )
    ),
    { seen: kept, drawings }
  )
  yield* letRunsEnd
  const [program, comfy] = Array.map(["Your program", "ComfyUI"], (name) => () => {
    const said = Array.findFirst(root.all(Locator.className("lost-says")), (node) =>
      String.startsWith(Locator.textOf(node), name)
    )
    return Option.match(said, { onNone: () => "", onSome: (node) => String.slice(Locator.textOf(node), name.length) })
  })
  return {
    log,
    click: (name: string) => play.click(HtmlLocator.role("button", { name })),
    has: (name: string) => root.query(HtmlLocator.role("button", { name })) !== undefined,
    says: () => ({
      program: program?.(),
      comfy: comfy?.(),
      outcome: Locator.textOf(root.get(HtmlLocator.role("status")))
    })
  }
})
type Figure = Effect.Success<ReturnType<typeof opened>>

const lab = Bench.make<void, Seen>(Lab.make({ href: "/new.webp", bytes: Effect.succeed(new Uint8Array([1])) }))

const every = 50
const pass = (milliseconds: number) =>
  Effect.repeat(Effect.andThen(TestClock.adjust(every), TestHost.settle), { times: milliseconds / every - 1 })

/** Another run begins as soon as the last one is over. */
const start = Effect.fnUntraced(function* ({ click, has, log }: Figure) {
  const [last] = log
  yield* click(has("Run it") ? "Run it" : "Start over")
  for (let waited = 0; log[0] === last; waited += every) {
    assert.isTrue(waited < 1000, "The run doesn't begin.")
    yield* pass(every)
  }
})

const untilOver = Effect.fnUntraced(function* ({ has }: Figure) {
  for (let waited = 0; !has("Run it") && waited < 60_000; waited += 100) {
    yield* pass(100)
  }
})

const isTold = (seen: Seen): boolean => guards.Stepped(seen) || guards.Finished(seen)
const indexOf = (log: ReadonlyArray<Seen>, is: (seen: Seen) => boolean): number =>
  Option.getOrElse(
    Array.findFirstIndex(log, (seen) => is(seen)),
    () => log.length
  )

/** Whether what the figure says is so, by what was seen of the run and by what the test did with the cable. */
const check = ({ has, log, says }: Figure, { isIn, outs }: { readonly isIn: boolean; readonly outs: number }) => {
  const { comfy, program } = says()
  const about = `${jsonOf(says())} after ${jsonOf(log.slice(-6))}`
  const taken = Array.countBy(log, (seen) => guards.Took(seen))
  const steps = Array.filter(log, (seen) => guards.Stepped(seen))
  const reached = Option.match(Array.last(steps), { onNone: () => 0, onSome: ({ step }) => step })
  const isDone = Array.some(log, (seen) => guards.Finished(seen))
  const isGot = Array.some(log, (seen) => guards.Got(seen))

  assert.isTrue(taken <= 1, about)
  // Nothing is told of a prompt that ComfyUI doesn't have.
  assert.isTrue(
    taken === 0 ||
      indexOf(log, (seen) => guards.Took(seen)) <
        indexOf(log, (seen) => isTold(seen) || (guards.Answered(seen) && seen.place !== undefined)),
    about
  )
  assert.strictEqual(
    comfy,
    isDone
      ? "Done. It ran once."
      : taken === 0
        ? "Has nothing to do"
        : reached === 0
          ? "Loads the model"
          : `Step ${reached} of 28`,
    about
  )
  assert.strictEqual(program === "Has the picture", isGot, about)
  assert.strictEqual(has("Run it"), isGot, about)
  const [, step] = /^Step (\d+) of 28$/.exec(program ?? "") ?? []
  if (step !== undefined) {
    assert.isTrue(isIn && Number(step) <= reached, about)
  }
  if (program === "Gets no answer") {
    assert.isFalse(isIn, about)
  }
  assert.strictEqual(
    Array.countBy(storyOf(log).rows, ({ kind }) => kind === "out"),
    outs,
    about
  )
}

const Host = Layer.mergeAll(TestHost.layer(), TestAnimationFrames.layer, TestMediaQueries.layer)

layer(Host, { buildPerTest: true })("the figure of the cable", (test) => {
  test.effect("has a new ComfyUI and a new record for who starts over", () =>
    Effect.gen(function* () {
      const figure = yield* opened(yield* lab)
      yield* start(figure)
      yield* pass(3000)
      assert.match(figure.says().comfy ?? "", /^Step \d+ of 28$/)
      yield* start(figure)
      assert.strictEqual(figure.says().comfy, "Has nothing to do")
      assert.strictEqual(figure.says().program, "Asks for a picture")
      yield* untilOver(figure)
      check(figure, { isIn: true, outs: 0 })
      assert.strictEqual(figure.says().outcome, "Now pull the cable while it runs.")
    })
  )

  test.effect("knows of a cable that someone pulls before the next run begins", () =>
    Effect.gen(function* () {
      const figure = yield* opened(yield* lab)
      yield* start(figure)
      yield* pass(3000)
      yield* figure.click("Start over")
      yield* figure.click("Pull the cable")
      yield* pass(3000)
      check(figure, { isIn: false, outs: 1 })
      assert.deepStrictEqual(figure.says(), { program: "Gets no answer", comfy: "Has nothing to do", outcome: "" })
    })
  )

  test.effect("waits for a cable that was out before, and has the picture once it is in", () =>
    Effect.gen(function* () {
      const figure = yield* opened(yield* lab)
      yield* figure.click("Pull the cable")
      yield* figure.click("Run it")
      yield* pass(2000)
      assert.deepStrictEqual(figure.says(), { program: "Gets no answer", comfy: "Has nothing to do", outcome: "" })
      yield* figure.click("Plug it back in")
      yield* untilOver(figure)
      check(figure, { isIn: true, outs: 1 })
      assert.strictEqual(figure.says().outcome, "ComfyUI ran the prompt once, and your program has its picture.")
    })
  )

  test.effect("says why there is nothing more to see", () =>
    Effect.gen(function* () {
      const problems = [new DidNotLoad({ cause: "offline" }), new Bench.GaveUp({ reason: "ComfyUI is gone." })] as const
      const runs = [
        Stream.fail(problems[0]),
        Stream.concat(Stream.make(Began.make({ at: 0, promptId: "lost" })), Stream.fail(problems[1]))
      ]
      const figure = yield* opened({
        run: () => runs.shift() ?? Stream.empty,
        move: () => Effect.void
      })
      yield* figure.click("Run it")
      // What was there before is still there.
      assert.deepStrictEqual(figure.says(), {
        program: "Has the picture",
        comfy: "Done. It ran once.",
        outcome: problems[0].message
      })
      yield* figure.click("Run it")
      assert.deepStrictEqual(figure.says(), {
        program: "Gave up",
        comfy: "Has nothing to do",
        outcome: "Your program gave up: ComfyUI is gone."
      })
    })
  )

  for (const seed of Array.makeBy(4, (index) => `clicks ${index}`)) {
    test.effect(
      `tells the truth in any order of clicks: ${seed}`,
      () =>
        Effect.gen(function* () {
          const figure = yield* opened(yield* lab)
          let [isIn, outs] = [true, 0]
          const run = Effect.gen(function* () {
            yield* start(figure)
            outs = isIn ? 0 : 1
          })
          const move = Effect.gen(function* () {
            yield* figure.click(isIn ? "Pull the cable" : "Plug it back in")
            isIn = !isIn
            outs += !isIn && !figure.has("Run it") ? 1 : 0
          })
          const pauses = [0, 1, 2, 6, 24, 50]
          const clicks = yield* Effect.replicateEffect(
            Effect.all([Random.choice(pauses), Random.choice([run, move, move])]),
            10
          )
          for (const [pause, click] of clicks) {
            for (let step = 0; step < pause; step++) {
              yield* pass(every)
              check(figure, { isIn, outs })
            }
            yield* click
            check(figure, { isIn, outs })
          }
          yield* isIn ? Effect.void : move
          yield* figure.has("Run it") ? run : Effect.void
          yield* untilOver(figure)
          check(figure, { isIn, outs })
          assert.strictEqual(
            figure.says().outcome,
            outs === 0
              ? "Now pull the cable while it runs."
              : "ComfyUI ran the prompt once, and your program has its picture."
          )
        }).pipe(Random.withSeed(seed)),
      60_000
    )
  }
})
