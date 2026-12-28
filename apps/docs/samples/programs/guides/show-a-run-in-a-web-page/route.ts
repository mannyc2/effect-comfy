// @route /api/picture
// @caller guides/show-a-run-in-a-web-page/page
import { Effect, Stream } from "effect"
import { HttpServerResponse } from "effect/http"
import {
  ComfyClient,
  ComfyError,
  ComfySchema,
  PromptState,
  RunSse
} from "effect-comfy"
import { runtime } from "./comfy.ts"

const source = ComfySchema.TemplateSource.cases.Saved.make({
  path: ComfySchema.WorkflowPath.make("postcards/autumn.json")
})

/** What the page hears of any error. The real one can list all your models. */
const hidden = new ComfyError.ComfyRequestError({
  reason: new ComfyError.ComfyUnreachable({})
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
      const states = PromptState.fold(run).pipe(
        Stream.tapError((error) => Effect.logError(error.message)),
        Stream.mapError(() => hidden)
      )
      const response = yield* RunSse.fromStates(states)
      return HttpServerResponse.toWeb(response, {
        signal: request.signal
      })
    })
  )

/** The picture of a run, by the id of its prompt. */
export const GET = (request: Request) =>
  runtime.runPromise(
    Effect.gen(function* () {
      const comfy = yield* ComfyClient.ComfyClient
      const id = new URL(request.url).searchParams.get("id")
      const promptId = ComfySchema.PromptId.make(id ?? "none")
      const [entry] = yield* comfy("GetHistory", { promptId })
      const [image] = ComfySchema.imagesOf(entry?.outputs ?? {})
      if (image === undefined) {
        return new Response("No picture", { status: 404 })
      }
      const bytes = yield* comfy("GetImage", image)
      return HttpServerResponse.toWeb(
        HttpServerResponse.uint8Array(bytes, {
          contentType: "image/png"
        })
      )
    })
  )
