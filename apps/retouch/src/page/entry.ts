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
      [0.7, 0.7],
      [0.665, 0.825],
      [0.56, 0.91],
      [0.44, 0.965],
      [0.3, 0.985],
      [0.17, 0.94],
      [0, 0.935]
    )
  },
  {
    path: "/files/samples/bottles.jpg",
    name: "bottles.jpg",
    says: "Show one bottle in three colours",
    shows: "/files/samples/bottles-one.jpg",
    words: "Make the bottle red, dark blue and mustard yellow",
    marks: around(
      [0.83, 0.62],
      [0.93, 0.62],
      [0.93, 0.7],
      [0.975, 0.78],
      [0.995, 0.9],
      [0.995, 0.999],
      [0.745, 0.999],
      [0.745, 0.88],
      [0.77, 0.77],
      [0.825, 0.7]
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
    document.querySelector("#app")!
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
