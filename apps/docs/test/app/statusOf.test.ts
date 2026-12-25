import { assert, describe, it } from "@effect/vitest"
import { statusOf } from "../../src/app/statusOf.ts"
import { DocsRoute } from "../../src/routes.ts"

const recipe = DocsRoute.Recipe({ params: { id: "flux-schnell" } })
const whole = {
  html: "<h1>FLUX.1 schnell</h1>",
  failures: [],
  state: { "~query": { "docs/GetRecipe": [['{"id":"flux-schnell"}', 0, { title: "FLUX.1 schnell" }, 1]] } }
}

describe("statusOf", () => {
  it("is 200 for a page that is whole, and 404 for the page of those that aren't there", () => {
    assert.strictEqual(statusOf(recipe, whole), 200)
    assert.strictEqual(statusOf(DocsRoute.NotFound({ params: { "*": "404" } }), { ...whole, state: {} }), 404)
  })

  it("is 500 for a page that was still waiting when its time was over", () => {
    assert.strictEqual(statusOf(recipe, { ...whole, html: '<div class="page"></div>', state: {} }), 500)
  })

  it("is 500 for a page that says that something isn't there", () => {
    const state = { "~query": { "docs/GetRecipe": [["{}", 1, [{ _tag: "PageMissing", page: "recipes/x" }], 1]] } }
    assert.strictEqual(statusOf(recipe, { ...whole, html: "<h1>There is no such workflow</h1>", state }), 500)
  })

  it("is 500 for a page with a part that failed", () => {
    assert.strictEqual(statusOf(recipe, { ...whole, failures: ["a defect"] }), 500)
  })
})
