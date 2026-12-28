// @name route.ts
// @route /api/picture
// @caller guides/show-a-run-in-a-web-page/wait
import { Effect } from "effect"
import { HttpServerResponse } from "effect/http"
import { ComfyClient, ComfySchema } from "effect-comfy"
import { runtime } from "./comfy.ts"

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

/** Makes a picture of the words in the request. */
export const POST = (request: Request) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const text = yield* Effect.promise(() => request.text())
      const run = comfy("RunTemplate", {
        source,
        params: { "Positive.text": text },
        randomizeSeeds: true
      })
      const outputs = yield* ComfySchema.outputsOf(run)
      const [image] = ComfySchema.imagesOf(outputs)
      if (image === undefined) {
        return new Response("No picture", { status: 404 })
      }
      const bytes = yield* comfy("GetImage", image)
      return HttpServerResponse.toWeb(
        HttpServerResponse.uint8Array(bytes, {
          contentType: "image/png"
        })
      )
    }),
    { signal: request.signal }
  )
