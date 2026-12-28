/**
 * The page's entry: logs in to the host, asks how to fill in the workflow, and
 * mounts the page.
 *
 * @since 0.0.0
 */
import { Cause, Effect, Layer, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest, HttpClientResponse } from "effect/http"
import { RpcSerialization } from "effect/rpc"
import { Socket } from "effect/socket"
import { BrowserHost } from "effect/ui/html"
import { ComfyClient } from "effect-comfy"
import { Setup } from "../Recipe.ts"
import * as Commands from "./commands.ts"
import { Retouch } from "./Retouch.ts"
import { Runner } from "./Runner.ts"
import { Studio } from "./Studio.ts"

// A line around something, as a person would draw it: loose, in shares of the photo.
const around = (...points: ReadonlyArray<readonly [x: number, y: number]>) => [
  { kind: "loop" as const, take: true, points, radius: 0.012 }
]

const samples = [
  {
    path: "/files/samples/shoes.jpg",
    name: "shoes.jpg",
    says: "Make one shoe dark green",
    shows: "/files/samples/shoes-one.jpg",
    words: "Make the shoe dark green",
    marks: around(
      [0, 0.44],
      [0.1, 0.41],
      [0.19, 0.42],
      [0.27, 0.49],
      [0.34, 0.51],
      [0.48, 0.545],
      [0.6, 0.555],
      [0.67, 0.6],
      [0.698, 0.68],
      [0.692, 0.76],
      [0.65, 0.786],
      [0.6, 0.846],
      [0.54, 0.889],
      [0.47, 0.925],
      [0.4, 0.949],
      [0.33, 0.954],
      [0.25, 0.942],
      [0.17, 0.915],
      [0.09, 0.902],
      [0, 0.899]
    )
  },
  {
    path: "/files/samples/bottles.jpg",
    name: "bottles.jpg",
    says: "Show one bottle in three colours",
    shows: "/files/samples/bottles-one.jpg",
    words: "Make the bottle red, dark blue and mustard yellow",
    marks: around(
      [0.84, 0.61],
      [0.918, 0.61],
      [0.93, 0.63],
      [0.93, 0.7],
      [0.953, 0.73],
      [0.97, 0.77],
      [0.98, 0.82],
      [0.985, 0.87],
      [0.986, 0.92],
      [0.985, 0.999],
      [0.756, 0.999],
      [0.755, 0.92],
      [0.753, 0.87],
      [0.756, 0.82],
      [0.768, 0.77],
      [0.788, 0.73],
      [0.818, 0.703],
      [0.824, 0.68],
      [0.828, 0.63]
    )
  }
]

// About a megapixel is what the picture models of today draw well.
const PIXELS = 1024 * 1024

const app = Effect.gen(function* () {
  const token = document.querySelector<HTMLMetaElement>("meta[name=session]")?.content ?? ""
  yield* HttpClient.execute(HttpClientRequest.bearerToken(HttpClientRequest.post("/session"), token))
  const setup = yield* HttpClient.get("/setup").pipe(
    Effect.flatMap((answer) => HttpClientResponse.schemaBodyJson(Setup)(answer))
  )
  const comfy = ComfyClient.layerRemote({
    url: `${String.replace(location.origin, /^http/u, "ws")}/rpc`,
    serialization: RpcSerialization.layerSchemaBinary()
  }).pipe(Layer.provide(Socket.layerWebSocketConstructorGlobal))
  return BrowserHost.mount(
    Retouch,
    { pixels: PIXELS, pretend: setup.pretend, samples },
    document.querySelector("#app")!,
    {
      fallback: (_, h) =>
        h.p
          .class("slab cannot")
          .attr("role", "alert")
          .children("This page broke, and what you hadn\u2019t saved is gone. Load the page again to start over.")
    }
  ).pipe(
    Layer.provide(Layer.provideMerge(Commands.layer, Runner.layer(setup))),
    Layer.provide(Studio.layer),
    Layer.provide(comfy)
  )
})

// Without this a page that can't start stays empty, and nobody knows why.
const saysWhy = (cause: Cause.Cause<unknown>) =>
  Effect.andThen(
    Effect.sync(() => {
      const note = document.createElement("p")
      note.className = "slab cannot"
      note.setAttribute("role", "alert")
      note.textContent = "The page can\u2019t reach its server. See whether it still runs, then load the page again."
      document.querySelector("#app")!.replaceChildren(note)
    }),
    Effect.logError("The page could not start", cause)
  )

Effect.runFork(
  Layer.launch(Layer.unwrap(app)).pipe(
    Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.void : saysWhy(cause))),
    Effect.provide(FetchHttpClient.layer)
  )
)
