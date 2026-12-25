import { assert, layer } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { Router } from "effect/ui"
import { linkedParts, linkedPartsHere } from "../../src/app/linked.ts"
import { DocsRoute } from "../../src/routes.ts"

layer(Router.memory({ routes: DocsRoute, url: "/reference/errors#first" }))("the parts that links lead to", (it) => {
  it.effect("are also found after someone went back, which itself leads to none", () =>
    Effect.gen(function* () {
      const { back, navigate } = yield* Router.Router
      const found = yield* Effect.forkChild(Stream.runCollect(Stream.take(linkedParts, 5)), { startImmediately: true })
      yield* navigate("/reference/errors#second")
      yield* back
      yield* navigate("/reference/errors#third")
      yield* navigate("/guides#fourth")
      yield* back
      yield* navigate("/reference/errors#fifth")
      assert.deepStrictEqual(yield* Fiber.join(found), ["first", "second", "third", "fourth", "fifth"])
    })
  )
})

layer(Router.memory({ routes: DocsRoute, url: "/reference/errors#first" }))("the parts of the open page", (it) => {
  it.effect("are found without those of another page, and without the way back", () =>
    Effect.gen(function* () {
      const { back, navigate } = yield* Router.Router
      const found = yield* Effect.forkChild(Stream.runCollect(Stream.take(linkedPartsHere, 4)), {
        startImmediately: true
      })
      yield* navigate("/reference/errors#second")
      yield* navigate("/reference/errors#third")
      yield* back
      yield* navigate("/reference/errors#fourth")
      yield* navigate("/guides#another")
      yield* navigate("/guides#fifth")
      assert.deepStrictEqual(yield* Fiber.join(found), ["second", "third", "fourth", "fifth"])
    })
  )
})
