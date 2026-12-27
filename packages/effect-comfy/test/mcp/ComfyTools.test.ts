/**
 * ComfyUI's own procedures as MCP tools: which of them only read and which can
 * destroy something, and those whose files, errors or targets need care on the
 * way to an agent and back.
 */
import { assert, describe, layer } from "@effect/vitest"
import { Array, Effect, Queue, Record, Schema, String } from "effect"
import { Base64 } from "effect/encoding"
import type { Rpc, RpcGroup } from "effect/rpc"
import { ComfyRpcs } from "../../src/index.ts"
import { RpcMcp } from "../../src/mcp/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { AssetsEnv, badWorkflow, client, Env, promptId, workflow } from "../ComfyRpcEnv.ts"
import { answerOf, connect, errorOf, picturesOf, textOf } from "./session.ts"

type Procedure = Rpc.Tag<RpcGroup.Rpcs<typeof ComfyRpcs.ComfyRpcs>>
type Arguments = Readonly<Record<string, unknown>>

const tools = (expose: ReadonlyArray<Procedure>) => connect(RpcMcp.layer(ComfyRpcs.ComfyRpcs, { client, expose }))

/** What the tool of `procedure` answers. */
const call = Effect.fnUntraced(function* (procedure: Procedure, given: Arguments) {
  const { callTool } = yield* tools([procedure])
  return yield* callTool({ name: procedure, arguments: given })
})

const base64 = Base64.encode(FakeComfy.imageBytes)

layer(Env, { buildPerTest: true })("ComfyUI's procedures as tools", (it) => {
  // An agent's client may run a tool that only reads without asking, and warn of one that destroys.
  it.effect("say that they only read, but for those that add or can destroy something", () =>
    Effect.gen(function* () {
      const all = Array.map(Array.fromIterable(ComfyRpcs.ComfyRpcs.requests.values()), ({ _tag: tag }) => tag)
      const { tools: listed } = yield* (yield* tools(all)).listTools()
      const kinds = Array.groupBy(listed, ({ annotations }): string =>
        annotations?.readOnlyHint === true ? "reads" : annotations?.destructiveHint === true ? "destroys" : "adds"
      )
      assert.deepStrictEqual(
        Record.map(Record.remove(kinds, "reads"), (some) => Array.map(some, ({ name }) => name)),
        {
          adds: ["QueuePrompt", "Run", "RunTemplate", "UploadAsset", "CreateAssetFromHash", "AddAssetTags"],
          destroys: [
            "CancelQueued",
            "ClearQueue",
            "Interrupt",
            "FreeMemory",
            "DeleteHistory",
            "ClearHistory",
            // An upload under a name ComfyUI already has can replace that file.
            "UploadImage",
            "UploadMask",
            "SaveWorkflow",
            "MoveWorkflow",
            "DeleteWorkflow",
            "UpdateAsset",
            "DeleteAsset",
            "RemoveAssetTags"
          ]
        }
      )
    })
  )

  it.effect("tell an agent what a node is, and what to do with a workflow that is none", () =>
    Effect.gen(function* () {
      const { tools: listed } = yield* (yield* tools(["QueuePrompt"])).listTools()
      const { workflow: described } = listed[0]?.inputSchema.properties ?? {}
      assert.deepNestedInclude(described, { "allOf[0].additionalProperties.required": ["class_type", "inputs"] })
      assert.deepInclude(yield* errorOf(yield* call("QueuePrompt", { workflow: { prompt: workflow } })), {
        errorType: "invalid_workflow",
        message:
          "This is what is sent to ComfyUI to queue a workflow, not the workflow. Give what its prompt field holds."
      })
      assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/prompt"), [])
    })
  )

  it.effect("give an agent every node error of a refused workflow", () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* errorOf(yield* call("QueuePrompt", { workflow: badWorkflow })), {
        _tag: "PromptValidationError",
        errorType: "prompt_outputs_failed_validation",
        message: "Prompt outputs failed validation",
        nodeErrors: {
          "9": {
            classType: "BadNode",
            dependentOutputs: ["9"],
            errors: [
              {
                type: "required_input_missing",
                message: "Required input is missing",
                details: "images",
                extraInfo: {}
              }
            ]
          }
        }
      })
    })
  )

  it.effect("tell of a preview as a step of the run, without its picture", () =>
    Effect.gen(function* () {
      const { callTool, notifications } = yield* tools(["Run"])
      const given = { workflow, previews: true }
      const result = yield* callTool({ name: "Run", arguments: given, _meta: { progressToken: "run" } })
      const sent = yield* Schema.decodeUnknownEffect(
        Schema.Array(Schema.Struct({ payload: Schema.Struct({ message: Schema.optionalKey(Schema.String) }) }))
      )(yield* Queue.clear(notifications))
      const messages = Array.map(sent, ({ payload }) => payload.message)
      assert.deepInclude(answerOf(result), { count: messages.length })
      assert.isTrue(Array.contains(messages, undefined))
      assert.isFalse(Array.some(messages, (message = "") => String.includes(message, "Preview")))
    })
  )

  describe("Interrupt", () => {
    it.effect.each<
      readonly [what: string, target: Arguments, refusal: string | undefined, posted: ReadonlyArray<unknown>]
    >([
      ["the prompt named", { promptId }, undefined, [{ prompt_id: promptId }]],
      ["whatever runs, when asked", { any: true }, undefined, [{}]],
      ["nothing without a target", {}, "Give promptId, or any to interrupt whatever runs", []],
      ["nothing for an empty id", { promptId: "" }, "Give promptId, or any to interrupt whatever runs", []],
      ["nothing for two targets", { promptId, any: true }, "Give either promptId or any, not both", []]
    ])("stops %s", ([_what, target, refusal, posted]) =>
      Effect.gen(function* () {
        const result = yield* call("Interrupt", target)
        assert.strictEqual(result.isError === true, refusal !== undefined)
        assert.include(textOf(result), refusal ?? "")
        assert.deepStrictEqual(yield* (yield* FakeComfy.Fake).posted("/interrupt"), posted)
      })
    )

    it.effect("describes both targets", () =>
      Effect.gen(function* () {
        const { tools: listed } = yield* (yield* tools(["Interrupt"])).listTools()
        assert.deepStrictEqual(
          Array.map(listed, ({ inputSchema }) => inputSchema.properties),
          [
            {
              promptId: {
                type: "string",
                minLength: 1,
                description: "Interrupt only if this prompt is the one running"
              },
              any: {
                type: "boolean",
                enum: [true],
                description: "Interrupt whatever runs, which may be someone else's prompt"
              }
            }
          ]
        )
      })
    )
  })

  it.effect("take a picture or a mask as base64, and give it back as a picture", () =>
    Effect.gen(function* () {
      const { callTool } = yield* tools(["UploadImage", "UploadMask", "GetImage"])
      const place = { subfolder: "agent", type: "input" }
      const uploaded = yield* callTool({
        name: "UploadImage",
        arguments: { ...place, filename: "fox.png", image: base64 }
      })
      assert.deepStrictEqual(answerOf(uploaded), { ...place, filename: "fox.png" })
      const masked = yield* callTool({
        name: "UploadMask",
        arguments: { ...place, filename: "mask.png", image: base64, originalRef: answerOf(uploaded) }
      })
      assert.deepStrictEqual(answerOf(masked), { ...place, filename: "mask.png" })
      const [fox, mask] = yield* Effect.all(
        Array.map(["fox.png", "mask.png"] as const, (filename) =>
          Effect.map(callTool({ name: "GetImage", arguments: { ...place, filename } }), (result) => picturesOf(result))
        )
      )
      assert.deepStrictEqual(
        Array.map(fox ?? [], ({ data, mimeType }) => [mimeType, data]),
        [["image/png", FakeComfy.imageBytes]]
      )
      // ComfyUI writes the picture anew with the mask's alpha.
      assert.lengthOf(mask ?? [], 1)
    })
  )
})

layer(AssetsEnv, { buildPerTest: true })("ComfyUI's assets as tools", (it) => {
  it.effect("take a file as base64, give it back as a picture, and name one that is missing", () =>
    Effect.gen(function* () {
      const { callTool } = yield* tools(["UploadAsset", "ListAssets", "GetAssetContent", "DeleteAsset", "GetAsset"])
      const ask = (name: Procedure, given: Arguments) => callTool({ name, arguments: given })
      const uploaded = yield* ask("UploadAsset", {
        content: base64,
        filename: "fox.png",
        tags: ["input"],
        userMetadata: { by: "an agent" }
      })
      const Asset = Schema.Struct({ id: Schema.String, name: Schema.String })
      const listed = yield* ask("ListAssets", { tagsAll: ["input"] })
      const { assets } = yield* Schema.decodeUnknownEffect(Schema.Struct({ assets: Schema.Array(Asset) }))(
        answerOf(listed)
      )
      const { id, name } = yield* Schema.decodeUnknownEffect(Asset)(answerOf(uploaded))
      assert.deepStrictEqual(assets, [{ id, name }])
      assert.strictEqual(name, "fox.png")

      assert.deepStrictEqual(
        Array.map(picturesOf(yield* ask("GetAssetContent", { id })), ({ data }) => data),
        [FakeComfy.imageBytes]
      )
      yield* ask("DeleteAsset", { id })
      assert.deepInclude(yield* errorOf(yield* ask("GetAsset", { id })), { _tag: "AssetNotFound" })
    })
  )
})
