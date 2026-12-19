/**
 * The errors the client fails with, each from an answer ComfyUI really gave
 * (`http.json`). The client calls a server that answers as ComfyUI answered
 * one recorded request, once it has checked that the client asked the same
 * route the recorder did. Every status the client turns into an error of its
 * own (`errorByStatus` in `internal/files.ts` and `ComfyHandlers.ts`, the
 * rejection and the unknown job in `internal/prompts.ts`) has a case here, so a change in what
 * ComfyUI answers shows up as a failing case rather than as a wrong error.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Context, Effect, Layer, Option, Schema, String } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { PromptId, WorkflowPath } from "../../src/ComfySchema.ts"
import { ComfyClient, ComfyError } from "../../src/index.ts"
import { Samples } from "../../src/testing/index.ts"
import { EditorWorkflow } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))

// What ComfyUI answered, as a web response.
const responseOf = (exchange: Recording.Exchange): Response => {
  const { status, contentType, body } = exchange.response
  const text = Recording.Body.match(body, {
    Json: ({ value }) => Option.getOrElse(encodeJson(value), () => ""),
    Text: ({ value }) => value,
    Bytes: () => null,
    Empty: () => null
  })
  return new Response(text, { status, headers: contentType === undefined ? {} : { "content-type": contentType } })
}

const routeOf = (method: string, url: string) => `${method} ${Array.headNonEmpty(String.split("?")(url))}`

// ComfyUI as it answered `exchange`, to a client that asks the same route.
const answering = (exchange: Recording.Exchange) =>
  HttpClient.make((request) => {
    const asked = routeOf(request.method, new URL(request.url).pathname)
    const recorded = routeOf(exchange.request.method, exchange.request.url)
    return asked === recorded
      ? Effect.succeed(HttpClientResponse.fromWeb(request, responseOf(exchange)))
      : Effect.die(`the client asked ${asked}, but "${exchange.name}" was ${recorded}`)
  })

// A WebSocket that never opens: none of these calls needs one.
const closed: Socket.WebSocketLike = {
  readyState: 3,
  addEventListener: () => undefined,
  removeEventListener: () => undefined,
  close: () => undefined,
  send: () => undefined
}
const noSocket = Layer.succeed(Socket.WebSocketConstructor, () => closed)

/** Calls the client against ComfyUI's recorded answer to the request named `name`. */
const against = <A, E>(name: string, call: (comfy: ComfyClient.ComfyClient["Service"]) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const recording = yield* Recording.Recording
    const exchange = Option.getOrElse(
      Array.findFirst(recording.http, (e) => e.name === name),
      () => assert.fail(`no exchange ${name}`)
    )
    const client = ComfyClient.layer({ baseUrl: new URL("http://comfy.test") }).pipe(
      Layer.provide(Layer.succeed(HttpClient.HttpClient, answering(exchange))),
      Layer.provide(noSocket)
    )
    const services = yield* Layer.build(client)
    return yield* call(Context.get(services, ComfyClient.ComfyClient))
  }).pipe(Effect.scoped)

const path = (text: string) => WorkflowPath.make(text)

/** The id of the recorder's prompt `n` (`scripts/fixtures/Scenarios.ts`). */
const promptId = (n: number) => `00000000-0000-4000-8000-${String.padStart(12, "0")(`${n}`)}`

// A rejection as ComfyUI writes it. It is read here, and the error compared
// in its encoded form, rather than through the client's own schemas, so that
// a key the client drops shows up as a difference.
const Rejection = Schema.Struct({
  error: Schema.Struct({ type: Schema.String, message: Schema.String, details: Schema.String }),
  node_errors: Schema.Record(Schema.String, Schema.Unknown)
})
const encodeError = Schema.encodeUnknownEffect(ComfyError.PromptValidationError)

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} errors`, (it) => {
    it.effect("a prompt ComfyUI rejects is a PromptValidationError with ComfyUI's reason", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const rejections = Array.filter(recording.http, (e) => String.startsWith("reject ")(e.name))
        assert.isAbove(rejections.length, 0)
        for (const rejection of rejections) {
          assert.isTrue(Recording.Body.guards.Json(rejection.response.body), rejection.name)
          const { error: answered, node_errors } = yield* Schema.decodeUnknownEffect(Rejection)(
            Recording.Body.guards.Json(rejection.response.body) ? rejection.response.body.value : undefined
          )
          const error = yield* Effect.flip(
            against(rejection.name, (comfy) => comfy("QueuePrompt", { workflow: Samples.txt2img }))
          )
          assert.deepStrictEqual(
            yield* encodeError(error),
            {
              _tag: "PromptValidationError",
              message: answered.message,
              errorType: answered.type,
              // ComfyUI sends "" when it has nothing to add.
              ...(answered.details === "" ? {} : { details: answered.details }),
              nodeErrors: node_errors
            },
            rejection.name
          )
        }
      })
    )

    it.effect("a missing workflow is WorkflowNotFound, whether read, moved or deleted", () =>
      Effect.gen(function* () {
        const read = yield* Effect.flip(
          against("read a missing workflow", (comfy) => comfy("GetWorkflow", { path: path("missing.json") }))
        )
        assert.deepStrictEqual(read, new ComfyError.WorkflowNotFound({ path: path("missing.json") }))
        const moved = yield* Effect.flip(
          against("move a missing workflow", (comfy) =>
            comfy("MoveWorkflow", { from: path("gone.json"), to: path("x.json") })
          )
        )
        assert.deepStrictEqual(moved, new ComfyError.WorkflowNotFound({ path: path("gone.json") }))
        const deleted = yield* Effect.flip(
          against("delete a missing workflow", (comfy) => comfy("DeleteWorkflow", { path: path("moved.json") }))
        )
        assert.deepStrictEqual(deleted, new ComfyError.WorkflowNotFound({ path: path("moved.json") }))
      })
    )

    it.effect("saving or moving onto a workflow without overwrite is WorkflowExists", () =>
      Effect.gen(function* () {
        const workflow = yield* EditorWorkflow.decode(Samples.txt2imgEditor)
        const saved = yield* Effect.flip(
          against("save over it without overwrite", (comfy) =>
            comfy("SaveWorkflow", { path: path("fixture.json"), workflow, overwrite: false })
          )
        )
        assert.deepStrictEqual(saved, new ComfyError.WorkflowExists({ path: path("fixture.json") }))
        const moved = yield* Effect.flip(
          against("move onto an existing workflow without overwrite", (comfy) =>
            comfy("MoveWorkflow", { from: path("moved.json"), to: path("sub/nested.json"), overwrite: false })
          )
        )
        assert.deepStrictEqual(moved, new ComfyError.WorkflowExists({ path: path("sub/nested.json") }))
      })
    )

    it.effect("no workflows folder yet is no workflows", () =>
      Effect.gen(function* () {
        const listed = yield* against("workflows before any are saved", (comfy) => comfy("ListWorkflows", undefined))
        assert.deepStrictEqual(listed, [])
      })
    )

    it.effect("an unknown model folder is an ErrorStatus 404 that names it", () =>
      Effect.gen(function* () {
        const error = yield* Effect.flip(
          against("an unknown model folder", (comfy) => comfy("ListModels", { folder: "no_such_folder" }))
        )
        assert.deepStrictEqual(
          error.reason,
          new ComfyError.ErrorStatus({ status: 404, message: `ComfyUI has no model folder named "no_such_folder"` })
        )
      })
    )

    it.effect("an image ComfyUI will not serve is an ErrorStatus with its status", () =>
      Effect.gen(function* () {
        const missing = yield* Effect.flip(
          against("a missing image", (comfy) =>
            comfy("GetImage", { filename: "missing.png", subfolder: "", type: "output" })
          )
        )
        assert.strictEqual(missing.status, 404)
        const outside = yield* Effect.flip(
          against("an image outside the output folder", (comfy) =>
            comfy("GetImage", { filename: "../../main.py", subfolder: "", type: "output" })
          )
        )
        assert.strictEqual(outside.status, 400)
      })
    )

    if (Recording.hasJobs(version)) {
      it.effect("a job ComfyUI does not know, or no longer has, is PromptNotFound", () =>
        Effect.gen(function* () {
          for (const [name, n] of [
            ["an unknown job", 99],
            ["the deleted job", 5]
          ] as const) {
            const jobId = PromptId.make(promptId(n))
            const error = yield* Effect.flip(against(name, (comfy) => comfy("GetJob", { jobId })))
            assert.deepStrictEqual(error, new ComfyError.PromptNotFound({ promptId: jobId }), name)
          }
        })
      )
    }
  })
}
