// @name route.ts
// @route /api/picture
// @caller guides/show-a-run-in-a-web-page/page
import { Effect } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  ComfyClient,
  ComfySchema,
  PromptState,
  RunSse
} from "effect-comfy"
import { runtime } from "./comfy.ts"

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

/** Makes a picture, and tells how far it is. */
export const POST = (request: Request) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const text = yield* Effect.promise(() => request.text())
      const run = comfy("RunTemplate", {
        source,
        params: { "Positive.text": text },
        randomizeSeeds: true,
        withWorkflow: true
      })
      const states = PromptState.fold(run)
      const response = yield* RunSse.fromStates(states)
      return HttpServerResponse.toWeb(response, {
        signal: request.signal
      })
    })
  )
