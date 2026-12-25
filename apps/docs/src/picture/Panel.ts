/** The export panel for a workflow that the page has open, with the classes of its nodes. */
import { Schema } from "effect"
import { Component } from "effect/ui"
import { Html } from "effect/ui/html"
import { NodeSpec } from "effect-comfy/workflow"
import { Picture } from "../export/commands.ts"
import { ExportPanel } from "../export/ExportPanel.ts"
import { knowing } from "./known.ts"

const PanelNoDeps = Html.component({
  name: "PicturePanel",
  props: Schema.Struct({
    title: Schema.String,
    editor: Schema.Unknown,
    pictures: Schema.Array(Picture),
    /** What ComfyUI says of its nodes. */
    definitions: NodeSpec.ObjectInfo
  }),
  model: Schema.Null,
  message: Schema.Never
}).make({
  init: () => null,
  update: ($) => $.model,
  view: (h) => {
    const { editor, pictures, title } = h.props
    return ExportPanel(h, { key: "panel", props: { title, editor, pictures } })
  }
})

export const Panel = Component.provide(PanelNoDeps, ({ definitions }) => knowing(definitions))
