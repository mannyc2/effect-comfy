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
import { Array, Context, Effect, Layer, Option, Record, Schema, String } from "effect"
import { HttpClient, HttpClientResponse } from "effect/http"
import { Socket } from "effect/socket"
import { PromptId, WorkflowPath } from "../../src/ComfySchema.ts"
import { ComfyClient, ComfyError, type ComfySchema } from "../../src/index.ts"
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

const routeOf = (method: string, url: string) => `${method} ${Array.headNonEmpty(String.split(url, "?"))}`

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
const promptId = (n: number) => `00000000-0000-4000-8000-${String.padStart(`${n}`, 12, "0")}`

// A rejection as ComfyUI writes it. It is read here, rather than through the
// client's own schemas, and the client's error is written back in ComfyUI's
// names to compare with it whole, so that a key the client drops or misreads
// shows up as a difference.
const Rejection = Schema.Struct({
  error: Schema.Struct({
    type: Schema.String,
    message: Schema.String,
    details: Schema.String,
    extra_info: Schema.Record(Schema.String, Schema.Unknown)
  }),
  node_errors: Schema.Record(Schema.String, Schema.Unknown)
})

// ComfyUI's names for the `extra_info` keys `ExtraInfo` reads.
const comfyKeys: Record<string, string> = {
  inputName: "input_name",
  inputConfig: "input_config",
  receivedValue: "received_value",
  exceptionType: "exception_type",
  exceptionMessage: "exception_message",
  nodeId: "node_id",
  classType: "class_type",
  nodeTitle: "node_title"
}

const asComfyInfo = (info: ComfySchema.ExtraInfo | undefined) =>
  Record.mapKeys(info ?? {}, (key) => Option.getOrElse(Record.get(comfyKeys, key), () => key))

const asComfyReport = (report: ComfySchema.NodeErrors) =>
  Record.map(report, (node) => ({
    errors: Array.map(node.errors, (issue) => ({
      type: issue.type,
      message: issue.message,
      details: issue.details,
      extra_info: asComfyInfo(issue.extraInfo)
    })),
    dependent_outputs: node.dependentOutputs,
    class_type: node.classType
  }))

const ErrorJson = Schema.toCodecJson(ComfyError.PromptValidationError)

const isValidationError = Schema.is(ComfyError.PromptValidationError)

/** The client's error for ComfyUI's recorded rejection `name`. */
const rejectionOf = (name: string) =>
  Effect.flip(against(name, (comfy) => comfy("QueuePrompt", { workflow: Samples.txt2img }))).pipe(
    Effect.filterOrElse(
      (error) => isValidationError(error),
      (error) => Effect.die(error)
    )
  )

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version} errors`, (it) => {
    it.effect("a prompt ComfyUI rejects is a PromptValidationError with ComfyUI's whole report", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const rejections = Array.filter(recording.http, (e) => String.startsWith(e.name, "reject "))
        assert.isAbove(rejections.length, 0)
        for (const rejection of rejections) {
          assert.isTrue(Recording.Body.guards.Json(rejection.response.body), rejection.name)
          const { error: answered, node_errors } = yield* Schema.decodeUnknownEffect(Rejection)(
            Recording.Body.guards.Json(rejection.response.body) ? rejection.response.body.value : undefined
          )
          const error = yield* rejectionOf(rejection.name)
          assert.strictEqual(error.message, answered.message, rejection.name)
          assert.strictEqual(error.errorType, answered.type, rejection.name)
          // ComfyUI sends "" and `{}` when it has nothing to add.
          assert.strictEqual(error.details, answered.details === "" ? undefined : answered.details, rejection.name)
          assert.deepStrictEqual(asComfyInfo(error.extraInfo), answered.extra_info, rejection.name)
          assert.deepStrictEqual(asComfyReport(error.nodeErrors), node_errors, rejection.name)
          // As the error crosses the RPC wire.
          const json = yield* Schema.encodeEffect(ErrorJson)(error)
          assert.deepStrictEqual(yield* Schema.decodeEffect(ErrorJson)(json), error, rejection.name)
        }
      })
    )

    it.effect("reads what a rejected workflow lacks from ComfyUI's report", () =>
      Effect.gen(function* () {
        const missingClass = yield* rejectionOf("reject an unknown node class")
        assert.isTrue(ComfyError.isMissingNodeClass(missingClass))
        assert.deepStrictEqual(ComfyError.missingNodeClasses(missingClass), [
          { nodeId: "1", classType: "NoSuchNode", nodeTitle: "NoSuchNode" }
        ])
        assert.strictEqual(
          ComfyError.formatValidationError(missingClass),
          "Node 'NoSuchNode' not found. The custom node may not be installed. (Node ID '#1')"
        )

        const values = yield* rejectionOf("reject values out of range or not among the choices")
        assert.isFalse(ComfyError.isMissingNodeClass(values))
        assert.deepStrictEqual(ComfyError.missingNodeClasses(values), [])
        assert.isFalse(ComfyError.isMissingInputFile(values))
        assert.deepStrictEqual(ComfyError.invalidChoices(values), [
          {
            nodeId: "3",
            classType: "ColorTransfer",
            inputName: "method",
            value: "nope",
            choices: Recording.colorTransferMethods(version)
          }
        ])
        assert.deepStrictEqual(
          Array.map(ComfyError.validationIssues(values), (issue) => [issue.nodeId, issue.classType, issue.type]),
          [
            ["1", "EmptyImage", "value_smaller_than_min"],
            ["3", "ColorTransfer", "value_not_in_list"]
          ]
        )
        assert.deepStrictEqual(String.split(ComfyError.formatValidationError(values), "\n"), [
          "Prompt outputs failed validation",
          "  Node 1 (EmptyImage)'s width: Value 0 smaller than min of 1",
          `  Node 3 (ColorTransfer)'s method: Value not in list: 'nope' not in [${Array.join(
            Array.map(Recording.colorTransferMethods(version), (method) => `'${method}'`),
            ", "
          )}]`
        ])

        const raised = yield* rejectionOf("reject a link to a node that is not there")
        assert.strictEqual(
          ComfyError.formatValidationError(raised),
          "Prompt outputs failed validation\n  Node 1 (SaveImage): Exception when validating node: '99'"
        )
        const [issue] = ComfyError.validationIssues(raised)
        assert.strictEqual(issue?.extraInfo.exceptionType, "KeyError")
        assert.isAbove(issue?.extraInfo.traceback?.length ?? 0, 0)

        const noOutputs = yield* rejectionOf("reject no output node")
        assert.strictEqual(ComfyError.formatValidationError(noOutputs), "Prompt has no outputs")
        assert.isUndefined(noOutputs.extraInfo)

        const missingInput = yield* rejectionOf("reject a required input missing")
        assert.strictEqual(
          ComfyError.formatValidationError(missingInput),
          "Prompt outputs failed validation\n  Node 1 (SaveImage)'s images: Required input is missing"
        )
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
