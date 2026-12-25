/** The workflow of a program as ComfyUI's editor draws it, and on it how far a run is. */
import { Option, Schema } from "effect"
import { type Html, HtmlKeyboard } from "effect/ui/html"
import type { Doc, Level } from "../data/Doc.ts"
import type { Turn } from "../run/Recording.ts"
import { FrameOf } from "../viewer/Camera.ts"
import { type Handlers, Stage } from "../viewer/Stage.ts"
import { closeUp, find, type Focus, type Frame, frameOf, type Lighted, type World, worldOf } from "../viewer/world.ts"
import type { Graph as GraphOf } from "./Output.ts"

/** What someone looks at: a node up close, or whatever they moved the camera to. */
export const Look = Schema.Struct({ node: Schema.NullOr(Schema.String), moved: Schema.NullOr(FrameOf) })
export type Look = typeof Look.Type
export const whole: Look = { node: null, moved: null }

const docs = new WeakMap<Level, Doc>()
const none = { source: "", lines: [] }
const docOf = ({ level, lines: statements }: GraphOf): Doc => {
  const doc = docs.get(level) ?? {
    description: "",
    arrangement: "tidy",
    levels: [level],
    code: { typescript: { ...none, statements }, json: { ...none, statements } },
    classes: {}
  }
  docs.set(level, doc)
  return doc
}

const lighted = (world: World, node: string | null): Option.Option<Lighted> =>
  Option.map(find(world, node === null ? null : { node }), (found) => ({ found, input: undefined }))

export const Graph = <M>(
  h: Html.H<M>,
  options: {
    readonly graph: GraphOf
    readonly look: Look
    /** The node whose lines, or that itself, someone points at. */
    readonly pointed: string | null
    readonly turn: Turn | undefined
    readonly picture: string | undefined
    readonly isStale: boolean
    readonly handlers: Handlers<M>
    readonly onMove: (frame: Frame) => M
    readonly onLeaveAll: M
    readonly onRun: M
    readonly name: string
  }
) => {
  const { graph, look, pointed, ...rest } = options
  const world = worldOf(docOf(graph))
  const [outer] = world.levels
  const keys = HtmlKeyboard.shortcuts([{ key: "Escape", message: rest.onLeaveAll }])
  const focus: Focus | null = look.node === null ? null : { node: look.node }
  const frame =
    look.moved ?? Option.match(find(world, focus), { onNone: () => frameOf(outer), onSome: (found) => closeUp(found) })
  return h.div
    .class("program-graph canvas-scope")
    .on("keydown", (event) => keys(event))
    .children(
      Stage(h, {
        ...rest,
        world,
        frame,
        whole: frameOf(outer),
        drawn: [outer],
        inside: outer,
        chosen: lighted(world, look.node),
        pointed: lighted(world, pointed),
        // Its nodes stay where they are.
        from: undefined,
        onArrive: rest.onLeaveAll
      })
    )
}
