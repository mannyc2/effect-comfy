import { assert, layer } from "@effect/vitest"
import { Array, Effect, Layer, Option } from "effect"
import { Backdrop, Frame, Layout, Look, Theme, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { Samples } from "effect-comfy/testing"
import { EditorWorkflow } from "effect-comfy/workflow"
import { RpcTest } from "effect/rpc"
import { Drawing, type Subject } from "../../src/export/Drawing.ts"
import { Part, type Settings, usual } from "../../src/export/Settings.ts"
import { editor, fonts, handlers, pictureOf, specs } from "./samples.ts"

/** What the worker answers, by a worker that has drawn nothing yet. */
const drawer = RpcTest.makeClient(Drawing)

const subject = (change: Partial<Settings> = {}, rest: Partial<Subject> = {}): Subject => ({
  editor,
  specs,
  shown: [],
  settings: { ...usual("cat", false), ...change },
  ...rest
})

const imagesOf = (marks: ReadonlyArray<{ readonly _tag: string }>) =>
  Array.filter(marks, ({ _tag }) => _tag === "Image").length

const dotted = (title: string) => Frame.window({ title, backdrop: Backdrop.dots })

// A change to the settings, and what it is for the library. Without one it draws the workflow without its notes.
const cases: ReadonlyArray<
  readonly [name: string, change: Partial<Settings>, options: WorkflowImage.Options & { readonly hasNotes?: boolean }]
> = [
  ["the usual", {}, {}],
  ["light", { colors: "light" }, { theme: Theme.light }],
  ["picture", { ground: "picture" }, { frame: Frame.window({ title: "cat", backdrop: Backdrop.picture() }) }],
  ["canvas", { ground: "canvas" }, { frame: Frame.none }],
  ["nothing", { ground: "nothing" }, { frame: Frame.transparent }],
  ["another title", { title: "Another cat" }, { frame: dotted("Another cat") }],
  ["no title", { title: "" }, { frame: dotted("") }],
  ["classic", { look: "classic" }, { look: Look.classic }],
  ["overview", { look: "overview" }, { look: Look.overview }],
  ["square", { size: "square" }, { size: Frame.sizes.square }],
  [
    "vertical, nothing behind it",
    { size: "vertical", ground: "nothing" },
    { frame: Frame.transparent, size: Frame.sizes.vertical }
  ],
  ["vertical", { size: "vertical" }, { size: Frame.sizes.vertical }],
  ["rows", { arrangement: "rows" }, { layout: Layout.rows }],
  ["notes", { notes: true }, { hasNotes: true }],
  ["as saved", { arrangement: "saved" }, { hasNotes: true, layout: Layout.saved }]
]

layer(Layer.merge(handlers, fonts))("the drawing worker", (it) => {
  it.effect("tells what a workflow has that there is something to set for", () =>
    Effect.gen(function* () {
      const { Classes, Read } = yield* drawer
      assert.include(yield* Classes({ editor }), "KSampler")
      assert.deepStrictEqual(yield* Read({ editor, specs }), {
        groups: ["Prompts"],
        subgraphs: [],
        hasNotes: true,
        ends: [{ id: "9", title: "Save Image" }]
      })
      const { subgraphs } = yield* Read({ editor: Samples.subgraphEditor, specs })
      assert.strictEqual(subgraphs.length, 1)
    })
  )

  it.effect.each(cases)("draws on the places it kept what the library draws from nothing: %s", ([, change, more]) =>
    Effect.gen(function* () {
      const { Draw } = yield* drawer
      const shown = [{ node: "9", bytes: pictureOf(64, 48) }]
      yield* Draw(subject({ ground: "dots" }, { shown }))
      const { scene } = yield* Draw(subject({ ground: "dots", ...change }, { shown }))
      const view = WorkflowView.withPictures(yield* WorkflowView.make(yield* EditorWorkflow.decode(editor), specs), {
        "9": Option.getOrThrow(WorkflowView.picture(pictureOf(64, 48)))
      })
      const { hasNotes = false, ...options } = more
      assert.deepStrictEqual(
        scene,
        yield* WorkflowImage.scene(hasNotes ? view : WorkflowView.withoutNotes(view), {
          layout: Layout.tidy,
          frame: dotted("cat"),
          ...options
        })
      )
    })
  )

  it.effect("makes room for a picture of another size", () =>
    Effect.gen(function* () {
      const { Draw } = yield* drawer
      const [none, wide, tall] = yield* Effect.forEach(
        [[], [{ node: "9", bytes: pictureOf(640, 160) }], [{ node: "9", bytes: pictureOf(160, 640) }]],
        (shown) => Draw(subject({ ground: "dots" }, { shown }))
      )
      assert.deepStrictEqual(
        Array.map([none, wide, tall], (drawn) => imagesOf(drawn?.scene.marks ?? [])),
        [0, 1, 1]
      )
      assert.notDeepEqual(wide?.scene.marks, tall?.scene.marks)
    })
  )

  it.effect("draws a part, and gives away no more than that part", () =>
    Effect.gen(function* () {
      const { Draw, Write } = yield* drawer
      const part = Part.cases.Group.make({ title: "Prompts" })
      const shown = [{ node: "9", bytes: pictureOf(64, 48) }]
      const { svg, workflow } = yield* Write({ ...subject({ part }, { shown }), holdsWorkflow: true })
      assert.deepStrictEqual(
        Array.map(workflow.nodes, ({ type }) => type),
        ["CLIPTextEncode", "CLIPTextEncode"]
      )
      assert.notInclude(svg, "KSampler")
      // The node with the picture is not in it, but its colors still are.
      const { scene } = yield* Draw(subject({ part, ground: "picture" }, { shown }))
      assert.strictEqual(imagesOf(scene.marks), 1)
    })
  )

  it.effect("puts the workflow in an SVG only when asked", () =>
    Effect.gen(function* () {
      const { Write } = yield* drawer
      const held = yield* Write({ ...subject(), holdsWorkflow: true })
      const bare = yield* Write({ ...subject(), holdsWorkflow: false })
      assert.include(held.svg, "Read me first")
      assert.notInclude(bare.svg, "Read me first")
    })
  )

  it.effect("says why there is no picture", () =>
    Effect.gen(function* () {
      const { Draw } = yield* drawer
      const { _tag, reason } = yield* Effect.flip(Draw(subject({}, { editor: { nodes: "none" } })))
      assert.strictEqual(_tag, "CannotDraw")
      assert.isNotEmpty(reason)
      const missing = subject({ part: Part.cases.Group.make({ title: "No such group" }) })
      assert.include((yield* Effect.flip(Draw(missing))).reason, "No such group")
    })
  )
})
