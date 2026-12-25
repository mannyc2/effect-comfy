import { describe, expect, it } from "@effect/vitest"
import { rowsOf } from "../../../src/tools/index/differences.ts"

describe("rowsOf", () => {
  it("has the two sides of a picture as one row, and calls each setting what ComfyUI does", () => {
    expect(
      rowsOf([
        { setting: "height", from: 1216, to: 1024 },
        { setting: "guidance", from: 7, to: 1 },
        { setting: "width", from: 832, to: 1024 }
      ])
    ).toEqual([
      { name: "cfg", from: "7", to: "1" },
      { name: "size", from: "832 \u{d7} 1216", to: "1024 \u{d7} 1024" }
    ])
  })

  it("says where one has no such setting", () => {
    expect(
      rowsOf([
        { setting: "frames", to: 81 },
        { setting: "width", to: 640 },
        { setting: "height", to: 480 }
      ])
    ).toEqual([
      { name: "frames", from: "none", to: "81" },
      { name: "size", from: "none", to: "640 \u{d7} 480" }
    ])
  })
})
