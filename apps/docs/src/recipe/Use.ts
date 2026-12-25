/** What someone does with a workflow outside this page: run it from their own code, a shell or an agent, open it in ComfyUI, or show it. */
import { Array, Option, Record, Schema } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html } from "effect/ui/html"
import { Tabs } from "effect/ui/kit"
import { Arrangement } from "../data/Doc.ts"
import { ModelFile } from "../data/RecipePage.ts"
import { GetSamples } from "../data/queries.ts"
import { Changes } from "../engine/changes.ts"
import { GetDefinitions, WriteFile } from "../engine/Engine.ts"
import { fileOf } from "../engine/fileOf.ts"
import { quoted, shellLines } from "../engine/shell.ts"
import { linesOf } from "../engine/tokens.ts"
import { nameOf } from "../open/files.ts"
import { DocsRoute } from "../routes.ts"
import { Button } from "../ui/Button.ts"
import { CopyText } from "../ui/CopyText.ts"
import { Icon } from "../ui/Icon.ts"
import { Sample } from "../ui/Sample.ts"
import { SaveFile } from "../ui/SaveFile.ts"
import { Sheet } from "../ui/Sheet.ts"
import { jsonOf } from "../value/json.ts"
import { Files } from "./Files.ts"

const Panel = Component.lazy("PicturePanel", () => import("../picture/Panel.ts").then((module) => module.Panel))

const Way = Schema.Literals(["typescript", "shell", "agent", "comfyui", "picture"])
type Way = typeof Way.Type
const isWay = Schema.is(Way)

const ways: ReadonlyArray<readonly [Way, string]> = [
  ["typescript", "TypeScript"],
  ["shell", "Command line"],
  ["agent", "An agent"],
  ["comfyui", "ComfyUI"],
  ["picture", "A picture"]
]

const Message = UiSchema.TaggedEnum({
  Opened: {},
  Closed: {},
  PickedWay: { way: Schema.String },
  Wrote: { editor: Schema.Unknown },
  FailedToWrite: {},
  ClickedDownload: {},
  ClickedCopyCode: {}
})

/** The values that are not the workflow's own, for a command to set. */
const settings = (changes: Changes): ReadonlyArray<string> =>
  Array.flatMap(Record.toEntries(changes), ([node, values]) =>
    Array.map(Record.toEntries(values), ([key, value]) => `--set ${quoted(`${node}.${key}=${value}`)}`)
  )

/** A command that is too long for a line goes on in the next ones. */
const command = (start: string, rest: ReadonlyArray<string>): string => {
  const flat = Array.join([start, ...rest], " ")
  return flat.length <= 76 ? flat : Array.join([start, ...rest], " \\\n  ")
}

const asJson = (source: string) => ({ source, lines: linesOf(source, []) })

const UseView = Html.component({
  name: "Use",
  props: Schema.Struct({
    id: Schema.String,
    title: Schema.String,
    /** Its name in ComfyUI's gallery, if it is there. */
    template: Schema.optional(Schema.String),
    models: Schema.Array(ModelFile),
    changes: Changes,
    /** Where the page has the nodes. */
    arrangement: Arrangement,
    /** Its TypeScript, with the changes. */
    source: Schema.String,
    /** Someone's own file. They have it already, without the changes. */
    own: Schema.optional(
      Schema.Struct({
        file: Schema.String,
        /** It has nodes of which the page knows only what the file says. */
        isStrange: Schema.Boolean
      })
    ),
    /** What it made, on the node that shows it. */
    picture: Schema.NullOr(Schema.Struct({ node: Schema.String, href: Schema.String }))
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    way: Way,
    /** The file with the changes, once it is written. */
    file: Schema.NullOr(Schema.Struct({ editor: Schema.Unknown })),
    failed: Schema.Boolean
  }),
  message: Message,
  queries: {
    samples: { query: GetSamples, args: () => ({}) },
    definitions: {
      query: GetDefinitions,
      args: ({ model: { open, way }, props: { id } }) => (open && way === "picture" ? { id } : undefined)
    }
  }
}).make({
  init: () => ({ open: false, way: "typescript", file: null, failed: false }),
  update: ($, message) => {
    const { arrangement, changes, id, own, source } = $.props
    const write = WriteFile.make({ id, changes, arrangement }).pipe(
      Command.match({ onSuccess: (editor) => Message.Wrote({ editor }), onFailure: () => Message.FailedToWrite() })
    )
    return Message.match(message, {
      // The page can have changed since the last time.
      Opened: () => $.evolve({ open: true, file: null, failed: false }).run(write),
      Closed: () => $.evolve({ open: false }),
      PickedWay: ({ way }) => (isWay(way) ? $.evolve({ way }) : $.model),
      Wrote: ({ editor }) => $.evolve({ file: { editor } }),
      FailedToWrite: () => $.evolve({ failed: true }),
      ClickedDownload: () =>
        $.model.file === null
          ? $.model
          : $.run(SaveFile.make(fileOf({ id, file: own?.file, arrangement, editor: $.model.file.editor }))),
      ClickedCopyCode: () => $.run(CopyText.make({ text: source }).pipe(Command.asNoop))
    })
  },
  view: (h, { failed, file, open, way }) => {
    const { changes, id, models, own, picture, template, title } = h.props
    const name = own === undefined ? id : nameOf(own.file)
    // The file that this page gives has the changes in it. Any other is told them.
    const source = own !== undefined ? own.file : template === undefined ? `${id}.json` : `gallery:${template}`
    const from = quoted(source)
    const set = own === undefined && template === undefined ? [] : settings(changes)
    const shell = (key: string, text: string) =>
      Sample(h, { key, props: { code: { source: text, lines: shellLines(text) } } })
    const download = Button(h, { look: "outline", onPress: Message.ClickedDownload() })
      .disabled(file === null)
      .children(Icon(h, "save"), own === undefined ? `Download ${name}.json` : "Download it")
    const fileFirst = own === undefined &&
      template === undefined && [
        h.p.key("file-first").children("It is not in ComfyUI’s gallery, so take its file first."),
        download
      ]
    const words = h.div.class("use-words")

    const inTypeScript = () =>
      words.children(
        h.p.children(
          "Write your ComfyUI’s nodes down as functions, once. This asks the server at 127.0.0.1:8188, or the one in ",
          h.code("COMFYUI_URL"),
          "."
        ),
        shell(
          "nodes",
          "npm install effect-comfy effect @effect/platform-node\nnpx effect-comfy-cli codegen --out nodes.ts"
        ),
        own?.isStrange === true
          ? [
              h.p
                .key("strange")
                .children(
                  "Then write the workflow as code. Your ComfyUI knows its custom nodes, of which this page has only what your file says."
                ),
              shell("to-ts", `npx effect-comfy-cli to-ts ${from} --out workflow.ts`)
            ]
          : [
              h.p.key("ours").children("Put the workflow in ", h.code("workflow.ts"), ", as this page has it now."),
              Button(h, { look: "outline", onPress: Message.ClickedCopyCode() })
                .key("copy")
                .children(
                  Icon(h, h.isRunning(CopyText) ? "check" : "copy"),
                  h.isRunning(CopyText) ? "Copied" : "Copy workflow.ts"
                )
            ],
        h.p.children("Then run it. Every file that it makes is saved beside the program."),
        AsyncResult.match(h.queries.samples, {
          onInitial: () => null,
          onFailure: () => null,
          onSuccess: ({ value }) =>
            Option.getOrNull(
              Option.map(Record.get(value, "run"), (code) => Sample(h, { key: "run", props: { code, file: "run.ts" } }))
            )
        })
      )
    const inShell = () =>
      words.children(
        fileFirst,
        h.p.children(
          "This runs it on your ComfyUI, shows how far it is, and saves what it makes in ",
          h.code("out"),
          "."
        ),
        shell("run", command(`npx effect-comfy-cli run ${from}`, [...set, "--out out"])),
        h.p.children("To see everything that ", h.code("--set"), " can change:"),
        shell("params", `npx effect-comfy-cli run ${from} --params`)
      )
    const inAgent = () =>
      words.children(
        fileFirst,
        h.p.children(
          "The agent gets this workflow as a tool that takes its inputs, and more tools for the queue, the models and the pictures. In Claude Code:"
        ),
        shell("claude", command(`claude mcp add ${id} --`, [`npx effect-comfy-cli mcp ${from}`])),
        h.p.children("Any other agent that speaks MCP takes the same command in its settings:"),
        Sample(h, {
          key: "mcp",
          props: {
            code: asJson(`"${id}": {\n  "command": "npx",\n  "args": ["effect-comfy-cli", "mcp", ${jsonOf(source)}]\n}`)
          }
        })
      )
    const inEditor = () =>
      words.children(
        h.p.children(
          Record.isEmptyRecord(changes)
            ? "Drop this file on ComfyUI’s editor. It is the workflow as this page shows it."
            : "Drop this file on ComfyUI’s editor. It has your changes in it."
        ),
        failed ? h.p.class("use-problem").children("The file couldn’t be written with these values.") : download,
        models.length > 0 && [
          h.p
            .key("models")
            .children(
              `It loads ${models.length === 1 ? "this file, which goes" : "these files, which go"} in ComfyUI’s `,
              h.code("models"),
              " folder."
            ),
          Files(h, models).key("files")
        ]
      )
    const inPicture = () => {
      const { definitions } = h.queries
      return failed || AsyncResult.isFailure(definitions)
        ? words.children(h.p.class("use-problem").children("The workflow couldn’t be drawn with these values."))
        : h.div
            .class("use-picture canvas-scope")
            .children(
              file === null || !AsyncResult.isSuccess(definitions)
                ? h.p.key("wait").class("use-wait").children("Loading what draws it")
                : Panel(h, {
                    key: jsonOf(changes),
                    props: {
                      title,
                      editor: file.editor,
                      definitions: definitions.value,
                      pictures: picture === null ? [] : [picture]
                    },
                    fallback: () => h.p.class("use-wait").children("Loading what draws it")
                  }),
              h.p
                .key("more")
                .class("use-more")
                .children(
                  h.a
                    .attr("href", DocsRoute.Picture.href({ search: { of: id } }))
                    .children("Draw it from the command line, or in your repository")
                )
            )
    }
    const shown = { typescript: inTypeScript, shell: inShell, agent: inAgent, comfyui: inEditor, picture: inPicture }

    return Sheet(h, {
      key: "sheet",
      open,
      title: `Use ${title}`,
      button: { words: "Use it", look: "outline" },
      onOpen: Message.Opened(),
      onClose: Message.Closed(),
      body: () =>
        Tabs(h, {
          key: "ways",
          props: { value: way, orientation: "vertical", tabs: Array.map(ways, ([value]) => ({ value })) },
          onEmit: { Selected: ({ value }) => Message.PickedWay({ way: value }) },
          view: (tabs) =>
            tabs.root(h.div.class("use")).children(
              tabs
                .list(h.div.class("use-ways").attr("aria-label", "Where"))
                .children(
                  Array.map(ways, ([value, called]) =>
                    tabs.tab({ element: h.button.key(value).class("use-way"), value }).children(called)
                  )
                ),
              Array.map(ways, ([value]) =>
                tabs.panel({ element: h.div.key(value).class("use-way-in"), value })?.children(shown[value]())
              )
            )
        })
    })
  }
})

export const Use = UseView.pipe(Component.provide(GetSamples.layer))
