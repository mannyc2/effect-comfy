/* oxlint-disable effect/noRuntimeTypeof, effecttsgo/async-function, effecttsgo/crypto-random-uuid, effecttsgo/global-json, effecttsgo/new-promise, effecttsgo/prefer-effect-array, effecttsgo/prefer-effect-record, typescript/no-explicit-any -- this is what one writes without Effect, for the page to show what goes wrong with it */
import type { Socket } from "effect/socket"
import { workflow } from "../workflow.ts"

/** The page has a network of its own to run this on. */
interface Network {
  readonly fetch: typeof globalThis.fetch
  readonly WebSocket: new (url: string) => Socket.WebSocketLike
}

export const over = ({ fetch, WebSocket }: Network) => {
  // ---cut---
  const comfy = "127.0.0.1:8188"

  const paint = async () => {
    const id = crypto.randomUUID()
    const socket = new WebSocket(
      `ws://${comfy}/ws?clientId=${id}`
    )
    await new Promise((open) =>
      socket.addEventListener("open", open)
    )

    const body = JSON.stringify({
      prompt: workflow,
      client_id: id
    })
    const asked = await fetch(`http://${comfy}/api/prompt`, {
      method: "POST",
      body
    })
    const { prompt_id: prompt } = await asked.json()

    await new Promise<void>((done) =>
      socket.addEventListener("message", ({ data }) => {
        const said =
          typeof data === "string" ? JSON.parse(data) : {}
        if (
          said.type === "executing" &&
          said.data.node === null
        ) {
          done()
        }
      })
    )

    const answer = await fetch(
      `http://${comfy}/api/history/${prompt}`
    )
    const { outputs } = (await answer.json())[prompt]
    const images = Object.values<any>(outputs).flatMap(
      (each) => each.images ?? []
    )
    return Promise.all(
      images.map((image) =>
        fetch(
          `http://${comfy}/api/view?${new URLSearchParams(image)}`
        )
      )
    )
  }
  // ---cut-after---
  return paint
}
