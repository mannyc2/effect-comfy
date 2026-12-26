/** The messages ComfyUI sends on its WebSocket, as text and as bytes. */
import { Bytes, type Record } from "effect"
import { toJson } from "./answers.ts"
import { type Step } from "./outcome.ts"

/** A text frame `{ type, data }`. */
export const frame = (type: string, data: unknown) => toJson({ type, data })

export const statusFrame = (queueRemaining: number, sid?: string) =>
  frame("status", {
    status: { exec_info: { queue_remaining: queueRemaining } },
    ...(sid === undefined ? {} : { sid })
  })

type Preview = NonNullable<typeof Step.Type.preview>

const u32 = (value: number): Uint8Array => {
  const bytes = new Uint8Array(4)
  new DataView(bytes.buffer).setUint32(0, value)
  return bytes
}

/** Binary frame type 4: u32 type, u32 metadata length, metadata JSON, image. */
export const previewFrame = (
  promptId: string,
  node: string,
  workflow: Readonly<Record<string, unknown>>,
  preview: Preview
): Uint8Array => {
  const metadata = new TextEncoder().encode(
    toJson({
      ...workflow,
      node_id: node,
      prompt_id: promptId,
      display_node_id: node,
      parent_node_id: null,
      real_node_id: node,
      image_type: `image/${preview.format}`
    })
  )
  return Bytes.concat([u32(4), u32(metadata.length), metadata, preview.image])
}

/**
 * Binary frame type 3: u32 type, then the prompt id (ComfyUI 0.48.0 and
 * later) and the node, each after its u32 length, then the text.
 */
export const progressTextFrame = (node: string, text: string, promptId: string | undefined): Uint8Array => {
  const encoder = new TextEncoder()
  const prefixed = (part: string) => {
    const bytes = encoder.encode(part)
    return [u32(bytes.length), bytes]
  }
  return Bytes.concat([
    u32(3),
    ...(promptId === undefined ? [] : prefixed(promptId)),
    ...prefixed(node),
    encoder.encode(text)
  ])
}

/** A node's entry in ComfyUI's `progress_state` message. */
export const progressEntry = (
  promptId: string,
  node: string,
  value: number,
  max: number,
  nodeState: "running" | "finished"
) => ({
  value,
  max,
  state: nodeState,
  node_id: node,
  prompt_id: promptId,
  display_node_id: node,
  parent_node_id: null,
  real_node_id: node
})
