/** The same picture from code: a program that reads the file and writes the picture. */
import { Array, Option } from "effect"
import { type Ground, Part } from "../../export/Settings.ts"
import { jsonOf as q } from "../../value/json.ts"
import { isOwn, isWindow, lacksResult, outOf, type Shot } from "./shot.ts"

const windowOn = (backdrop: string) => (title: string) =>
  `Frame.window({ title: ${q(title)}, backdrop: Backdrop.${backdrop} })`
const frames: Readonly<Record<Ground, (title: string) => string>> = {
  picture: windowOn("picture()"),
  aurora: windowOn("aurora()"),
  gradient: windowOn("gradient()"),
  dots: windowOn("dots"),
  blueprint: windowOn("blueprint"),
  canvas: () => "Frame.none",
  nothing: () => "Frame.transparent"
}

const indented = (lines: ReadonlyArray<string>): ReadonlyArray<string> =>
  Array.map(lines, (line) => (line === "" ? "" : `  ${line}`))

/** A group by its place in the file, for one whose title says too little. */
const groupAt = (index: number): ReadonlyArray<string> => [
  "const whole = yield* WorkflowView.make(workflow, specs)",
  "const group = yield* Effect.fromOption(",
  `  Array.findFirst(whole.groups, ({ index }) => index === ${index})`,
  ")",
  "const part = EditorWorkflow.pick(workflow, WorkflowView.partInGroup(whole, group))"
]

/** What to draw, and then what of it: with a picture on a node, and without the notes. */
const viewing = ({ group, lacksNotes, pictures, settings: { part } }: Shot): ReadonlyArray<string> => {
  const unnamed = Option.filter(group, ({ hasOwnTitle }) => !hasOwnTitle)
  const make = Part.guards.Inside(part)
    ? `makeInside(workflow, specs, ${q(part.id)})`
    : Option.match(group, {
        onNone: () => "make(workflow, specs)",
        onSome: ({ hasOwnTitle, title }) =>
          hasOwnTitle ? `makePart(workflow, specs, [${q(title)}])` : "make(part, specs)"
      })
  const before = Option.match(unnamed, { onNone: () => [], onSome: ({ index }) => groupAt(index) })
  const steps = [
    ...Array.map(
      Array.take(pictures, 1),
      ({ node }) =>
        (view: string) =>
          `WorkflowView.withPictures(${view}, { ${q(node)}: result })`
    ),
    ...(lacksNotes ? [(view: string) => `WorkflowView.withoutNotes(${view})`] : [])
  ]
  return Array.isReadonlyArrayNonEmpty(steps)
    ? [
        ...before,
        `const all = yield* WorkflowView.${make}`,
        `const view = ${Array.reduce(steps, "all", (view, step) => step(view))}`
      ]
    : [...before, `const view = yield* WorkflowView.${make}`]
}

export const programOf = (shot: Shot): string => {
  const { file, group, holdsWorkflow, pictures, scale, settings, title } = shot
  const { arrangement, colors, ground, look, size } = settings
  const parts = [
    ...(isWindow(settings) ? ["Backdrop"] : []),
    "Fonts",
    "Frame",
    "Layout",
    ...(look === "nodes2" ? [] : ["Look"]),
    ...(colors === "dark" ? [] : ["Theme"]),
    "WorkflowImage",
    "WorkflowView"
  ]
  const options = Array.join(
    [
      `layout: Layout.${arrangement}`,
      ...(look === "nodes2" ? [] : [`look: Look.${look}`]),
      ...(colors === "dark" ? [] : [`theme: Theme.${colors}`]),
      ...(size === "fit" ? [] : [`size: Frame.sizes.${size}`]),
      ...Array.map(Option.toArray(scale), (times) => `scale: ${times}`),
      ...(holdsWorkflow ? [] : ["embed: false"]),
      `frame: ${frames[lacksResult(shot) ? "gradient" : ground](title)}`
    ],
    ",\n  "
  )
  const body = [
    "const fs = yield* FileSystem.FileSystem",
    `const nodes = yield* parseNodes(yield* fs.readFileString("object_info.json"))`,
    "const specs = NodeSpec.fromObjectInfo(nodes)",
    `const bytes = yield* fs.readFile(${q(file)})`,
    `const found = yield* Workflow.fromBytes(bytes, { prefer: "editor" })`,
    // The page opens a file in the format that ComfyUI runs as well, and gives its nodes places.
    "const workflow = Workflow.isEditor(found)",
    "  ? found",
    `  : yield* EditorWorkflow.fromApi(found, specs, { nodeIds: "keep" })`,
    // The picture that a node shows is in a file of its own, or it is the one that has the workflow in it.
    ...Array.map(Array.take(pictures, 1), (picture) =>
      isOwn(shot)(picture)
        ? "const result = yield* Effect.fromOption(WorkflowView.picture(bytes))"
        : `const result = yield* Effect.fromOption(WorkflowView.picture(yield* fs.readFile(${q(picture.file)})))`
    ),
    "",
    ...viewing(shot),
    "const png = yield* WorkflowImage.png(view, options)",
    `yield* fs.writeFile(${q(outOf(shot))}, png)`
  ]
  return Array.join(
    [
      `import { NodeRuntime, NodeServices } from "@effect/platform-node"`,
      `import { ${Option.exists(group, ({ hasOwnTitle }) => !hasOwnTitle) ? "Array, " : ""}Effect, FileSystem, Layer, Schema } from "effect"`,
      `import { ${Array.join(parts, ", ")} } from "effect-comfy/draw"`,
      `import { EditorWorkflow, NodeSpec, Workflow } from "effect-comfy/workflow"`,
      "",
      `const options: WorkflowImage.Options = {\n  ${options}\n}`,
      "",
      "const parseNodes = Schema.decodeEffect(Schema.fromJsonString(NodeSpec.ObjectInfo))",
      "",
      "const program = Effect.gen(function* () {",
      ...indented(body),
      "})",
      "",
      "// Chinese, Japanese and Korean text needs a typeface of this machine.",
      "const Painter = Layer.unwrap(",
      "  Effect.map(Fonts.systemFiles, (files) => WorkflowImage.layerWith(files))",
      ")",
      "",
      "program.pipe(",
      "  Effect.provide(Painter),",
      "  Effect.provide(NodeServices.layer),",
      "  NodeRuntime.runMain",
      ")"
    ],
    "\n"
  )
}

/** All that it takes to run one. */
export const install =
  "npm install effect-comfy effect @effect/platform-node @effect-diagram/render @effect-diagram/scene @effect-diagram/text @resvg/resvg-wasm\nnpm pkg set type=module"
