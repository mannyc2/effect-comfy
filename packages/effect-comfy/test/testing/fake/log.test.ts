/** What the fake keeps of its log, as ComfyUI's `/internal/logs/raw` gives it. */
import { assert, layer } from "@effect/vitest"
import { Array, Effect, Schema } from "effect"
import { HttpClientRequest } from "effect/http"
import { TestClock } from "effect/testing"
import { FakeComfy } from "../../../src/testing/index.ts"
import { ask, get } from "./routes.ts"

const RawLogs = Schema.Struct({
  entries: Schema.Array(Schema.Struct({ t: Schema.String, m: Schema.String })),
  size: Schema.Struct({ cols: Schema.Int, rows: Schema.Int })
})

const rawLogs = Effect.flatMap(ask(get("/internal/logs/raw")), ([, body]) => Schema.decodeUnknownEffect(RawLogs)(body))

const written = Effect.map(rawLogs, ({ entries }) => Array.map(entries, ({ m }) => m))

layer(FakeComfy.layerClient, { buildPerTest: true })("The log", (it) => {
  it.effect("has each write with Python's time, one that starts with a return in place of an unended line", () =>
    Effect.gen(function* () {
      const { log } = yield* FakeComfy.Fake
      yield* log("loading\n")
      yield* TestClock.adjust("1500 millis")
      yield* Effect.forEach(["10%", "\r20%", "\n", "\rdone\n"], (text) => log(text))
      const later = "1970-01-01T00:00:01.500000"
      assert.deepStrictEqual(yield* rawLogs, {
        entries: [
          { t: "1970-01-01T00:00:00", m: "loading\n" },
          { t: later, m: "\r20%" },
          { t: later, m: "\n" },
          { t: later, m: "\rdone\n" }
        ],
        size: { cols: 80, rows: 24 }
      })
    })
  )

  it.effect("has the last 300 writes", () =>
    Effect.gen(function* () {
      const { log } = yield* FakeComfy.Fake
      const writes = Array.makeBy(302, (n) => `${n}\n`)
      yield* Effect.forEach(writes, (text) => log(text))
      assert.deepStrictEqual(yield* written, Array.drop(writes, 2))
    })
  )

  it.effect("tells of a prompt before ComfyUI reads its body", () =>
    Effect.gen(function* () {
      yield* ask(HttpClientRequest.bodyText(HttpClientRequest.post("/prompt"), "not json"))
      assert.deepStrictEqual(yield* written, ["\u{1b}[32m[INFO]\u{1b}[0m got prompt\n"])
    })
  )
})
