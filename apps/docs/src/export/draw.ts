/** Draws workflows, for the worker. All of `effect-comfy/draw` that the site loads for this is behind it. */
import { Array, Cache, Effect, Option, Record, String } from "effect"
import { Backdrop, Frame, Layout, Look, Theme, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { EditorWorkflow } from "effect-comfy/workflow"
import { CannotDraw, Drawing, type Shown, type Subject } from "./Drawing.ts"
import {
  type Arrangement,
  type Colors,
  type Ground,
  type LookName,
  Part,
  type Settings,
  type SizeName
} from "./Settings.ts"

const layouts: Readonly<Record<Arrangement, Layout.Layout>> = {
  tidy: Layout.tidy,
  steps: Layout.steps,
  rows: Layout.rows,
  cards: Layout.cards,
  saved: Layout.saved
}

const looks: Readonly<Record<LookName, Look.Look>> = {
  nodes2: Look.nodes2,
  classic: Look.classic,
  overview: Look.overview
}

const themes: Readonly<Record<Colors, Theme.Theme>> = { dark: Theme.dark, light: Theme.light }

const sizes: Readonly<Record<SizeName, Frame.Size | undefined>> = { fit: undefined, ...Frame.sizes }

type Pictures = Readonly<Record<string, WorkflowView.Picture>>

/** A part of a workflow has the picture behind it that all of the workflow made. */
const behind = (made: Option.Option<WorkflowView.Picture>): Backdrop.Backdrop => ({
  painting: (pen, scenery) =>
    Backdrop.picture().painting(pen, { ...scenery, result: Option.orElse(scenery.result, () => made) })
})

const frames: Readonly<Record<Ground, (title: string, pictures: Pictures) => Frame.Frame>> = {
  picture: (title, pictures) => Frame.window({ title, backdrop: behind(Array.head(Record.values(pictures))) }),
  aurora: (title) => Frame.window({ title, backdrop: Backdrop.aurora() }),
  gradient: (title) => Frame.window({ title, backdrop: Backdrop.gradient() }),
  dots: (title) => Frame.window({ title, backdrop: Backdrop.dots }),
  blueprint: (title) => Frame.window({ title, backdrop: Backdrop.blueprint }),
  canvas: () => Frame.none,
  nothing: () => Frame.transparent
}

const refused = <A, E extends { readonly message: string }, R>(self: Effect.Effect<A, E, R>) =>
  Effect.mapError(self, ({ message }) => new CannotDraw({ reason: message }))

const optionsOf = (
  { arrangement, ground, look, size, title }: Omit<Settings, "colors">,
  view: WorkflowView.WorkflowView,
  pictures: Pictures
) => {
  const inside = Option.map(view.inside, (each) => each.title)
  const shown = Array.filter([title, ...Option.toArray(inside)], (each) => each !== "")
  return {
    layout: layouts[arrangement],
    look: looks[look],
    size: sizes[size],
    frame: frames[ground](Array.join(shown, " \u{203a} "), pictures)
  }
}

/** A file that is no picture is left out. */
const picturesOf = (shown: ReadonlyArray<Shown>): Pictures =>
  Record.fromEntries(
    Array.getSomes(
      Array.map(shown, ({ bytes, node }) =>
        Option.map(WorkflowView.picture(bytes), (picture) => [node, picture] as const)
      )
    )
  )

/** What says where the nodes go. The rest is drawn on the same places, without looking for them again. */
interface Plan extends Pick<Subject, "editor" | "specs"> {
  readonly settings: Omit<Settings, "colors">
  readonly pictures: Pictures
}

const planOf = ({ editor, settings: { colors: _, ...settings }, specs }: Subject, pictures: Pictures): Plan => {
  const isWindow = settings.ground !== "canvas" && settings.ground !== "nothing"
  return {
    editor,
    specs,
    settings: {
      ...settings,
      // Of the window only whether it has a bar.
      title: settings.title === "" ? "" : "-",
      ground: isWindow ? "dots" : settings.ground
    },
    // And of a picture only its size.
    pictures: Record.map(pictures, ({ height, width }) => ({ mime: "image/png", data: "", width, height }))
  }
}

const viewOf = Effect.fnUntraced(function* ({ editor, pictures, settings, specs }: Plan) {
  const workflow = yield* EditorWorkflow.decode(editor)
  const view = yield* Part.match(settings.part, {
    Whole: () => WorkflowView.make(workflow, specs),
    Group: ({ title }) => WorkflowView.makePart(workflow, specs, [title]),
    Inside: ({ id }) => WorkflowView.makeInside(workflow, specs, id)
  })
  const pictured = WorkflowView.withPictures(view, pictures)
  const isAlone = Array.every(view.nodes, (node) => WorkflowView.isNote(node))
  return settings.notes || settings.arrangement === "saved" || isAlone ? pictured : WorkflowView.withoutNotes(pictured)
})

export const layer = Drawing.toLayer(
  Effect.gen(function* () {
    const places = yield* Cache.make({
      capacity: 12,
      lookup: Effect.fnUntraced(function* (plan: Plan) {
        const view = yield* refused(viewOf(plan))
        return yield* refused(WorkflowImage.place(view, optionsOf(plan.settings, view, plan.pictures)))
      })
    })
    const placed = Effect.fnUntraced(function* (subject: Subject) {
      const pictures = picturesOf(subject.shown)
      const view = WorkflowView.withPictures(yield* Cache.get(places, planOf(subject, pictures)), pictures)
      const { colors, ...settings } = subject.settings
      return { view, options: { ...optionsOf(settings, view, pictures), theme: themes[colors], layout: Layout.saved } }
    })
    return Drawing.of({
      Classes: ({ editor }) =>
        Effect.map(refused(EditorWorkflow.decode(editor)), (workflow) => EditorWorkflow.classTypes(workflow)),
      Read: Effect.fnUntraced(function* ({ editor, specs }) {
        const workflow = yield* refused(EditorWorkflow.decode(editor))
        const { groups, links, nodes } = yield* refused(WorkflowView.make(workflow, specs))
        const feeding = new Set(Array.map(links, ({ from }) => from.nodeId))
        return {
          groups: Array.dedupe(
            Array.filter(
              Array.map(groups, ({ title }) => title),
              (title) => String.trim(title) !== ""
            )
          ),
          subgraphs: Array.map(
            Array.filter(nodes, ({ kind }) => kind === "Subgraph"),
            ({ id, title }) => ({ id, title })
          ),
          hasNotes: Array.some(nodes, (node) => WorkflowView.isNote(node)),
          ends: Array.map(
            Array.filter(
              nodes,
              ({ id, inputs, mode }) =>
                mode === "Active" &&
                !feeding.has(id) &&
                Array.some(inputs, ({ type }) => type === "IMAGE" || type === "VIDEO")
            ),
            ({ id, title }) => ({ id, title })
          )
        }
      }),
      Draw: Effect.fnUntraced(function* (subject) {
        const { options, view } = yield* placed(subject)
        const scene = yield* refused(WorkflowImage.scene(view, options))
        return { scene, guessed: view.guessed }
      }),
      Write: Effect.fnUntraced(function* ({ holdsWorkflow, ...subject }) {
        const { options, view } = yield* placed(subject)
        const svg = yield* refused(WorkflowImage.svg(view, { ...options, embed: holdsWorkflow }))
        return { svg, workflow: view.workflow }
      })
    })
  })
)
