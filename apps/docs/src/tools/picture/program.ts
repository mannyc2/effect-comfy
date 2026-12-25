/** The same picture from code: a program that reads the file and writes the picture. */
import { Array } from "effect"
import { type Ground, Part } from "../../export/Settings.ts"
import { isWindow, outOf, type Shot } from "./shot.ts"

const q = (text: string): string => JSON.stringify(text)

const windowOn = (backdrop: string) => (title: string) => [
  "frame: Frame.window({",
  `  title: ${q(title)},`,
  `  backdrop: Backdrop.${backdrop}`,
  "})"
]
const frames: Readonly<Record<Ground, (title: string) => ReadonlyArray<string>>> = {
  picture: windowOn("picture()"),
  aurora: windowOn("aurora()"),
  gradient: windowOn("gradient()"),
  dots: windowOn("dots"),
  blueprint: windowOn("blueprint"),
  canvas: () => ["frame: Frame.none"],
  nothing: () => ["frame: Frame.transparent"]
}

const indented = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.map(lines, (line) => (line === "" ? "" : `  ${line}`))

const reading = ({ file, isResult }: Shot): ReadonlyArray<string> =>
  isResult
    ? [
        `const bytes = yield* fs.readFile(${q(file)})`,
        `const saved = yield* Effect.fromOption(yield* PngMetadata.text(bytes, "workflow"))`
      ]
    : [`const saved = yield* fs.readFileString(${q(file)})`]

/** The picture that a node shows, from its own file or from the one that has the workflow in it. */
const showing = ({ file, pictures }: Shot): ReadonlyArray<string> =>
  Array.map(Array.take(pictures, 1), (picture) =>
    picture.file === file
      ? "const result = yield* Effect.fromOption(WorkflowView.picture(bytes))"
      : `const result = yield* Effect.fromOption(WorkflowView.picture(yield* fs.readFile(${q(picture.file)})))`
  )

/** What to draw, and then what of it: with a picture on a node, and without the notes. */
const viewing = ({ lacksNotes, pictures, settings: { part } }: Shot): ReadonlyArray<string> => {
  const make = Part.match(part, {
    Whole: () => "make(workflow, specs)",
    Group: ({ title }) => `makePart(workflow, specs, [${q(title)}])`,
    Inside: ({ id }) => `makeInside(workflow, specs, ${q(id)})`
  })
  const steps = [
    ...Array.map(
      Array.take(pictures, 1),
      ({ node }) => (view: string) => `WorkflowView.withPictures(${view}, { ${q(node)}: result })`
    ),
    ...(lacksNotes ? [(view: string) => `WorkflowView.withoutNotes(${view})`] : [])
  ]
  return Array.isReadonlyArrayNonEmpty(steps)
    ? [
        `const all = yield* WorkflowView.${make}`,
        `const view = ${Array.reduce(steps, "all", (view, step) => step(view))}`
      ]
    : [`const view = yield* WorkflowView.${make}`]
}

export const programOf = (shot: Shot): string => {
  const { holdsWorkflow, isResult, isSvg, scale, settings } = shot
  const { arrangement, colors, ground, look, size, title } = settings
  const parts = Array.filter(["Backdrop", "Frame", "Layout", "Look", "Theme", "WorkflowImage", "WorkflowView"], (name) =>
    name === "Backdrop" ? isWindow(settings) : name === "Look" ? look !== "nodes2" : name !== "Theme" || colors !== "dark"
  )
  const options = [
    `layout: Layout.${arrangement},`,
    ...(look === "nodes2" ? [] : [`look: Look.${look},`]),
    ...(colors === "dark" ? [] : [`theme: Theme.${colors},`]),
    ...(size === "fit" ? [] : [`size: Frame.sizes.${size},`]),
    ...Array.map(Array.fromOption(scale), (times) => `scale: ${times},`),
    ...(holdsWorkflow ? [] : ["embed: false,"]),
    ...frames[ground](title)
  ]
  const kind = isSvg ? "svg" : "png"
  const body = [
    "const fs = yield* FileSystem.FileSystem",
    ...reading(shot),
    "const workflow = yield* EditorWorkflow.decode(yield* parse(saved))",
    `const nodes = yield* parseNodes(yield* fs.readFileString("object_info.json"))`,
    "const specs = NodeSpec.fromObjectInfo(nodes)",
    ...showing(shot),
    "",
    ...viewing(shot),
    `const ${kind} = yield* WorkflowImage.${kind}(view, {`,
    ...indented(options),
    "})",
    `yield* fs.writeFile${isSvg ? "String" : ""}(${q(outOf(shot))}, ${kind})`
  ]
  return Array.join(
    [
      `import { NodeRuntime, NodeServices } from "@effect/platform-node"`,
      `import { Effect, FileSystem, Schema } from "effect"`,
      `import { ${Array.join(parts, ", ")} } from "effect-comfy/draw"`,
      `import { EditorWorkflow, NodeSpec${isResult ? ", PngMetadata" : ""} } from "effect-comfy/workflow"`,
      "",
      "const parse = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown))",
      "const parseNodes = Schema.decodeEffect(Schema.fromJsonString(NodeSpec.ObjectInfo))",
      "",
      "const program = Effect.gen(function* () {",
      ...indented(body),
      "})",
      "",
      "program.pipe(",
      "  Effect.provide(WorkflowImage.layer),",
      "  Effect.provide(NodeServices.layer),",
      "  NodeRuntime.runMain",
      ")"
    ],
    "\n"
  )
}

/** All that it takes to run one. */
export const install =
  "npm install effect-comfy effect @effect/platform-node @effect-diagram/render @effect-diagram/scene @effect-diagram/text @resvg/resvg-wasm"
