/**
 * A workflow as a picture for a README, a post or a talk. One is there at once,
 * and whatever someone sets, the command and the code under it draw the same.
 */
import { Array, Option, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Component, Head, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { linesOf } from "../../engine/tokens.ts"
import { shellLines } from "../../engine/shell.ts"
import { Chosen } from "../../export/Chosen.ts"
import { ExportPanel } from "../../export/ExportPanel.ts"
import { ChooseFile } from "../../open/ChooseFile.ts"
import { Place } from "../../open/Place.ts"
import { PictureRoute } from "../../routes.ts"
import { buttonClass } from "../../ui/Button.ts"
import { CodeBlock } from "../../ui/Code.ts"
import { CopyButton } from "../../ui/CopyButton.ts"
import { Sample } from "../../ui/Sample.ts"
import { Tabs } from "../../ui/Tabs.ts"
import { actionFile, actionOf, readmeOf } from "../picture/build.ts"
import { CommandLine } from "../picture/CommandLine.ts"
import { install, programOf } from "../picture/program.ts"
import { GetStill, GetSubject, whyNot } from "../picture/queries.ts"
import { atFirst, type Shot, shotOf } from "../picture/shot.ts"
import { Tools } from "../Tools.ts"

const Message = UiSchema.TaggedEnum({
  Chose: { chosen: Chosen },
  OpenedFile: { name: Schema.String }
})

const readme = "README.md"
const code = "draw.ts"

const inShell = (source: string) => ({ source, lines: shellLines(source) })

export const PictureNoDeps = Html.component({
  name: "Picture",
  // The panel starts anew after Back, and so does what is said of it.
  restore: (model) => ({ ...model, chose: null }),
  props: Schema.Struct({ route: PictureRoute }),
  model: Schema.Struct({
    /** What is set, and for which workflow. */
    chose: Schema.NullOr(Schema.Struct({ of: Schema.optional(Schema.String), chosen: Chosen })),
    /** The file that is open under the picture. */
    file: Schema.String
  }),
  message: Message,
  queries: {
    still: { query: GetStill, args: ({ props: { route } }) => (route.search.of === undefined ? {} : undefined) },
    subject: {
      query: GetSubject,
      args: ({ props: { route } }) => (route.search.of === undefined ? undefined : { id: route.search.of })
    }
  }
}).make({
  init: () => ({ chose: null, file: actionFile }),
  update: {
    Chose: ($, { chosen }) => $.evolve({ chose: { of: $.props.route.search.of, chosen } }),
    OpenedFile: ($, { name }) => $.evolve({ file: name })
  },
  head: () => [Head.title("A picture of your workflow")],
  view: (h, { chose, file }) => {
    const { of } = h.props.route.search
    const { still, subject: asked } = h.queries
    const first = of === undefined ? AsyncResult.value(still) : Option.none()
    const subject =
      of === undefined
        ? Option.map(first, (each) => each.subject)
        : Option.filter(AsyncResult.value(asked), ({ id }) => id === of)
    const isMissing = of !== undefined && Option.isNone(subject) && AsyncResult.isFailure(asked)

    const Files = (shot: Shot) => {
      const files = [
        { name: actionFile, code: inShell(actionOf(shot)) },
        { name: readme, code: inShell(readmeOf(shot)) },
        { name: code, code: { source: programOf(shot), lines: linesOf(programOf(shot), []) } }
      ]
      return Tabs(h, {
        key: "files",
        name: "The files",
        look: "box",
        value: file,
        tabs: Array.map(files, (each) => ({ value: each.name, name: each.name, body: CodeBlock(h, each.code) })),
        end: Option.getOrUndefined(
          Option.map(
            Array.findFirst(files, ({ name }) => name === file),
            ({ code: { source }, name }) =>
              CopyButton(h, { key: name, props: { text: source, name: `Copy ${name}`, look: "icon" } })
          )
        ),
        onPick: (name) => Message.OpenedFile({ name })
      })
    }
    return h.div.class("picture-page").children(
      h.header
        .class("picture-head")
        .children(
          h.div.children(
            Tools(h, "picture"),
            h.h1("A picture of your workflow"),
            h.p
              .class("picture-lead")
              .children(
                "For a README, a post or a talk. Drop your workflow anywhere on this page: the JSON that ComfyUI saved, or a PNG that it made. The file stays in your browser."
              )
          ),
          ChooseFile(h, { key: "choose", props: { class: buttonClass() }, slots: { inside: "Choose a file" } })
        ),
      h.div.class("picture-stage canvas-scope").children(
        Option.match(subject, {
          onNone: () =>
            isMissing
              ? h.div
                  .key("missing")
                  .class("picture-missing")
                  .children(
                    h.p
                      .class("picture-why")
                      .attr("role", "status")
                      .children(whyNot(AsyncResult.error(asked))),
                    Place(h, { key: "place" })
                  )
              : h.p.key("wait").class("picture-wait").attr("role", "status").children("Reading the workflow"),
          onSome: ({ editor, id, pictures, title }) =>
            ExportPanel(h, {
              key: `panel ${id}`,
              props: {
                title,
                editor,
                pictures,
                leavesDrops: true,
                ...Option.getOrElse(
                  Option.map(first, ({ about, drawn }) => ({ first: { about, drawn } })),
                  () => ({})
                )
              },
              onEmit: { Chose: ({ chosen }) => Message.Chose({ chosen }) }
            })
        })
      ),
      Array.flatMap(Option.toArray(subject), (each) => {
        const start = atFirst(each)
        const shot = shotOf(each, chose !== null && chose.of === of ? chose.chosen : start)
        return [
          CommandLine(h, { shot, first: shotOf(each, start) }).key("command"),
          h.section
            .key("repository")
            .class("picture-files")
            .attr("aria-labelledby", "repository")
            .children(
              h.div.class("picture-words").children(
                h.h2.attr("id", "repository").children("Let GitHub draw them for your README"),
                h.p.children(
                  "Put your workflows in a folder called ",
                  h.code("workflows"),
                  " and the first of these files in ",
                  h.code(".github/workflows"),
                  ". From then on GitHub draws a workflow again whenever its file changes, set as the picture above, but without the result. It draws the JSON files alone. If you only have a PNG, open that in ComfyUI and save the workflow."
                ),
                h.p.children(
                  "A workflow’s file doesn’t say what its values are called. Your ComfyUI does, so save its list of nodes beside the folder. Do that again when you install new ones. If ComfyUI isn’t at 127.0.0.1:8188, set ",
                  h.code("COMFYUI_URL"),
                  " to its address first. On Windows use the Command Prompt, since an older PowerShell writes the file in a way that nothing here can read."
                ),
                h.p.children(
                  "The list also has the names of all your models, and of the files in ComfyUI’s ",
                  h.code("input"),
                  " folder. Look through it before you put it in a public repository."
                ),
                Sample(h, {
                  key: "nodes",
                  props: { code: inShell("npx --yes effect-comfy-cli get-object-info > object_info.json") }
                }),
                file === code &&
                  h.div
                    .key("install")
                    .class("picture-words")
                    .children(
                      h.p.children(
                        h.code(code),
                        " draws this one picture from your own program. It needs these packages:"
                      ),
                      Sample(h, { key: "install", props: { code: inShell(install) } })
                    )
              ),
              Files(shot)
            )
        ]
      })
    )
  }
})

export const Picture = PictureNoDeps.pipe(Component.provide([GetStill.layer, GetSubject.layer]))
