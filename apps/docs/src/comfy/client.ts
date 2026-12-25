/** The library's client, for a page that calls a ComfyUI of another origin. */
import { Effect, Layer } from "effect"
import { HttpClient } from "effect/http"
import { Socket } from "effect/socket"
import { ComfyClient } from "effect-comfy"

/** ComfyUI answers a page of another origin only if the page adds no headers of its own, as tracing would. */
export const layerPlain = Layer.effect(
  HttpClient.HttpClient,
  Effect.map(HttpClient.HttpClient, (client) =>
    HttpClient.transform(client, (request) =>
      Effect.provideService(request, HttpClient.TracerPropagationEnabled, false)
    )
  )
)

export const clientOf = (address: string) =>
  ComfyClient.layer({ baseUrl: new URL(address), connectTimeout: "5 seconds" }).pipe(
    Layer.provide([layerPlain, Socket.layerWebSocketConstructorGlobal])
  )

/** What the ComfyUI is, and what it runs on. */
export const stats = Effect.flatMap(ComfyClient.ComfyClient, (comfy) => comfy("GetSystemStats"))
