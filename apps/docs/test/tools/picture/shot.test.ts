import { describe, expect, it } from "@effect/vitest"
import type { Chosen } from "../../../src/export/Chosen.ts"
import { Part, type Settings } from "../../../src/export/Settings.ts"
import { actionOf, readmeOf } from "../../../src/tools/picture/build.ts"
import { commandOf, remarksOf } from "../../../src/tools/picture/flags.ts"
import { programOf } from "../../../src/tools/picture/program.ts"
import { atFirst, shotOf } from "../../../src/tools/picture/shot.ts"

const result = { node: "9", href: "blob:here/1" }
const plain = { file: "my poster.json", title: "my poster", isResult: false, pictures: [] }
/** A picture that ComfyUI made, which has its workflow in it. */
const made = { file: "out_00001_.png", title: "out_00001_", isResult: true, pictures: [result] }
const about = {
  groups: [
    { index: 0, title: "Load $HOME; rm", hasOwnTitle: true },
    { index: 1, title: "-- Group --", hasOwnTitle: false },
    { index: 2, title: "-- Group --", hasOwnTitle: false }
  ],
  subgraphs: [{ id: "12", title: "Upscale" }],
  ends: []
}

const shotWith = (
  settings: Partial<Settings>,
  chosen: Partial<Chosen> = {},
  source: Parameters<typeof shotOf>[0] = plain
) => {
  const start = atFirst(source)
  return shotOf(source, { ...start, about, ...chosen, settings: { ...start.settings, ...settings } })
}
const commandFor = (settings: Partial<Settings>, chosen: Partial<Chosen> = {}) => commandOf(shotWith(settings, chosen))

describe("commandOf", () => {
  it("says only what the command would not do by itself", () => {
    expect(commandFor({})).toBe("npx effect-comfy-cli draw 'my poster.json'")
    expect(commandFor({ colors: "light", arrangement: "rows", ground: "aurora" })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --layout rows --theme light --backdrop aurora"
    )
    expect(commandFor({}, { sharpness: 3, holdsWorkflow: false })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --scale 3 --no-embed"
    )
  })

  it("names the look at a size of its own, where the command would choose one", () => {
    expect(commandFor({ size: "og" })).toBe("npx effect-comfy-cli draw 'my poster.json' --size og --look nodes2")
  })

  it("quotes a name that a shell would read", () => {
    expect(commandFor({ part: Part.cases.Group.make({ index: 0 }), title: "It's `mine`" })).toBe(
      `npx effect-comfy-cli draw 'my poster.json' --only 'Load $HOME; rm' --title 'It'\\''s \`mine\`'`
    )
  })

  it("has the title that the window has, in a subgraph with what that is called", () => {
    const part = Part.cases.Inside.make({ id: "12" })
    expect(commandFor({ part })).toBe("npx effect-comfy-cli draw 'my poster.json' --subgraph 12")
    expect(commandFor({ part, title: "Mine" })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --subgraph 12 --title 'Mine › Upscale'"
    )
    expect(commandFor({ title: "" })).toBe("npx effect-comfy-cli draw 'my poster.json' --title ''")
    expect(commandFor({ ground: "nothing", title: "Another" })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --transparent"
    )
  })

  it("has a title that starts with a dash as the value of its option", () => {
    expect(commandFor({ part: Part.cases.Group.make({ index: 1 }) })).toBe(
      "npx effect-comfy-cli draw 'my poster.json' --only='-- Group --'"
    )
  })

  it("says which node shows the picture that the workflow is read from, or another", () => {
    expect(commandOf(shotWith({}, {}, made))).toBe(
      "npx effect-comfy-cli draw out_00001_.png --picture 9=out_00001_.png"
    )
    const pictures = [{ node: "9", href: "blob:here/2" }]
    expect(commandOf(shotWith({}, { pictures }, made))).toBe(
      "npx effect-comfy-cli draw out_00001_.png --picture 9=result.png"
    )
  })
})

/** Without the first one, which is there for every picture. */
const othersOf = (shot: Parameters<typeof remarksOf>[0]) => remarksOf(shot).slice(1)

describe("remarksOf", () => {
  it("says when a picture is someone's own, and that a file which is a picture is always shown", () => {
    expect(othersOf(shotWith({}))).toEqual([])
    expect(othersOf(shotWith({}, {}, made))).toEqual([])
    expect(othersOf(shotWith({}, {}, { ...plain, pictures: [result] }))).toEqual([
      "Put the name of your own picture in place of result.png."
    ])
    expect(othersOf(shotWith({ ground: "gradient" }, { pictures: [] }, made))).toEqual([
      "The file is a picture itself, and the command shows it on the node that saved it."
    ])
  })

  it("says what the command draws of a group that the page doesn't", () => {
    const part = Part.cases.Group.make({ index: 1 })
    expect(othersOf(shotWith({ part }, { hasNotes: true }))).toEqual([
      "This group isn’t the only one of its name, and the command draws all of them.",
      "The command shows the notes in a group too."
    ])
    expect(othersOf(shotWith({ part: Part.cases.Group.make({ index: 0 }) }))).toEqual([])
  })
})

describe("a part without the node that shows the result", () => {
  it("has a gradient behind it, which is what the command and a program can put there", () => {
    const shot = shotWith(
      { part: Part.cases.Group.make({ index: 0 }), ground: "picture" },
      { pictures: [] },
      { ...plain, pictures: [result] }
    )
    expect(commandOf(shot)).toBe("npx effect-comfy-cli draw 'my poster.json' --only 'Load $HOME; rm'")
    expect(programOf(shot)).toContain("Backdrop.gradient()")
    expect(actionOf(shot)).not.toContain("--backdrop")
  })
})

describe("actionOf", () => {
  it("draws every workflow as this one is, without what is of this one alone", () => {
    const action = actionOf(shotWith({ colors: "light", title: "Mine" }))
    expect(action).toContain("--theme light")
    expect(action).not.toContain("Mine")
  })

  it("writes the kind of file that is set, under a name that no result has", () => {
    const action = actionOf(shotWith({}, { sharpness: 3, holdsWorkflow: false }))
    expect(action).toContain("--scale 3 ")
    expect(action).toContain("--no-embed ")
    expect(action).toContain(`.workflow.png"`)
  })
})

describe("readmeOf", () => {
  it("shows the file by an address, with words that no bracket ends", () => {
    expect(readmeOf(shotWith({ title: "A [b] c" }))).toBe(
      String.raw`![A \[b\] c, as nodes](workflows/my%20poster.workflow.png)`
    )
  })
})

describe("programOf", () => {
  it("imports what it uses", () => {
    const program = programOf(shotWith({ colors: "light", look: "classic" }))
    expect(program).toContain(
      `import { Backdrop, Fonts, Frame, Layout, Look, Theme, WorkflowImage, WorkflowView } from "effect-comfy/draw"`
    )
    expect(program).toContain("look: Look.classic,")
    expect(programOf(shotWith({ ground: "canvas" }))).not.toContain("Backdrop")
  })

  it("finds a group by its place when its title isn't its own", () => {
    const program = programOf(shotWith({ part: Part.cases.Group.make({ index: 2 }) }))
    expect(program).toContain(`import { Array, Effect, FileSystem, Layer, Schema } from "effect"`)
    expect(program).toContain("({ index }) => index === 2")
    expect(program).toContain("const view = yield* WorkflowView.make(part, specs)")
    const named = programOf(shotWith({ part: Part.cases.Group.make({ index: 0 }) }))
    expect(named).toContain(`makePart(workflow, specs, ["Load $HOME; rm"])`)
    expect(named).not.toContain("Array")
  })

  it("shows the picture that has the workflow in it, and leaves the notes out", () => {
    const program = programOf(shotWith({}, { hasNotes: true }, made))
    expect(program).toContain("WorkflowView.picture(bytes)")
    expect(program).toContain(`WorkflowView.withoutNotes(WorkflowView.withPictures(all, { "9": result }))`)
  })
})
