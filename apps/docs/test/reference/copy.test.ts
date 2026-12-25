import { assert, describe, it, vi } from "@effect/vitest"
import { Effect, Exit, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { CopyText } from "../../src/ui/CopyText.ts"

const copy = Effect.suspend(() => CopyText.make({ text: "yield* comfy()" }).effect)

const inBrowser = (navigator: object) =>
  Effect.acquireRelease(
    Effect.sync(() => vi.stubGlobal("navigator", navigator)),
    () => Effect.sync(() => vi.unstubAllGlobals())
  )

describe("copying code", () => {
  it.effect("runs a moment longer once it is on the clipboard", () =>
    Effect.gen(function* () {
      const taken: Array<string> = []
      yield* inBrowser({ clipboard: { writeText: (text: string) => Promise.resolve(taken.push(text)) } })
      const fiber = yield* Effect.forkChild(copy)
      yield* TestClock.adjust("1 second")
      assert.isUndefined(fiber.pollUnsafe())
      yield* TestClock.adjust("1 second")
      yield* Fiber.join(fiber)
      assert.deepStrictEqual(taken, ["yield* comfy()"])
    })
  )

  it.effect("ends at once where the browser refuses, or has no clipboard", () =>
    Effect.gen(function* () {
      const refused = new DOMException("Write permission denied.", "NotAllowedError")
      yield* inBrowser({ clipboard: { writeText: () => Promise.reject(refused) } })
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(copy)))
      yield* inBrowser({})
      assert.isTrue(Exit.isSuccess(yield* Effect.exit(copy)))
    })
  )
})
