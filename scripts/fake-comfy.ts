/**
 * Serves `FakeComfy` over HTTP, so the `comfy` CLI and the examples can be run
 * the way a user runs them, with no ComfyUI and no GPU:
 *
 *   bun run fake-comfy
 *
 * It prints its URL once it answers, to pass on as `COMFYUI_URL`, and serves
 * until it is stopped. The port is a free one, so several checkouts can each run
 * their own.
 */
import { NodeRuntime } from "@effect/platform-node"
import { Console, Layer } from "effect"
import { HttpServer } from "effect/http"
import { ephemeralLoopbackServer } from "../apps/cli/test/nodeServer.ts"
import { FakeComfy } from "../packages/effect-comfy/src/testing/index.ts"

const PrintUrl = Layer.effectDiscard(HttpServer.addressFormattedWith((url) => Console.log(url)))

PrintUrl.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provide(ephemeralLoopbackServer()),
  Layer.launch,
  NodeRuntime.runMain
)
