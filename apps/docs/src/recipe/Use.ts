/** What someone does with a workflow outside this page: run it from their own code, a shell or an agent, open it in ComfyUI, or show it. */
import { Array, Option, Record, Schema, String } from "effect"
import { AsyncResult } from "effect/reactivity"
import { Command, Component, UiSchema } from "effect/ui"
import { Html, HtmlSubscription } from "effect/ui/html"
import { Arrangement } from "../data/Doc.ts"
import { ModelFile } from "../data/RecipePage.ts"
import { GetSamples } from "../data/queries.ts"
import { Changes } from "../engine/changes.ts"
import { WriteFile } from "../engine/Engine.ts"
import { fileOf, nameFor } from "../engine/fileOf.ts"
import { quoted, shellLines } from "../engine/shell.ts"
import { linesOf } from "../engine/tokens.ts"
import { nameOf } from "../open/files.ts"
import { DocsRoute } from "../routes.ts"
import { Button } from "../ui/Button.ts"
import { CopyButton } from "../ui/CopyButton.ts"
import { Sample } from "../ui/Sample.ts"
import { SaveFile } from "../ui/SaveFile.ts"
import { Sheet } from "../ui/Sheet.ts"
import { Tabs } from "../ui/Tabs.ts"
import { jsonOf } from "../value/json.ts"
import { Files } from "./Files.ts"
import { givenTo } from "./given.ts"

const ExportPanel = Component.lazy("ExportPanel", () =>
  import("../export/ExportPanel.ts").then((module) => module.ExportPanel)
)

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
  Resized: { isNarrow: Schema.Boolean },
  Wrote: { editor: Schema.Unknown },
  FailedToWrite: { reason: Schema.String },
  ClickedDownload: {}
})

/** A command that is too long for a line goes on in the next ones. */
const command = (start: string, rest: ReadonlyArray<string>): string => {
  const flat = Array.join([start, ...rest], " ")
  return flat.length <= 76 ? flat : Array.join([start, ...rest], " \\\n  ")
}

/** What an agent calls it: a name without spaces. */
const toolName = (name: string): string => {
  const plain = String.replaceAll(String.replaceAll(String.toLowerCase(name), /[^a-z0-9]+/g, "-"), /^-|-$/g, "")
  return plain === "" ? "workflow" : plain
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
    /** Someone's own workflow. */
    own: Schema.optional(
      Schema.Struct({
        file: Schema.String,
        /** They have that file, without the changes. */
        isOnDisk: Schema.Boolean,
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
    /** There is no room for the ways beside what they open. */
    isNarrow: Schema.Boolean,
    /** The file with the changes, once it is written. */
    file: Schema.NullOr(Schema.Struct({ editor: Schema.Unknown })),
    /** Why there is none. */
    failed: Schema.NullOr(Schema.String)
  }),
  message: Message,
  queries: { samples: { query: GetSamples, args: () => ({}) } },
  // Nobody writes the file any more for someone who comes back. Opened again, the sheet asks for it.
  restore: (model) => ({ ...model, open: model.open && (model.file !== null || model.failed !== null) })
}).make({
  init: () => ({ open: false, way: "typescript", isNarrow: false, file: null, failed: null }),
  update: ($, message) => {
    const { arrangement, changes, id, own } = $.props
    const write = WriteFile.make({ id, changes, arrangement }).pipe(
      Command.match({
        onSuccess: (editor) => Message.Wrote({ editor }),
        onFailure: ({ message: reason }) => Message.FailedToWrite({ reason })
      })
    )
    return Message.match(message, {
      // The page can have changed since the last time.
      Opened: () => $.evolve({ open: true, file: null, failed: null }).run(write),
      Closed: () => $.evolve({ open: false }),
      PickedWay: ({ way }) => (isWay(way) ? $.evolve({ way }) : $.model),
      Resized: ({ isNarrow }) => $.evolve({ isNarrow }),
      Wrote: ({ editor }) => $.evolve({ file: { editor } }),
      FailedToWrite: ({ reason }) => $.evolve({ failed: reason }),
      ClickedDownload: () =>
        $.model.file === null
          ? $.model
          : $.run(SaveFile.make(fileOf({ id, file: own?.file, changes, arrangement }, $.model.file.editor)))
    })
  },
  subscriptions: () => [
    HtmlSubscription.onMediaQuery("(max-width: 56rem)", (isNarrow) => Message.Resized({ isNarrow }))
  ],
  view: (h, { failed, file, isNarrow, open, way }) => {
    const { arrangement, changes, id, models, own, picture, source, template, title } = h.props
    const taken = { id, file: own?.file, changes, arrangement, template, isOnDisk: own?.isOnDisk === true }
    // A server for agents, and what writes code, take a workflow as it is.
    const [settable, fixed] = [givenTo({ canSet: true }, taken), givenTo({ canSet: false }, taken)]
    const shell = (key: string, text: string) =>
      Sample(h, { key, props: { code: { source: text, lines: shellLines(text) } } })
    const download =
      failed === null
        ? Button(h, { look: "outline", icon: "save", onPress: Message.ClickedDownload() })
            .disabled(file === null)
            .children(`Download ${nameFor(taken)}`)
        : h.p.class("use-problem").children(failed)
    const fileFirst = ({ isWritten }: { readonly isWritten: boolean }) =>
      isWritten
        ? [
            h.p
              .key("file-first")
              .children(
                settable.isWritten
                  ? "Take its file first, and run the command in the folder where you put it."
                  : "This command can’t set values, so take the file that has your changes, and run it in the folder where you put that."
              ),
            download
          ]
        : []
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
          "npm install effect-comfy effect @effect/platform-node\nnpm pkg set type=module\nnpx effect-comfy-cli codegen --out nodes.ts"
        ),
        own?.isStrange === true
          ? [
              h.p
                .key("strange")
                .children(
                  "Then write the workflow as code. Your ComfyUI knows its custom nodes, of which this page has only what your file says."
                ),
              ...fileFirst(fixed),
              shell("to-ts", `npx effect-comfy-cli to-ts ${quoted(fixed.source)} --out workflow.ts`)
            ]
          : [
              h.p.key("ours").children("Put the workflow in ", h.code("workflow.ts"), ", as this page has it now."),
              CopyButton(h, { key: "copy", props: { text: source, name: "Copy workflow.ts", look: "outline" } })
            ],
        h.p.children("Then run it with ", h.code("node run.ts"), ". It saves every file beside the program."),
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
        fileFirst(settable),
        h.p.children(
          "This runs it on your ComfyUI, shows how far it is, and saves what it makes in ",
          h.code("out"),
          "."
        ),
        shell("run", command(`npx effect-comfy-cli run ${quoted(settable.source)}`, [...settable.set, "--out out"])),
        h.p.children("To see everything that ", h.code("--set"), " can change:"),
        shell("params", `npx effect-comfy-cli run ${quoted(settable.source)} --params`)
      )
    const inAgent = () => {
      const called = own === undefined ? id : toolName(nameOf(own.file))
      return words.children(
        fileFirst(fixed),
        h.p.children(
          "The agent gets this workflow as a tool that takes its inputs, and more tools for the queue, the models and the pictures. In Claude Code:"
        ),
        shell("claude", command(`claude mcp add ${called} --`, [`npx effect-comfy-cli mcp ${quoted(fixed.source)}`])),
        h.p.children(
          String.startsWith(fixed.source, "gallery:")
            ? "Any other agent that speaks MCP takes the same command in its settings:"
            : "Any other agent that speaks MCP takes the same command in its settings, with the full path of the file:"
        ),
        Sample(h, {
          key: "mcp",
          props: {
            code: asJson(
              `"${called}": {\n  "command": "npx",\n  "args": ["effect-comfy-cli", "mcp", ${jsonOf(fixed.source)}]\n}`
            )
          }
        })
      )
    }
    const inEditor = () =>
      words.children(
        h.p.children(
          Record.isEmptyRecord(changes)
            ? "Drop this file on ComfyUI’s editor. It is the workflow as this page shows it."
            : "Drop this file on ComfyUI’s editor. It has your changes in it."
        ),
        download,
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
    const inPicture = () =>
      h.div.class("use-picture canvas-scope").children(
        file === null
          ? null
          : ExportPanel(h, {
              key: jsonOf(changes),
              props: { title, editor: file.editor, ...(picture !== null && { pictures: [picture] }) },
              fallback: () => h.p.class("use-wait").children("Loading what draws it…")
            }),
        h.p
          .key("more")
          .class("use-more")
          .children(
            h.a
              .attr("href", DocsRoute.Picture.href({ search: { of: id } }))
              .children("Draw it from the command line, or let GitHub do it")
          )
      )
    const shown = { typescript: inTypeScript, shell: inShell, agent: inAgent, comfyui: inEditor, picture: inPicture }

    return Sheet(h, {
      key: "sheet",
      open,
      title: `Use ${title}`,
      button: { words: "Use it", look: "outline" },
      onOpen: Message.Opened(),
      onClose: Message.Closed(),
      body: () =>
        h.div.class("use").children(
          Tabs(h, {
            key: "ways",
            name: "Where",
            // In a row the arrow keys go to the sides, so it isn't for the stylesheet to say.
            look: isNarrow ? "bar" : "column",
            value: way,
            tabs: Array.map(ways, ([value, name]) => ({
              value,
              name,
              body: shown[value]()
            })),
            onPick: (value) => Message.PickedWay({ way: value })
          })
        )
    })
  }
})

export const Use = UseView.pipe(Component.provide(GetSamples.layer))
