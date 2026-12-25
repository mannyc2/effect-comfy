/** The worker that draws. It fetches the typefaces that text is measured with, which the pictures then hold. */
import { BrowserWorkerRunner } from "@effect/platform-browser"
import { Effect, Layer } from "effect"
import { FetchHttpClient, HttpClient, HttpClientResponse } from "effect/http"
import { RpcServer } from "effect/rpc"
import { Fonts } from "effect-comfy/draw"
import mono from "effect-comfy/fonts/dejavu-sans-mono.ttf?url"
import italic from "effect-comfy/fonts/inter-400-italic.ttf?url"
import regular from "effect-comfy/fonts/inter-400.ttf?url"
import medium from "effect-comfy/fonts/inter-500.ttf?url"
import boldItalic from "effect-comfy/fonts/inter-700-italic.ttf?url"
import bold from "effect-comfy/fonts/inter-700.ttf?url"
import emoji from "effect-comfy/fonts/noto-emoji.ttf?url"
import * as Draw from "./draw.ts"
import { Drawing } from "./Drawing.ts"

const files: Readonly<Record<Fonts.BundledFile, string>> = {
  "inter-400.ttf": regular,
  "inter-500.ttf": medium,
  "inter-700.ttf": bold,
  "inter-400-italic.ttf": italic,
  "inter-700-italic.ttf": boldItalic,
  "dejavu-sans-mono.ttf": mono,
  "noto-emoji.ttf": emoji
}

const fonts = Fonts.layerFrom((file) =>
  HttpClient.get(files[file]).pipe(
    Effect.flatMap((response) => HttpClientResponse.filterStatusOk(response)),
    Effect.flatMap((response) => response.arrayBuffer),
    Effect.map((buffer) => new Uint8Array(buffer))
  )
).pipe(Layer.provide(FetchHttpClient.layer))

const drawing = Draw.layer.pipe(
  Layer.provide(fonts),
  Layer.catch(() => Draw.layerWithout("The typefaces for the picture did not load. Reload the page to try again."))
)

RpcServer.layer(Drawing).pipe(
  Layer.provide(drawing),
  Layer.provide(RpcServer.layerProtocolWorkerRunner),
  Layer.provide(BrowserWorkerRunner.layer),
  Layer.launch,
  Effect.runFork
)
