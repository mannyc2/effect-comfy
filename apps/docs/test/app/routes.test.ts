import { assert, describe, it } from "@effect/vitest"
import { Option } from "effect"
import { DocsRoute } from "../../src/routes.ts"

const waitIn = (search: string) =>
  Option.getOrNull(
    Option.map(DocsRoute.parse(`/workflows${search}`), (route) =>
      DocsRoute.guards.Workflows(route) ? route.search.in : "another page"
    )
  )

describe("the wait in the address of the workflows", () => {
  it("is a number of seconds, and none if nobody can wait that long", () => {
    assert.strictEqual(waitIn("?in=30"), 30)
    assert.strictEqual(waitIn("?in=-5"), undefined)
    assert.strictEqual(waitIn("?in=0"), undefined)
    assert.strictEqual(waitIn("?in=soon"), undefined)
  })
})
