import { describe, expect, it } from "@effect/vitest"
import { leadsTo, shownOn } from "../../src/open/leadsTo.ts"
import { DocsRoute } from "../../src/routes.ts"

const addressOf = (route: DocsRoute, id: string): string => DocsRoute.print(leadsTo(route, id))

describe("leadsTo", () => {
  it("stays at a tool that does something with a file", () => {
    expect(addressOf(DocsRoute.Picture({ search: {} }), "mine-abc123")).toBe("/tools/picture?of=mine-abc123")
    expect(addressOf(DocsRoute.Tools({ search: { file: "old-000000" } }), "mine-abc123")).toBe(
      "/tools?file=mine-abc123"
    )
  })

  it("goes to the file's own page from anywhere else", () => {
    expect(addressOf(DocsRoute.Home(), "mine-abc123")).toBe("/workflows/yours?file=mine-abc123")
  })

  it("leads to a page that shows it", () => {
    for (const route of [DocsRoute.Home(), DocsRoute.Picture({ search: {} }), DocsRoute.Tools({ search: {} })]) {
      expect(shownOn(leadsTo(route, "mine-abc123"))).toBe("mine-abc123")
    }
  })
})
