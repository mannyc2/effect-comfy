import { Option } from "effect"
import { describe, expect, it } from "@effect/vitest"
import { Part, type Settings, usual } from "../../../src/export/Settings.ts"
import { actionOf, readmeOf } from "../../../src/tools/picture/build.ts"
import { commandOf } from "../../../src/tools/picture/flags.ts"
import { Told } from "../../../src/tools/picture/Heard.ts"
import { programOf } from "../../../src/tools/picture/program.ts"
import { shotOf } from "../../../src/tools/picture/shot.ts"

const result = { node: "9", href: "blob:here/1" }
const plain = { editor: { nodes: [{ type: "KSampler" }] }, file: "my poster.json", isResult: false, pictures: [] }
/** A picture that ComfyUI made, which has its workflow in it. */
const made = { ...plain, file: "out_00001_.png", isResult: true, pictures: [result] }

const settings = (changes: Partial<Settings> = {}): Settings => ({ ...usual("my poster", false), ...changes })
const commandFor = (changes: Partial<Settings>) => commandOf(shotOf(plain, { settings: settings(changes), pictures: [] }))

describe("commandOf", () => {
  it("says only what the command would not do by itself", () => {
    expect(commandFor({})).toBe("npx effect-comfy-cli draw 'my poster.json'")
    expect(commandFor({ colors: "light", arrangement: "rows", ground: "aurora" })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --layout rows --theme light --backdrop aurora"
    )
  })

  it("names the look at a size of its own, where the command would choose one", () => {
    expect(commandFor({ size: "og" })).toBe("npx effect-comfy-cli draw 'my poster.json' --size og --look nodes2")
  })

  it("quotes a name that a shell would read", () => {
    expect(commandFor({ part: Part.cases.Group.make({ title: "Load $HOME; rm" }), title: "It's `mine`" })).toBe(
      `npx effect-comfy-cli draw 'my poster.json' --only 'Load $HOME; rm' --title 'It'\\''s \`mine\`'`
    )
  })

  it("has no title without a window to put it on", () => {
    expect(commandFor({ ground: "nothing", title: "Another" })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --transparent"
    )
  })

  it("leaves out the picture that the workflow is read from, and has the others", () => {
    const own = { settings: { ...usual("out_00001_", true) }, pictures: [result] }
    expect(commandOf(shotOf(made, own))).toBe("npx effect-comfy-cli draw out_00001_.png")
    const other = { ...own, pictures: [{ node: "9", href: "blob:here/2" }] }
    expect(commandOf(shotOf(made, other))).toBe("npx effect-comfy-cli draw out_00001_.png --picture 9=result.png")
  })
})

describe("shotOf", () => {
  const asked = { settings: settings(), pictures: [] }
  const size = { width: 1000, height: 500 }
  const saved = (width: number, holdsWorkflow = true) =>
    Told.cases.Saved.make({ format: "png", pixels: { width, height: width / 2 }, holdsWorkflow })

  it("has the sharpness of the file that was saved, when it isn't the usual one", () => {
    expect(shotOf(plain, asked, { size, saved: saved(1000) }).scale).toEqual(Option.some(1))
    expect(shotOf(plain, asked, { size, saved: saved(2000) }).scale).toEqual(Option.none())
    expect(shotOf(plain, asked, { size, saved: saved(3000) }).scale).toEqual(Option.some(3))
  })

  it("doesn't hold the workflow when the saved file doesn't", () => {
    expect(commandOf(shotOf(plain, asked, { size, saved: saved(2000, false) }))).toContain("--no-embed")
  })
})

describe("actionOf", () => {
  it("draws every workflow as this one is, without what is of this one alone", () => {
    const action = actionOf(shotOf(plain, { settings: settings({ colors: "light", title: "Mine" }), pictures: [] }))
    expect(action).toContain("--theme light")
    expect(action).not.toContain("Mine")
  })
})

describe("readmeOf", () => {
  it("shows the file by an address, with words that no bracket ends", () => {
    expect(readmeOf(shotOf(plain, { settings: settings({ title: "A [b] c" }), pictures: [] }))).toBe(
      String.raw`![A \[b\] c, as nodes](workflows/my%20poster.png)`
    )
  })
})

describe("programOf", () => {
  it("imports what it uses", () => {
    const program = programOf(shotOf(plain, { settings: settings({ colors: "light", look: "classic" }), pictures: [] }))
    expect(program).toContain(
      `import { Backdrop, Frame, Layout, Look, Theme, WorkflowImage, WorkflowView } from "effect-comfy/draw"`
    )
    expect(program).toContain("look: Look.classic,")
  })

  it("reads the workflow from the picture that has it, and shows that", () => {
    const program = programOf(shotOf(made, { settings: usual("out_00001_", true), pictures: [result] }))
    expect(program).toContain("PngMetadata")
    expect(program).toContain(`WorkflowView.withPictures(all, { "9": result })`)
  })
})
