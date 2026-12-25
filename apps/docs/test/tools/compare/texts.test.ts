import { Option } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { apart, sidesOf, textOf, whole } from "../../../src/tools/compare/texts.ts"

describe("textOf", () => {
  it("names a model without its folder and its ending", () => {
    expect(textOf("flux/flux1-dev.safetensors")).toBe("flux1-dev")
  })
  it("writes numbers as someone would", () => {
    expect(textOf(3.1000000000000005)).toBe("3.1")
    expect(textOf(464857551335368)).toBe("464857551335368")
  })
})

describe("apart", () => {
  it("keeps what tells two long names from each other", () => {
    const [one, other] = apart(
      "Qwen-Image-2512-Lightning-4steps-V1.0-fp32",
      "Qwen-Image-2512-Lightning-8steps-V1.0-fp32"
    )
    expect(one.own).toBe("4steps")
    expect(other.own).toBe("8steps")
    expect(whole(one).length).toBeLessThanOrEqual(30)
    expect(whole(one)).toContain("4steps")
  })
})

describe("sidesOf", () => {
  it("has nothing for a side that isn’t set", () => {
    expect(sidesOf(Option.none(), Option.some("2"))).toEqual({ b: { before: "", own: "2", after: "" } })
  })
})
