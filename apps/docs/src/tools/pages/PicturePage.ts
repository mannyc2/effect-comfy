/**
 * A workflow as a picture for a README, a post or a talk. One is there at once,
 * and whatever someone sets, the command and the code under it draw the same.
 */
import { Array, Effect, Option, Schema, Stream } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, Head, Router, Subscription, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { linesOf } from "../../engine/tokens.ts"
import { shellLines } from "../../engine/shell.ts"
import { Picture as Shown } from "../../export/commands.ts"
import { Settings, usual } from "../../export/Settings.ts"
import { ChooseFile } from "../../open/ChooseFile.ts"
import { Place } from "../../open/Place.ts"
import { DocsRoute, PictureRoute } from "../../routes.ts"
import { buttonClass } from "../../ui/Button.ts"
import { CodeBlock } from "../../ui/Code.ts"
import { CopyButton } from "../../ui/CopyButton.ts"
import { Files } from "../../ui/Files.ts"
import { Sample } from "../../ui/Sample.ts"
import { actionOf, readmeOf } from "../picture/build.ts"
import { CommandLine } from "../picture/CommandLine.ts"
import { Heard, layer as heardLayer, Told } from "../picture/Heard.ts"
import { Panel } from "../picture/Panel.ts"
import { install, programOf } from "../picture/program.ts"
import { GetStill, GetSubject } from "../picture/queries.ts"
import { type Shot, shotOf } from "../picture/shot.ts"
import type { Still, Subject } from "../picture/Subject.ts"
import { whyNot } from "../opensFirst.ts"
import { Which } from "../Which.ts"

const Message = UiSchema.TaggedEnum({
  Picked: { id: Schema.String },
  Told: { told: Told },
  OpenedFile: { name: Schema.String }
})

const action = "pictures.yml"
const readme = "README.md"
const code = "draw.ts"

const inShell = (source: string) => ({ source, lines: shellLines(source) })

export const PictureNoDeps = Html.component({
  name: "Picture",
  props: Schema.Struct({ route: PictureRoute }),
  model: Schema.Struct({
    /** What the panel asked for last, and of which workflow. */
    asked: Schema.NullOr(
      Schema.Struct({ of: Schema.optional(Schema.String), settings: Settings, pictures: Schema.Array(Shown) })
    ),
    size: Schema.NullOr(Schema.Struct({ width: Schema.Finite, height: Schema.Finite })),
    saved: Schema.NullOr(Told),
    file: Schema.String
  }),
  message: Message,
  queries: {
    still: {
      query: GetStill,
      args: ({
        props: {
          route: { search }
        }
      }) => (search.of === undefined ? {} : undefined)
    },
    subject: {
      query: GetSubject,
      args: ({
        props: {
          route: { search }
        }
      }) => (search.of === undefined ? undefined : { id: search.of })
    }
  }
}).make({
  init: () => ({ asked: null, size: null, saved: null, file: action }),
  update: {
    Picked: ($, { id }) =>
      $.run(Router.push(DocsRoute, DocsRoute.Picture({ search: { of: id } })).pipe(Command.asNoop)),
    Told: ($, { told }) => {
      const { of } = $.props.route.search
      return Told.match(told, {
        Asked: ({ pictures, settings }) =>
          $.evolve({
            asked: { of, settings, pictures },
            // Another picture is not the one that was saved.
            saved: null
          }),
        Drew: ({ size }) => $.evolve({ size }),
        Saved: () => $.evolve({ saved: told })
      })
    },
    OpenedFile: ($, { name }) => $.evolve({ file: name })
  },
  subscriptions: () => [
    Subscription.make("panel", "all", () =>
      Stream.unwrap(Effect.map(Heard, ({ told }) => Stream.map(told, (each) => Message.Told({ told: each }))))
    )
  ],
  head: () => [Head.title("A picture of your workflow")],
  view: (h, { asked, file, saved, size }) => {
    const { of } = h.props.route.search
    const { still, subject: found } = h.queries
    const first: Still | undefined = of === undefined && AsyncResult.isSuccess(still) ? still.value : undefined
    const subject: Subject | undefined =
      first?.subject ?? (of !== undefined && AsyncResult.isSuccess(found) ? found.value : undefined)
    const isMissing = of !== undefined && AsyncResult.isFailure(found)

    const Build = (shot: Shot) => {
      const files = [
        { name: action, source: actionOf(shot) },
        { name: readme, source: readmeOf(shot) },
        { name: code, source: programOf(shot) }
      ]
      const text = Array.join(
        Array.map(
          Array.filter(files, ({ name }) => name === file),
          ({ source }) => source
        ),
        ""
      )
      return Files(h, {
        key: "build",
        open: file,
        files: Array.map(files, ({ name, source }) => ({
          name,
          body: CodeBlock(h, { source, lines: name === code ? linesOf(source, []) : shellLines(source) })
        })),
        onOpen: (name) => Message.OpenedFile({ name }),
        extra: CopyButton(h, { key: "copy", props: { text, name: `Copy ${file}`, look: "icon" } })
      })
    }
    const shots = Option.map(Option.fromUndefinedOr(subject), (each) => {
      const firstAsked = { settings: usual(each.title, each.pictures.length > 0), pictures: each.pictures }
      const now = asked !== null && asked.of === of ? asked : firstAsked
      return {
        first: shotOf(each, firstAsked),
        shot: shotOf(each, now, { saved: saved ?? undefined, size: size ?? undefined })
      }
    })
    return h.div.class("picture-page").children(
      h.header
        .class("picture-head")
        .children(
          h.div.children(
            h.h1("A picture of your workflow"),
            h.p.class("picture-lead").children(
              "For a README, a post or a talk. Drop your file anywhere, a JSON that ComfyUI saved or a picture that it made. It stays in this browser."
            )
          ),
          h.div.class("picture-which").children(
            subject !== undefined && h.p.children(
                "This one is ",
                Which(h, {
                  key: "which",
                  props: { id: subject.id, title: subject.title },
                  onEmit: { Picked: ({ id }) => Message.Picked({ id }) }
                })
              ),
            ChooseFile(h, { key: "choose", props: { class: buttonClass() }, slots: { inside: "Choose a file" } })
          )
        ),
      h.div.class("picture-stage canvas-scope").attr("data-opens-files", "").children(
        subject !== undefined
          ? Panel(h, {
              key: subject.id,
              props: { subject, ...(first !== undefined && { first: { about: first.about, drawn: first.drawn } }) }
            })
          : isMissing
            ? h.div
                .key("missing")
                .class("picture-missing")
                .children(
                  h.p
                    .class("picture-why")
                    .attr("role", "status")
                    .children(whyNot(AsyncResult.error(found))),
                  Place(h, { key: "place" })
                )
            : h.p.key("wait").class("picture-wait").attr("role", "status").children("Reading the workflow")
      ),
      ...Array.flatMap(Array.fromOption(shots), ({ first: before, shot }) => [
        CommandLine(h, { shot, first: before }),
        h.section
          .class("picture-build")
          .attr("aria-labelledby", "build")
          .children(
            h.div
              .class("picture-words")
              .children(
                h.h2.attr("id", "build").children("Have your repository draw them"),
                h.p.children(
                  "With this in ",
                  h.code(".github/workflows"),
                  " and your workflows in a folder, GitHub draws each one again whenever it changes, as it is set here. What your README shows is always what the file has."
                ),
                h.p.children(
                  "A workflow’s file has values without their names, so give the build your ComfyUI’s list of nodes, once and whenever you install new ones:"
                ),
                Sample(h, {
                  key: "nodes",
                  props: {
                    code: inShell("npx effect-comfy-cli get-object-info > object_info.json")
                  }
                }),
                file === code &&
                  h.div.key("install").children(
                    h.p.children("The program needs these:"),
                    Sample(h, { key: "install", props: { code: inShell(install) } })
                  )
              ),
            Build(shot)
          )
      ])
    )
  }
})

export const Picture = PictureNoDeps.pipe(
  Component.provide([GetStill.layer, GetSubject.layer, heardLayer])
)
