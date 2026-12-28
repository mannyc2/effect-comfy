/** Draws workflows, for the worker. All of `effect-comfy/draw` that the site loads for this is behind it. */
import { Array, Cache, Effect, Option, Record, Result, String } from "effect"
import { Backdrop, Frame, Look, Theme, WorkflowImage, WorkflowView } from "effect-comfy/draw"
import { EditorWorkflow } from "effect-comfy/workflow"
import { CannotDraw, Drawing, type Shown, type Subject } from "./Drawing.ts"
import { layouts } from "../engine/placing.ts"
import { type Colors, type Ground, type LookName, Part, type Settings, type SizeName } from "./Settings.ts"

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

/** By the node that shows it. A file that is no picture is left out. */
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

/** The view of what is shown. Its `workflow` goes in the file, so for a part that has to be the part and no more. */
const partOf = Effect.fnUntraced(function* (workflow: EditorWorkflow.EditorWorkflow, { settings, specs }: Plan) {
  return yield* Part.match(settings.part, {
    Whole: () => WorkflowView.make(workflow, specs),
    Group: Effect.fnUntraced(function* ({ index }) {
      const all = yield* WorkflowView.make(workflow, specs)
      return yield* Option.match(
        Array.findFirst(all.groups, (group) => group.index === index),
        {
          onNone: () => new CannotDraw({ reason: "This workflow has no such group." }),
          onSome: (group) =>
            WorkflowView.make(EditorWorkflow.pick(workflow, WorkflowView.partInGroup(all, group)), specs)
        }
      )
    }),
    Inside: ({ id }) => WorkflowView.makeInside(EditorWorkflow.pick(workflow, { nodes: [id], groups: [] }), specs, id)
  })
})

const viewOf = Effect.fnUntraced(function* (plan: Plan) {
  const { editor, pictures, settings } = plan
  const view = yield* partOf(yield* EditorWorkflow.decode(editor), plan)
  const pictured = WorkflowView.withPictures(view, pictures)
  const [others, notes] = Array.partition(view.nodes, (node) =>
    WorkflowView.isNote(node) ? Result.succeed(node) : Result.fail(node)
  )
  const hasNotes = Array.isReadonlyArrayNonEmpty(notes) && Array.isReadonlyArrayNonEmpty(others)
  const isWhole = settings.notes || settings.arrangement === "saved" || !hasNotes
  return { hasNotes, view: isWhole ? pictured : WorkflowView.withoutNotes(pictured) }
})

/** A name as `comfy draw --only` compares it. */
const compared = (name: string): string => String.toLowerCase(String.trim(name))

/** A worker that cannot draw, and says why. Without an answer the page would wait for one. */
export const layerWithout = (reason: string) => {
  const why = new CannotDraw({ reason })
  return Drawing.toLayer({
    Classes: () => why,
    Read: () => why,
    Draw: () => why,
    Write: () => why
  })
}

export const layer = Drawing.toLayer(
  Effect.gen(function* () {
    const places = yield* Cache.make({
      capacity: 12,
      lookup: Effect.fnUntraced(function* (plan: Plan) {
        const { hasNotes, view } = yield* refused(viewOf(plan))
        const placed = yield* refused(WorkflowImage.place(view, optionsOf(plan.settings, view, plan.pictures)))
        return { hasNotes, view: placed }
      })
    })
    const placed = Effect.fnUntraced(function* (subject: Subject) {
      const pictures = picturesOf(subject.shown)
      const { hasNotes, view: bare } = yield* Cache.get(places, planOf(subject, pictures))
      const view = WorkflowView.withPictures(bare, pictures)
      const { colors, ...settings } = subject.settings
      return {
        view,
        options: { ...optionsOf(settings, view, pictures), theme: themes[colors], layout: layouts.saved },
        hasNotes,
        unread: Array.filter(
          Array.map(subject.shown, ({ node }) => node),
          (node) => !Record.has(pictures, node)
        )
      }
    })
    return Drawing.of({
      Classes: ({ editor }) =>
        Effect.map(refused(EditorWorkflow.decode(editor)), (workflow) => EditorWorkflow.classTypes(workflow)),
      Read: Effect.fnUntraced(function* ({ editor, specs }) {
        const workflow = yield* refused(EditorWorkflow.decode(editor))
        const { groups, links, nodes } = yield* refused(WorkflowView.make(workflow, specs))
        const feeding = new Set(Array.map(links, ({ from }) => from.nodeId))
        const names = Array.map(
          [...Array.flatMap(nodes, ({ id, title }) => [id, title]), ...Array.map(groups, ({ title }) => title)],
          (name) => compared(name)
        )
        return {
          groups: Array.map(
            Array.filter(groups, ({ title }) => String.trim(title) !== ""),
            ({ index, title }) => ({
              index,
              title,
              hasOwnTitle: Array.filter(names, (name) => name === compared(title)).length === 1
            })
          ),
          subgraphs: Array.map(
            Array.filter(nodes, ({ kind }) => kind === "Subgraph"),
            ({ id, title }) => ({ id, title })
          ),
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
        const { hasNotes, options, unread, view } = yield* placed(subject)
        const scene = yield* refused(WorkflowImage.scene(view, options))
        const absent = Array.filter(
          Array.map(subject.shown, ({ node }) => node),
          (node) => Option.isNone(WorkflowView.nodeFor(view, node))
        )
        return { scene, guessed: view.guessed, hasNotes, unread, absent }
      }),
      Write: Effect.fnUntraced(function* ({ holdsWorkflow, ...subject }) {
        const { options, view } = yield* placed(subject)
        const svg = yield* refused(WorkflowImage.svg(view, { ...options, embed: holdsWorkflow }))
        return { svg, workflow: view.workflow }
      })
    })
  })
)
