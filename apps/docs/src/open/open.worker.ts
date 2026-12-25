/**
 * The worker that opens workflows. It loads what the site knows of ComfyUI and of other workflows, and the typefaces
 * that text is measured with. Its server must not wait for any of them: if one doesn't load, no page gets an answer.
 */
import { BrowserWorkerRunner } from "@effect/platform-browser"
import { Effect, Layer } from "effect"
import { Digest } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { RpcServer } from "effect/rpc"
import { PagesHttp } from "../data/Pages.ts"
import { Opening } from "./Opening.ts"
import { layer } from "./opens.ts"

RpcServer.layer(Opening).pipe(
  Layer.provide(layer),
  Layer.provide([PagesHttp, Digest.layerWebCrypto]),
  Layer.provide(FetchHttpClient.layer),
  Layer.provide(RpcServer.layerProtocolWorkerRunner),
  Layer.provide(BrowserWorkerRunner.layer),
  Layer.launch,
  Effect.runFork
)
