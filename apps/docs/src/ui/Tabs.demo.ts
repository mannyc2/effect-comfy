import type { Html } from "effect/ui/html"
import { code, demo } from "../design/demo.ts"
import { oneOf, to } from "../design/knobs.ts"
import { linesOf } from "../engine/tokens.ts"
import { CodeBlock } from "./Code.ts"
import { Tabs } from "./Tabs.ts"

const look = oneOf("look", ["bar", "box", "column"])
const value = oneOf("value", ["workflow.ts", "run.ts", "nodes.ts"])

const Body = <M>(h: Html.H<M>, source: string) => CodeBlock(h, { source, lines: linesOf(source, []) })

export const TabsDemo = demo<Parameters<typeof Tabs>[1]>({
  name: "Tabs",
  says: "A few things in one place, of which someone needs one at a time. What they compare goes side by side. `Files` is the same in a `box`, for code.",
  code: code`Tabs(h, {
  key: "files",
  name: "Files",
  look: ${look},
  value: ${value},
  tabs: [
    {
      value: "workflow.ts",
      name: "workflow.ts",
      body: CodeBlock(h, workflow)
    },
    run,
    nodes
  ],
  onPick: (value) => Message.OpenedFile({ value })
})`,
  view: (h, { get, key, take }) =>
    Tabs(h, {
      key,
      name: "Files",
      look: get(look),
      value: get(value),
      tabs: [
        {
          value: "workflow.ts",
          name: "workflow.ts",
          body: Body(h, 'import { Graph } from "effect-comfy/graph"\nimport * as Nodes from "./nodes.ts"')
        },
        { value: "run.ts", name: "run.ts", body: Body(h, "const run = yield* client.run(workflow)") },
        { value: "nodes.ts", name: "nodes.ts", body: Body(h, "// Every node, with its inputs.") }
      ],
      onPick: take(value, "OpenedFile")
    }),
  states: [
    { name: "In a box", settings: { ...to(look, "box"), ...to(value, "run.ts") } },
    { name: "In a column", settings: { ...to(look, "column"), ...to(value, "nodes.ts") } }
  ],
  isWide: true,
  props: {
    key: "Tells it from others in the same view.",
    name: "What the names are, for those who hear the page.",
    value: "The one that is open.",
    tabs: "Each with its value, its name and what is behind it. A note tells one from the others in a `column`.",
    look: "Names in a `bar`, in a `box` with what is open, or in a `column` beside it. A page without room for a column takes a `bar`.",
    end: "What goes at the end of the names, such as a `CopyButton`.",
    onPick: "The message for the one that was opened."
  },
  keys: [
    [["\u{2190}", "\u{2192}"], "go from name to name, and \u{2191} and \u{2193} in a column"],
    [["Enter"], "opens the one with the focus"]
  ]
})
