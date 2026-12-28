import { describe, expect, it } from "@effect/vitest"
import { leadsTo, shownOn } from "../../src/open/leadsTo.ts"
import { DocsRoute } from "../../src/routes.ts"

const file = "0123456789ab"
const addressFrom = (route: DocsRoute): string => DocsRoute.print(leadsTo(route, file))

describe("leadsTo", () => {
  it("stays at the tool that does something with a file, whichever it shows", () => {
    expect(addressFrom(DocsRoute.Picture({ search: {} }))).toBe(`/tools/picture?of=${file}`)
    expect(addressFrom(DocsRoute.Picture({ search: { of: "another" } }))).toBe(`/tools/picture?of=${file}`)
  })

  it("goes to the file's own page from anywhere else", () => {
    expect(addressFrom(DocsRoute.Home())).toBe(`/workflows/yours?file=${file}`)
    expect(addressFrom(DocsRoute.ToolNodes({ search: {} }))).toBe(`/workflows/yours?file=${file}`)
  })

  it("leads to a page that shows it", () => {
    for (const route of [DocsRoute.Home(), DocsRoute.Picture({ search: {} })]) {
      expect(shownOn(leadsTo(route, file))).toBe(file)
      expect(shownOn(route)).toBeUndefined()
    }
  })
})
