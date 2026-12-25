/**
 * A workflow as a picture. What the code says is what you get: each option in
 * it can be picked, and the nodes go to where the library puts them then.
 */
import { Array, Layer, Option, Schema, String } from "effect"
import { FetchHttpClient } from "effect/http"
import { Scene, Transition } from "effect-diagram"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { type Between, Moving } from "../../diagram/Moving.ts"
import { named } from "../../diagram/named.ts"
import { Draw } from "../../export/commands.ts"
import { Settings } from "../../export/Settings.ts"
import { addressed } from "../../picture/addressed.ts"
import { knowing } from "../../picture/known.ts"
import { Wake } from "../../picture/Wake.ts"
import * as Worker from "../../picture/worker.ts"
import { DocsRoute } from "../../routes.ts"
import type { Subject } from "../../tools/picture/Subject.ts"
import { Choice } from "../../ui/Choice.ts"
import { CodeToken, lineOf } from "../../ui/Code.ts"
import { CopyButton } from "../../ui/CopyButton.ts"
import { Files } from "../../ui/Files.ts"
import { type Field, fields, firstOf, optionsOf } from "./choices.ts"
import { Piece, type Pieces, shell, sourceOf, typescript, written } from "./code.ts"
import { Drawn } from "./Drawn.ts"

const Picture = Schema.declare(Scene.isScene)
const isSettings = Schema.is(Settings)

const Message = UiSchema.TaggedEnum({
  /** Someone comes near to what takes a while to load. */
  Woke: {},
  Picked: { field: Schema.Literals(fields), value: Schema.String },
  Drew: { scene: Picture },
  Failed: { reason: Schema.String },
  OpenedTab: { name: Schema.String }
})

const inEditor = "draw.ts"
const inShell = "Command line"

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

export const PosterNoDeps = Html.component({
  name: "Poster",
  props: Drawn,
  // The page says what the first ones are. A model with a drawing in it can't be sent along with what the server wrote.
  model: Schema.Struct({
    settings: Settings,
    /** The last picture that was drawn here. */
    drew: Schema.optional(Picture),
    version: Schema.Int,
    tab: Schema.String,
    problem: Schema.NullOr(Schema.String),
    /** Whether what draws was told to load. */
    isAwake: Schema.Boolean
  }),
  message: Message
}).make({
  init: ({ props }) => ({
    settings: firstOf(props.subject),
    version: 0,
    tab: inEditor,
    problem: null,
    isAwake: false
  }),
  update: {
    Woke: ($) =>
      $.model.isAwake
        ? $.model
        : $.evolve({ isAwake: true }).run(Wake.make({ editor: $.props.subject.editor }).pipe(Command.asNoop)),
    Picked: ($, { field, value }) => {
      const settings = { ...$.model.settings, [field]: value }
      return isSettings(settings) ? $.evolve({ settings }).run(drawing($.props.subject, settings)) : $.model
    },
    Drew: ($, { scene }) => $.evolve({ drew: scene, version: $.model.version + 1, problem: null }),
    Failed: ($, { reason }) => $.evolve({ problem: reason }),
    OpenedTab: ($, { name }) => $.evolve({ tab: name })
  },
  view: (h, { drew: scene = h.props.scene, problem, settings, tab, version }) => {
    const { code, subject } = h.props
    const Pick = (field: Field, isShell: boolean) =>
      Choice(h, {
        key: `${field} ${isShell}`,
        props: {
          name: field,
          look: "code",
          value: settings[field],
          shown: written(settings, field, isShell),
          options: Array.map(optionsOf(field), ({ code: called, note, value }) => ({
            value,
            label: isShell ? String.replace(called, "()", "") : called,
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
    const pieces = { [inEditor]: typescript(code.lines, subject.title), [inShell]: shell(subject.file) }
    const isShell = tab === inShell
    const source = sourceOf(isShell ? pieces[inShell] : pieces[inEditor], settings, isShell)

    return h.div.class("poster").children(
      h.div
        .class("poster-code")
        .on("pointerenter", Message.Woke())
        .on("focusin", Message.Woke())
        .children(
          Files(h, {
            key: "files",
            open: tab,
            files: [
              { name: inEditor, body: Written(pieces[inEditor], false) },
              { name: inShell, body: Written(pieces[inShell], true) }
            ],
            onOpen: (name) => Message.OpenedTab({ name }),
            extra: CopyButton(h, { key: "copy", props: { text: source, name: "Copy the code", look: "icon" } })
          }),
          h.p
            .class("poster-more", problem !== null && "problem")
            .attr("role", "status")
            .children(
              problem ?? [h.a.attr("href", DocsRoute.Picture.href({ search: {} })).children("Draw a workflow of yours")]
            )
        ),
      h.div
        .class("poster-stage")
        .attr("aria-busy", h.isRunning(Draw) ? "true" : undefined)
        .children(
          Moving(h, {
            key: "picture",
            props: { scene, version, between: flies, scheme: "dark", label: scene.description ?? subject.title }
          })
        )
    )
  }
})

export const Poster = Component.provide(
  PosterNoDeps,
  ({ subject }) =>
    Layer.mergeAll(Draw.layer, Wake.layer).pipe(
      Layer.provide([Worker.layer, FetchHttpClient.layer, knowing(subject.definitions)])
    ),
  { onFailure: () => Message.Failed({ reason: "This browser did not start what draws the picture." }) }
)
