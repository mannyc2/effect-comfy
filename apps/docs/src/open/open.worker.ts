/** The worker that opens workflows. It loads what the site knows of ComfyUI and of other workflows, and the typefaces that text is measured with. */
import { BrowserWorkerRunner } from "@effect/platform-browser"
import { Effect, Layer } from "effect"
import { Digest } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { RpcServer } from "effect/rpc"
import { PagesHttp } from "../data/Pages.ts"
import * as Typefaces from "../engine/typefaces.ts"
import { Opening } from "./Opening.ts"
import { layer } from "./opens.ts"

RpcServer.layer(Opening).pipe(
  Layer.provide(layer),
  Layer.provide([Typefaces.layer, PagesHttp, Digest.layerWebCrypto]),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(RpcServer.layerProtocolWorkerRunner),
  Layer.provide(BrowserWorkerRunner.layer),
  Layer.launch,
  Effect.runFork
)
