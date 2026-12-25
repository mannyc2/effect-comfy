/**
 * The export panel, for a page where a picture is there at once. The first one
 * came with the page, so what draws loads only for the next: some 2 MB of code
 * and typefaces, once someone comes near.
 */
import { Effect, Equal, Layer, Schema } from "effect"
import { FetchHttpClient } from "effect/http"
import { DiagramView } from "effect-diagram/ui"
import { Command, Component, Mount, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Copy, Download, Draw, HoldPicture } from "../../export/commands.ts"
import { About, Drawn } from "../../export/Drawing.ts"
import { ExportPanelNoDeps } from "../../export/ExportPanel.ts"
import { usual } from "../../export/Settings.ts"
import { knowing } from "../../picture/known.ts"
import { Wake } from "../../picture/Wake.ts"
import * as Worker from "../../picture/worker.ts"
import { Heard, Told } from "./Heard.ts"
import { Subject } from "./Subject.ts"

const Props = Schema.Struct({
  subject: Subject,
  /** Its first picture, if there is one already. */
  first: Schema.optional(Schema.Struct({ about: About, drawn: Drawn }))
})
type Props = typeof Props.Type

const own = Layer.mergeAll(Draw.layer, Download.layer, Copy.layer, HoldPicture.layer)

/** Two of the panel's commands, which tell the page what they were asked for. */
const telling = ({ first, subject: { pictures, title } }: Props) => {
  const asFirst = usual(title, pictures.length > 0)
  return Layer.mergeAll(
    Draw.toLayer(
      Effect.gen(function* () {
        const draw = yield* Draw
        const { tell } = yield* Heard
        return Effect.fnUntraced(function* (order) {
          yield* tell(Told.Asked({ settings: order.settings, pictures: order.pictures }))
          const isFirst = Equal.equals(order.settings, asFirst) && Equal.equals(order.pictures, pictures)
          const drew = first !== undefined && isFirst ? first : yield* draw(order)
          const { height, width } = drew.drawn.scene
          yield* tell(Told.Drew({ size: { width, height } }))
          return drew
        })
      })
    ),
    Download.toLayer(
      Effect.gen(function* () {
        const save = yield* Download
        const { tell } = yield* Heard
        return (order) => {
          const { format, holdsWorkflow, pixels } = order
          return Effect.andThen(save(order), tell(Told.Saved({ format, holdsWorkflow, pixels })))
        }
      })
    )
  )
}

/** Tells once the panel has a picture of its own. */
const WaitForPicture = Mount.make("WaitForPicture", {}, (root: HTMLElement) =>
  Effect.callback<void>((resume) => {
    const look = () => {
      if (root.querySelector(".export .export-picture") !== null) {
        resume(Effect.void)
      }
    }
    const watch = new MutationObserver(look)
    watch.observe(root, { childList: true, subtree: true })
    look()
    return Effect.sync(() => watch.disconnect())
  })
)

const Message = UiSchema.TaggedEnum({
  /** Someone comes near to what takes a while to load. */
  Woke: {},
  /** The panel shows the picture itself. */
  Showed: {},
  Failed: {}
})

const PanelNoDeps = Html.component({
  name: "ToolPanel",
  props: Props,
  model: Schema.Struct({ isAwake: Schema.Boolean, isShown: Schema.Boolean, hasFailed: Schema.Boolean }),
  message: Message
}).make({
  init: () => ({ isAwake: false, isShown: false, hasFailed: false }),
  update: {
    Woke: ($) =>
      $.model.isAwake
        ? $.model
        : $.evolve({ isAwake: true }).run(Wake.make({ editor: $.props.subject.editor }).pipe(Command.asNoop)),
    Showed: ($) => $.evolve({ isShown: true }),
    Failed: ($) => $.evolve({ hasFailed: true })
  },
  view: (h, { hasFailed, isShown }) => {
    const {
      first,
      subject: { editor, pictures, title }
    } = h.props
    const scene = first?.drawn.scene
    return h.div
      .class("picture-panel")
      .on("pointerenter", Message.Woke())
      .on("focusin", Message.Woke())
      .onMount(WaitForPicture().pipe(Mount.map(() => Message.Showed())))
      .children(
        ExportPanelNoDeps(h, { key: "panel", props: { title, editor, pictures } }),
        // The panel draws in the browser only. This is what it will show, until it does.
        scene !== undefined &&
          !isShown &&
          h.div
            .key("first")
            .class("picture-first")
            .children(
              h.div
                .class("export-picture")
                .style({ "--ratio": `${scene.width / scene.height}`, "--width": `${scene.width}px` })
                .children(DiagramView(h, scene, { scheme: "dark", label: scene.description }))
            ),
        hasFailed &&
          h.p
            .key("failed")
            .class("picture-failed")
            .attr("role", "alert")
            .children("This browser did not start what draws the picture.")
      )
  }
})

export const Panel = Component.provide(
  PanelNoDeps,
  (props) =>
    Layer.mergeAll(telling(props).pipe(Layer.provideMerge(own)), Wake.layer).pipe(
      Layer.provide([Worker.layer, FetchHttpClient.layer, knowing(props.subject.definitions)])
    ),
  { onFailure: () => Message.Failed() }
)
