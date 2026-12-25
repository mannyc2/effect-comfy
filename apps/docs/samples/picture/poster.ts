import { Effect } from "effect"
import {
  Backdrop,
  Frame,
  Layout,
  Look,
  Theme,
  WorkflowImage,
  WorkflowView
} from "effect-comfy/draw"
import { EditorWorkflow, NodeSpec } from "effect-comfy/workflow"

export const poster = Effect.fnUntraced(function* (
  saved: unknown,
  definitions: NodeSpec.ObjectInfo
) {
  const workflow = yield* EditorWorkflow.decode(saved)
  const specs = NodeSpec.fromObjectInfo(definitions)
  const view = yield* WorkflowView.make(workflow, specs)
  // ---cut---
  const png = yield* WorkflowImage.png(view, {
    layout: Layout.tidy,
    look: Look.nodes2,
    theme: Theme.dark,
    size: Frame.sizes.square,
    frame: Frame.window({
      title: "Galaxy in a bottle",
      backdrop: Backdrop.picture()
    })
  })
  // ---cut-after---
  return png
})
