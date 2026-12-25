/**
 * A workflow as a picture to share. What the code says is what you get: each
 * option in it can be picked, and the nodes go to where the library puts them
 * then. A workflow that someone opens here takes the place of ours.
 */
import { Array, Option, Schema, String } from "effect"
import { Scene, Transition } from "effect-diagram"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { FileDrop } from "effect/ui/kit"
import { type Between, Moving } from "../../diagram/Moving.ts"
import { named } from "../../diagram/named.ts"
import { Download, Draw } from "../../export/commands.ts"
import { Settings, usual } from "../../export/Settings.ts"
import { accepted } from "../../open/files.ts"
import { Button } from "../../ui/Button.ts"
import { Choice } from "../../ui/Choice.ts"
import { CodeToken, lineOf } from "../../ui/Code.ts"
import { CopyText } from "../../ui/CopyText.ts"
import { Files } from "../../ui/Files.ts"
import { Icon } from "../../ui/Icon.ts"
import { addressed } from "./addressed.ts"
import { type Field, fields, optionsOf } from "./choices.ts"
import { Piece, type Pieces, shell, sourceOf, typescript, written } from "./code.ts"
import { layer, OpenFile, WarmUp } from "./commands.ts"
import { Drawn, Subject } from "./Drawn.ts"

const Picture = Schema.declare(Scene.isScene)
const isSettings = Schema.is(Settings)

const Message = UiSchema.TaggedEnum({
  /** Someone comes near to what takes a while to load. */
  Woke: {},
  Picked: { field: Schema.Literals(fields), value: Schema.String },
  Drew: { scene: Picture },
  Failed: { reason: Schema.String },
  PickedFile: { file: Schema.instanceOf(File) },
  Opened: { subject: Subject },
  ClickedSave: {},
  Saved: {},
  OpenedTab: { name: Schema.String },
  ClickedCopy: {}
})

const inEditor = "draw.ts"
const inShell = "Command line"

/** How the first picture is drawn, which came with the page. */
const settingsOf = ({ pictures, title }: Subject): Settings => ({ ...usual(title, pictures.length > 0), size: "og" })

const drawing = ({ editor, pictures }: Subject, settings: Settings) =>
  Draw.make({ editor, pictures, settings }).pipe(
    Command.match({
      onSuccess: ({ drawn: { scene } }) =>
        Message.Drew({
          scene: named(
            Option.match(Array.head(pictures), { onNone: () => scene, onSome: ({ href }) => addressed(scene, href) })
          )
        }),
      onFailure: ({ reason }) => Message.Failed({ reason })
    })
  )

const flies: Between = (from, to) => Transition.between(from, to, { duration: 900 })

/** How many pixels high the names of the nodes are, in a picture of its own size. */
const labelIn = ({ groups = [], marks }: Scene.Scene): Option.Option<number> =>
  Option.map(
    Array.findFirst(marks, (mark) =>
      mark._tag === "Text" && String.startsWith(mark.part ?? "", "node-") ? Option.some(mark) : Option.none()
    ),
    ({ font, group }) => {
      const scaleOf = (id: string | undefined): number => {
        const found = groups.find((each) => each.id === id)
        return found === undefined ? 1 : (found.transform?.[0] ?? 1) * scaleOf(found.parent)
      }
      return Math.round(font.size * scaleOf(group))
    }
  )

const factsOf = (scene: Scene.Scene): string => {
  const size = `${scene.width} \u{d7} ${scene.height}`
  return Option.match(labelIn(scene), {
    onNone: () => size,
    onSome: (pixels) => `${size}, with labels ${pixels} pixels high`
  })
}

export const PosterNoDeps = Html.component({
  name: "Poster",
  props: Drawn,
  // The page says what the first ones are. A model with a drawing in it can't be sent along with what the server wrote.
  model: Schema.Struct({
    /** What someone opened in place of the first one. */
    opened: Schema.optional(Subject),
    settings: Settings,
    /** The last picture that was drawn here. */
    drew: Schema.optional(Picture),
    version: Schema.Int,
    tab: Schema.String,
    problem: Schema.NullOr(Schema.String),
    isSaved: Schema.Boolean,
    /** Whether what draws was told to load. */
    isAwake: Schema.Boolean
  }),
  message: Message
}).make({
  init: ({ props }) => ({
    settings: settingsOf(props.subject),
    version: 0,
    tab: inEditor,
    problem: null,
    isSaved: false,
    isAwake: false
  }),
  update: {
    Woke: ($) =>
      $.model.isAwake
        ? $.model
        : $.evolve({ isAwake: true }).run(WarmUp.make({ editor: $.props.subject.editor }).pipe(Command.asNoop)),
    Picked: ($, { field, value }) => {
      const settings = { ...$.model.settings, [field]: value }
      return isSettings(settings)
        ? $.evolve({ settings, isSaved: false }).run(drawing($.model.opened ?? $.props.subject, settings))
        : $.model
    },
    Drew: ($, { scene }) => $.evolve({ drew: scene, version: $.model.version + 1, problem: null }),
    Failed: ($, { reason }) => $.evolve({ problem: reason }),
    PickedFile: ($, { file }) =>
      $.evolve({ problem: null, isSaved: false }).run(
        OpenFile.make({ file }).pipe(
          Command.match({
            onSuccess: (subject) => Message.Opened({ subject }),
            onFailure: ({ reason }) => Message.Failed({ reason })
          })
        )
      ),
    Opened: ($, { subject }) => {
      const { arrangement, colors, look, size } = $.model.settings
      const settings: Settings = { ...settingsOf(subject), arrangement, colors, look, size }
      return $.evolve({ opened: subject, settings }).run(drawing(subject, settings))
    },
    ClickedSave: ($) => {
      const { drew = $.props.scene, opened = $.props.subject, settings } = $.model
      const { editor, pictures } = opened
      return $.evolve({ isSaved: false, problem: null }).run(
        Download.make({
          editor,
          pictures,
          settings,
          format: "png",
          pixels: { width: 2 * drew.width, height: 2 * drew.height },
          holdsWorkflow: true
        }).pipe(
          Command.match({
            onSuccess: () => Message.Saved(),
            onFailure: ({ reason }) => Message.Failed({ reason })
          })
        )
      )
    },
    Saved: ($) => $.evolve({ isSaved: true }),
    OpenedTab: ($, { name }) => $.evolve({ tab: name }),
    ClickedCopy: ($) => {
      const { opened = $.props.subject, settings, tab } = $.model
      const isShell = tab === inShell
      const pieces = isShell ? shell(`${opened.title}.json`) : typescript($.props.code.lines, opened.title)
      return $.run(CopyText.make({ text: sourceOf(pieces, settings, isShell) }).pipe(Command.asNoop))
    }
  },
  view: (
    h,
    { drew: scene = h.props.scene, isSaved, opened: subject = h.props.subject, problem, settings, tab, version }
  ) => {
    const isDrawing = h.isRunning(Draw) || h.isRunning(OpenFile)
    const isSaving = h.isRunning(Download)
    const isCopied = h.isRunning(CopyText)

    const Pick = (field: Field, isShell: boolean) =>
      Choice(h, {
        key: `${field} ${isShell}`,
        props: {
          name: field,
          look: "code",
          value: settings[field],
          shown: written(settings, field, isShell),
          options: Array.map(optionsOf(field), ({ code, note, value }) => ({
            value,
            label: isShell ? String.replace(code, "()", "") : code,
            note
          }))
        },
        onEmit: { Picked: ({ value }) => Message.Picked({ field, value }) }
      })
    const Written = (pieces: Pieces, isShell: boolean) =>
      h.pre.class("code").children(
        h.code.children(
          Array.flatMap(pieces, (line) => [
            lineOf(
              h,
              Array.flatMap(line, (piece) => (Piece.$is("Word")(piece) ? [piece.token] : []))
            ).children(
              Array.map(
                line,
                Piece.$match({
                  Word: ({ token }) => CodeToken(h, token),
                  Pick: ({ field }) => Pick(field, isShell)
                })
              )
            ),
            "\n"
          ])
        )
      )

    return FileDrop(h, {
      key: "file",
      props: { accept: accepted },
      onEmit: {
        Picked: ({ files: [file] }) => (file === undefined ? undefined : Message.PickedFile({ file })),
        Rejected: () => Message.Failed({ reason: "Open one JSON file that ComfyUI saved, or one PNG that it made." })
      },
      view: ({ root, trigger }) =>
        root(h.div.class("poster")).children(
          h.div
            .class("poster-code")
            .on("pointerenter", Message.Woke())
            .on("focusin", Message.Woke())
            .children(
              Files(h, {
                key: "files",
                open: tab,
                files: [
                  { name: inEditor, body: Written(typescript(h.props.code.lines, subject.title), false) },
                  { name: inShell, body: Written(shell(`${subject.title}.json`), true) }
                ],
                onOpen: (name) => Message.OpenedTab({ name }),
                extra: h.button
                  .class("files-copy")
                  .attrs({ type: "button", "aria-label": isCopied ? "Copied" : "Copy the code" })
                  .on("click", Message.ClickedCopy())
                  .children(Icon(h, isCopied ? "check" : "copy"))
              })
            ),
          h.div
            .class("poster-stage")
            .style({ "--shape": `${scene.width} / ${scene.height}` })
            .attr("aria-busy", isDrawing ? "true" : undefined)
            .children(
              Moving(h, {
                key: "picture",
                props: { scene, version, between: flies, scheme: "dark", label: scene.description ?? subject.title }
              })
            ),
          h.div.class("poster-does").children(
            h.div
              .class("poster-buttons")
              .children(
                Button(h, { onPress: Message.ClickedSave() }).disabled(isSaving).children("Save as PNG"),
                trigger(h.button.class("button button-outline")).children("Open one of yours")
              ),
            h.p
              .class(problem !== null && "problem")
              .attr("role", "status")
              .children(
                problem ?? (isSaved ? "Saved. Drop the file on ComfyUI, and the workflow opens." : `${factsOf(scene)}.`)
              )
          )
        )
    })
  }
})

export const Poster = Component.provide(PosterNoDeps, layer, {
  onFailure: () => Message.Failed({ reason: "This browser did not start what draws the picture." })
})
