import { Record } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { settled } from "../../../src/tools/compare/settled.ts"
import { quick, slow } from "./workflows.ts"

describe("settled", () => {
  it("gives an input the value that it comes to through switches", () => {
    expect(settled(slow).workflow["12"]?.inputs).toMatchObject({ steps: 50, model: ["1", 0] })
  })

  it("leaves out what only hands a value on, and says what is behind a switch that is off", () => {
    const { off, workflow } = settled(slow)
    expect(off).toEqual(["10"])
    expect(Record.keys(workflow)).toEqual(["1", "2", "3", "4", "5", "12", "13", "14", "15"])
  })

  it("keeps a node that never led anywhere", () => {
    const loose = { ...quick, "30": { class_type: "VAELoader", inputs: { vae_name: "other.safetensors" } } }
    expect(settled(loose)).toEqual({ workflow: loose, off: [] })
  })

  it("takes the other way of a switch that is on", () => {
    const on = { ...slow, "8": { class_type: "PrimitiveBoolean", inputs: { value: true } } }
    expect(settled(on).workflow["12"]?.inputs).toMatchObject({ steps: 4, model: ["10", 0] })
    expect(settled(on).off).toEqual([])
  })
})
