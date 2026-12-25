/**
 * Keys and passwords in the widgets of a workflow, which a file and a picture
 * of it give away.
 */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, String } from "effect"
import { WorkflowView } from "../../src/draw/index.ts"
import { gistOf } from "../../src/draw/internal/gist.ts"
import { EditorWorkflow } from "../../src/workflow/index.ts"

const asks = (name: string, value: unknown) => ({
  id: 7,
  type: "AskModel",
  inputs: [{ name, type: "STRING", widget: { name }, link: null }],
  widgets_values: [value]
})

const secretsIn = (workflow: unknown) =>
  Effect.flatMap(EditorWorkflow.decode(workflow), (editor) => WorkflowView.secrets(editor, {}))

describe("WorkflowView.secrets", () => {
  it.effect.each([
    "api_key",
    "API Key",
    "api-key",
    "openaiApiKey",
    "OPENAI_API_KEY",
    "model.api_key",
    "aws_secret_access_key",
    "private_key",
    "hf_token",
    "token",
    "Password"
  ])("knows %s for a key", (name) =>
    Effect.gen(function* () {
      assert.deepStrictEqual(yield* secretsIn({ nodes: [asks(name, "sk-12345")] }), [{ nodeId: "7", name }])
      assert.deepStrictEqual(yield* secretsIn({ nodes: [asks(name, " ")] }), [])
    })
  )

  it.effect.each(["max_tokens", "keyframe", "monkey", "keep_secrets_out", "tokenizer", "text"])(
    "does not take %s for one",
    (name) => Effect.map(secretsIn({ nodes: [asks(name, "sk-12345")] }), (found) => assert.deepStrictEqual(found, []))
  )

  it.effect.each([String.repeat("k", 200), "-----BEGIN\nkey"])("knows one that is shown as a text", (key) =>
    Effect.gen(function* () {
      const editor = yield* EditorWorkflow.decode({ nodes: [asks("api_key", key)] })
      assert.lengthOf(yield* WorkflowView.secrets(editor, {}), 1)
      const { nodes } = yield* WorkflowView.make(editor, {})
      assert.deepStrictEqual(Array.getSomes(Array.map(nodes, (node) => gistOf(node))), [])
    })
  )

  it.effect("knows one that a primitive holds for a node", () =>
    Effect.gen(function* () {
      const fed = { ...asks("api_key", ""), inputs: [{ name: "api_key", widget: { name: "api_key" }, link: 1 }] }
      const primitive = {
        id: 2,
        type: "PrimitiveNode",
        outputs: [{ name: "STRING", links: [1] }],
        widgets_values: ["sk-12345"]
      }
      const editor = yield* EditorWorkflow.decode({ nodes: [primitive, fed], links: [[1, 2, 0, 7, 0, "STRING"]] })
      assert.deepStrictEqual(yield* WorkflowView.secrets(editor, {}), [{ nodeId: "2", name: "value" }])
      const { nodes } = yield* WorkflowView.make(editor, {})
      assert.deepStrictEqual(Array.getSomes(Array.map(nodes, (node) => gistOf(node))), [])
      // Without the node that it is for, too.
      const part = yield* WorkflowView.makePart(editor, {}, ["2"])
      assert.deepStrictEqual(Array.getSomes(Array.map(part.nodes, (node) => gistOf(node))), [])
    })
  )
})
