import { assert, describe, it, layer } from "@effect/vitest"
import { Array, Clock, Effect, Layer, Option, Random, Stream, String } from "effect"
import { TestClock } from "effect/testing"
import { Component } from "effect/ui"
import { HtmlLocator, HtmlPlay, TestAnimationFrames, TestMediaQueries } from "effect/ui/html/testing"
import { Locator, TestHost } from "effect/ui/testing"
import * as Bench from "../../src/lab/bench.ts"
import * as Lab from "../../src/lab/pool/lab.ts"
import { machines, orders } from "../../src/lab/pool/order.ts"
import { PoolNoDeps } from "../../src/lab/pool/Pool.ts"
import { MovePoolCable, RunPool } from "../../src/lab/pool/RunPool.ts"
import { type Router, Seen } from "../../src/lab/pool/Seen.ts"
import { storyOf } from "../../src/lab/pool/story.ts"
import { resultOf, statusOf } from "../../src/lab/pool/words.ts"
import { jsonOf } from "../../src/value/json.ts"
import { letRunsEnd } from "./clock.ts"

const { Asked, Finished, Got, Missed, Plugged, Pulled, Reached, Started, Took } = Seen.cases
const { guards } = Seen

const askAll = (count: number) => Array.makeBy(count, (prompt) => Asked.make({ at: 0, prompt }))
const take = (at: number, prompt: number, server: number) => Took.make({ at, prompt, server, loads: false })
const lose = (at: number, server: number) => [Pulled.make({ at, server }), Missed.make({ at, server })]

describe("what the page says of the prompts", () => {
  it("doesn't say that new prompts keep away when there is no server for them", () => {
    const seen = [...askAll(6), ...lose(0, 0), ...lose(0, 1), ...lose(0, 2)]
    const none = [false, false, false]
    assert.strictEqual(statusOf(storyOf(seen), none, 500), "")
    assert.strictEqual(
      statusOf(storyOf(seen), none, 2000),
      "6 pictures are left with gpu-0, gpu-1 or gpu-2. Plug them back in to get them."
    )
  })

  it("says who has the last pictures, and waits for a server that is just back", () => {
    const seen = [
      ...askAll(12),
      ...Array.flatMap(Array.range(0, 9), (prompt) => [take(100, prompt, 0), Got.make({ at: 3000, prompt })]),
      take(3000, 10, 1),
      ...lose(3100, 1)
    ]
    const left = "Two pictures are left with gpu-1. Plug it back in to get them."
    assert.strictEqual(statusOf(storyOf([...seen, take(3000, 11, 1)]), [true, false, true], 5000), left)
    // Nobody has seen where this one went.
    const adrift = [...seen, ...lose(3100, 2)]
    assert.strictEqual(
      statusOf(storyOf(adrift), [true, false, false], 5000),
      "Two pictures are left with gpu-1 or gpu-2. Plug them back in to get them."
    )
    const isBack = [...adrift, Plugged.make({ at: 5000, server: 2 }), Reached.make({ at: 5900, server: 2 })]
    assert.strictEqual(statusOf(storyOf(isBack), [true, false, true], 5950), "gpu-1 goes on with what it has.")
  })

  it("counts the time that a cable was out while the program waited", () => {
    const seen = [
      ...askAll(12),
      ...lose(1000, 1),
      Plugged.make({ at: 2500, server: 1 }),
      ...lose(3000, 2),
      ...Array.makeBy(12, (prompt) => Got.make({ at: 4000, prompt }))
    ]
    assert.strictEqual(resultOf(storyOf(seen)), "4.0 s, with 0 model loads and 2 cables out for 2.5 s in all")
    assert.strictEqual(
      resultOf(
        storyOf([
          ...askAll(1),
          take(1, 0, 0),
          Started.make({ at: 2, prompt: 0, server: 0 }),
          Finished.make({ at: 3, prompt: 0, server: 0 }),
          Got.make({ at: 1200, prompt: 0 }),
          ...lose(1300, 0)
        ])
      ),
      "1.2 s, with 0 model loads"
    )
  })
})

const code = { source: "", lines: [] }
const every = 100
const button = (name: string) => HtmlLocator.role("button", { name })
const wide = Locator.className("is-wide")

/** The figure on a lab. `log` has what was seen of its last run, and `start` when that began, once it has. */
const opened = Effect.fnUntraced(function* (lab: Bench.Lab<Router, Seen, Bench.Failure>) {
  const log: Array<Seen> = []
  let start: number | undefined
  const hasBegun = () => start !== undefined
  const { root, ...play } = yield* HtmlPlay.make(
    PoolNoDeps.pipe(
      Component.provide(
        Layer.mergeAll(
          RunPool.toLayer(({ router }) => {
            log.length = 0
            return Stream.tap(lab.run(router), (seen) =>
              Effect.map(Clock.currentTimeMillis, (now) => {
                start ??= now - seen.at
                log.push(seen)
              })
            )
          }),
          MovePoolCable.toLayer(({ isIn, server }) => lab.move(server, isIn))
        )
      )
    ),
    { runs: { load: [], model: [] }, codes: { load: code, model: code } }
  )
  yield* letRunsEnd
  const has = (name: string): boolean => root.query(button(name)) !== undefined
  const passOf = Effect.fnUntraced(function* (milliseconds: number) {
    yield* TestClock.adjust(milliseconds)
    yield* TestAnimationFrames.fire(milliseconds)
    yield* TestHost.settle
  })
  const pass = passOf(every)
  const textsOf = (name: string) => Array.map(root.all(Locator.inside(wide, Locator.className(name))), Locator.textOf)
  return {
    log,
    start: () => start ?? 0,
    /** Another run begins as soon as the last one is over. */
    run: Effect.gen(function* () {
      start = undefined
      yield* play.click(button(has("Run it") ? "Run it" : "Start over"))
      // In short steps, since a part of the start takes real time, which a slow machine needs more of.
      for (let waited = 0; !hasBegun(); waited += 10) {
        assert.isTrue(waited < 1000, "The run doesn't begin.")
        yield* passOf(10)
      }
    }),
    clickCable: (server: number, isIn: boolean) =>
      play.click(Locator.inside(wide, button(`${isIn ? "Pull the cable of" : "Plug in"} gpu-${server}`))),
    has,
    text: () => root.text(),
    memories: () => textsOf("pool-memory"),
    got: () => textsOf("pool-program")[0],
    status: () => Locator.textOf(root.get(Locator.inside(Locator.className("pool-run"), HtmlLocator.role("status")))),
    pass
  }
})

const names = Array.map(machines, ({ name }) => name)
const namedIn = (text: string): ReadonlyArray<number> =>
  Array.filter(
    Array.makeBy(names.length, (index) => index),
    (index) => String.includes(text, names[index] ?? "")
  )
const isFrom = (seen: Seen, server: number): boolean => "server" in seen && seen.server === server

const Host = Layer.mergeAll(TestHost.layer(), TestAnimationFrames.layer, TestMediaQueries.layer)

layer(Host, { buildPerTest: true })("the figure of the pool", (test) => {
  for (const seed of Array.makeBy(3, (index) => `cables ${index}`)) {
    test.effect(
      `tells the truth in any order of clicks: ${seed}`,
      () =>
        Effect.gen(function* () {
          const figure = yield* opened(
            yield* Bench.make<Router, Seen>(Lab.make(() => Effect.succeed(new Uint8Array([1]))))
          )
          const { log } = figure
          const cables = [true, true, true]
          /** When each cable was out in this run. */
          let outages: Array<{ readonly server: number; readonly from: number; to: number }> = []
          /** What was said of a prompt that can only be told from where it went in the end. */
          let claims: Array<{
            readonly prompt: number
            readonly said: string
            readonly isAt: (server: number) => boolean
          }> = []

          const run = Effect.gen(function* () {
            yield* figure.run
            claims = []
            outages = Array.flatMap(cables, (isIn, server) => (isIn ? [] : [{ server, from: 0, to: Infinity }]))
          })
          const move = (server: number) =>
            Effect.gen(function* () {
              const isIn = cables[server] === true
              yield* figure.clickCable(server, isIn)
              cables[server] = !isIn
              const at = (yield* Clock.currentTimeMillis) - figure.start()
              if (isIn) {
                outages.push({ server, from: at, to: Infinity })
              } else {
                for (const outage of outages) {
                  outage.to = outage.server === server ? Math.min(outage.to, at) : outage.to
                }
              }
            })

          const open = () =>
            Array.filter(
              Array.makeBy(orders.length, (prompt) => prompt),
              (prompt) =>
                Array.some(log, (seen) => guards.Asked(seen) && seen.prompt === prompt) &&
                !Array.some(log, (seen) => guards.Got(seen) && seen.prompt === prompt)
            )
          const takersOf = (prompt: number) =>
            Array.flatMap(log, (seen) => (guards.Took(seen) && seen.prompt === prompt ? [seen.server] : []))

          const check = () => {
            const status = figure.status()
            const about = `"${status}" with ${jsonOf(cables)} after ${jsonOf(log.slice(-8))}`
            const gots = Array.countBy(log, (seen) => guards.Got(seen))
            assert.strictEqual(figure.got(), `Your program${gots} of 12 pictures`)
            Array.forEach(figure.memories(), (memory, server) => {
              const started = Array.findLast(log, (seen) => guards.Started(seen) && isFrom(seen, server))
              const model = Option.match(started, {
                onNone: () => "No model yet",
                onSome: (seen) => (guards.Started(seen) ? (orders[seen.prompt]?.model ?? "") : "")
              })
              assert.isTrue(
                cables[server] === true ? String.endsWith(memory, model) : memory === "Out of reach",
                `${memory} ${about}`
              )
            })
            if (status === "Pull a cable while it runs.") {
              assert.isTrue(
                Array.every(cables, (isIn) => isIn),
                about
              )
            }
            for (const sentence of String.split(status, /(?<=\.) /)) {
              const named = namedIn(sentence)
              assert.isTrue(
                Array.every(named, (server) => cables[server] === false),
                about
              )
              if (String.includes(sentence, " left with ")) {
                assert.isTrue(
                  String.startsWith(sentence, ["", "One ", "Two "][open().length] ?? `${open().length} `),
                  about
                )
                claims.push(
                  ...Array.map(open(), (prompt) => ({
                    prompt,
                    said: about,
                    isAt: (server: number) => named.includes(server)
                  }))
                )
              }
              if (String.includes(sentence, " on with what ")) {
                for (const server of named) {
                  const count = (is: (seen: Seen) => boolean) =>
                    Array.countBy(log, (seen) => is(seen) && isFrom(seen, server))
                  assert.isTrue(count(guards.Took) > count(guards.Finished), about)
                }
              }
            }
          }
          const pass = Effect.gen(function* () {
            const [before, seen] = [figure.status(), log.length]
            yield* figure.pass
            const status = figure.status()
            const news = log.slice(seen)
            if (before === status && String.includes(status, " left with ")) {
              assert.isFalse(
                Array.some(news, (each) => guards.Got(each) || guards.Asked(each) || guards.Took(each)),
                `"${status}", and yet ${jsonOf(news)}`
              )
            }
            const away = /New prompts keep away from [^.]*/.exec(status)?.[0]
            if (away !== undefined && String.includes(before, away)) {
              claims.push(
                ...Array.flatMap(news, (each) =>
                  guards.Asked(each)
                    ? [{ prompt: each.prompt, said: away, isAt: (server: number) => !namedIn(away).includes(server) }]
                    : []
                )
              )
            }
            check()
          })
          const passes = (times: number) =>
            Effect.forEach(
              Array.makeBy(times, () => pass),
              (each) => each,
              { discard: true }
            )

          const cable = Effect.flatMap(Random.nextIntBetween(0, 2), (server) => move(server))
          const clicks = yield* Effect.replicateEffect(
            Effect.all([Random.choice([0, 1, 2, 10, 30]), Random.choice([run, cable, cable, cable, cable])]),
            12
          )
          for (const [pause, click] of [[0, run] as const, ...clicks]) {
            yield* passes(pause)
            yield* click
            yield* pass
          }
          for (const server of [0, 1, 2]) {
            yield* cables[server] === true ? Effect.void : move(server)
          }
          yield* figure.has("Run it") ? run : Effect.void
          for (let waited = 0; !figure.has("Run it") && waited < 60_000; waited += every) {
            yield* pass
          }

          // Every prompt was taken once, by a server that the page said it could be with.
          for (const { prompt } of Array.map(orders, (_, index) => ({ prompt: index }))) {
            assert.strictEqual(takersOf(prompt).length, 1, `prompt ${prompt}`)
          }
          for (const { isAt, prompt, said } of claims) {
            assert.isTrue(
              Array.every(takersOf(prompt), (server) => isAt(server)),
              `prompt ${prompt}: ${said}`
            )
          }
          const last = Array.reduce(log, 0, (latest, seen) => (guards.Got(seen) ? Math.max(latest, seen.at) : latest))
          const times = Array.map(outages, ({ from, server, to }) => ({
            server,
            time: Math.max(0, Math.min(last, to) - from)
          }))
          const lost = Array.filter(times, ({ time }) => time > 0)
          const count = new Set(Array.map(lost, ({ server }) => server)).size
          const sum = (Array.reduce(lost, 0, (all, { time }) => all + time) / 1000).toFixed(1)
          assert.include(
            figure.text(),
            `${(last / 1000).toFixed(1)} s, with ${Array.countBy(log, (seen) => guards.Took(seen) && seen.loads)} model loads${
              ["", ` and a cable out for ${sum} s`][count] ?? ` and ${count} cables out for ${sum} s in all`
            }`
          )
        }).pipe(Random.withSeed(seed)),
      60_000
    )
  }
})
