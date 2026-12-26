/** What a cassette holds of a call, and what it leaves out. */
import { assert, describe, it } from "@effect/vitest"
import { Array, Effect, Formatter, type Schema, Stream, String } from "effect"
import { Base64 } from "effect/encoding"
import { ComfySchema } from "../../../src/index.ts"
import { Cassette } from "../../../src/testing/index.ts"
import { answered, call, ended, failed, listModels, noFolder, recorded, type Program } from "./calls.ts"

const workflow = { "1": { class_type: "Waits", inputs: {} } }
const photo = new Uint8Array([0, 1, 2, 255])
const file = { filename: "photo.png", subfolder: "", type: "input" } as const
const promptId = ComfySchema.PromptId.make("0b9f4a5e-6c1d-4e2f-8a3b-5c6d7e8f9a0b")
const queued = answered({ promptId, queueNumber: 0 })

// What no cassette may hold: the partner nodes' key and token, and the server's paths.
const secrets = { api_key_comfy_org: "key-7f3a91", auth_token_comfy_org: "token-7f3a91" }
const traceback = ['  File "/home/me/ComfyUI/nodes.py", line 1']

describe("A cassette holds", () => {
  it.effect.each<readonly [what: string, program: Program, calls: ReadonlyArray<Cassette.Call>]>([
    [
      "a call without a payload",
      call((comfy) => comfy("ListEmbeddings")),
      [{ procedure: "ListEmbeddings", end: answered(["easynegative"]) }]
    ],
    [
      "calls in the order they started",
      call((comfy) =>
        Effect.andThen(
          comfy("ListModels", { folder: "embeddings" }),
          Effect.exit(comfy("ListModels", { folder: "nope" }))
        )
      ),
      [listModels("embeddings", answered(["easynegative.safetensors"])), listModels("nope", failed(noFolder))]
    ],
    [
      "null for an answer that is nothing",
      call((comfy) => comfy("ClearQueue")),
      [{ procedure: "ClearQueue", end: answered(null) }]
    ],
    [
      "no answer that the call discarded",
      call((comfy) => comfy("ListModels", { folder: "embeddings" }, { discard: true })),
      [listModels("embeddings", ended())]
    ],
    [
      "bytes as base64",
      call((comfy) =>
        Effect.andThen(comfy("UploadImage", { image: photo, filename: "photo.png" }), comfy("GetImage", file))
      ),
      [
        {
          procedure: "UploadImage",
          payload: { image: Base64.encode(photo), filename: "photo.png" },
          end: answered(file)
        },
        { procedure: "GetImage", payload: file, end: answered(Base64.encode(photo)) }
      ]
    ]
  ])("%s", ([, program, calls]) =>
    Effect.gen(function* () {
      assert.deepStrictEqual((yield* recorded(Effect.exit(program)))[1], calls)
    })
  )
})

describe("A cassette leaves out", () => {
  it.effect.each<
    readonly [what: string, extraData: Readonly<Record<string, unknown>>, kept: Readonly<Record<string, Schema.Json>>]
  >([
    [
      "the key and token sent with a prompt",
      { ...secrets, extra_pnginfo: { a: 1 } },
      { extraData: { extra_pnginfo: { a: 1 } } }
    ],
    ["the extra data that held only those", secrets, {}]
  ])("%s", ([, extraData, kept]) =>
    Effect.gen(function* () {
      const [, calls] = yield* recorded(call((comfy) => comfy("QueuePrompt", { workflow, promptId, extraData })))
      assert.deepStrictEqual(calls, [
        { procedure: "QueuePrompt", payload: { workflow, promptId, ...kept }, end: queued }
      ])
    })
  )

  // The server here is a cassette itself, written by hand, which gives the program all it holds.
  const failure = { nodeId: "1", classType: "Boom", exceptionType: "ValueError", message: "boom" }
  const refusal = { _tag: "PromptValidationError", message: "no", errorType: "failed" }
  it.effect.each<
    readonly [
      where: string,
      hiding: (hidden: { readonly [key: string]: Schema.Json }) => Cassette.Call,
      program: Program
    ]
  >([
    [
      "an answer",
      (hidden) => ({
        procedure: "GetJob",
        payload: { promptId },
        end: answered({
          id: promptId,
          status: "failed",
          executionError: failure,
          workflow: { extra_data: { ...hidden, client_id: "me" }, runs: [{ id: 1, ...hidden }] }
        })
      }),
      call((comfy) => comfy("GetJob", { promptId }))
    ],
    [
      "an error",
      (hidden) => ({
        procedure: "QueuePrompt",
        payload: { workflow },
        end: failed({
          ...refusal,
          nodeErrors: {
            "1": {
              classType: "Boom",
              dependentOutputs: [],
              errors: [{ type: "exception", message: "boom", details: "", extraInfo: hidden }]
            }
          }
        })
      }),
      call((comfy) => comfy("QueuePrompt", { workflow }))
    ],
    [
      "an element of a stream",
      (hidden) => ({
        procedure: "Events",
        payload: {},
        elements: [{ value: { _tag: "Other", type: "custom", data: { node: "1", ...hidden } }, at: 0 }],
        end: ended()
      }),
      call((comfy) => Stream.runCollect(comfy("Events", {})))
    ]
  ])("the key, the token and the tracebacks in %s, however deep", ([, hiding, program]) =>
    Effect.gen(function* () {
      const server = Cassette.layerReplay({ calls: [hiding({ ...secrets, traceback })] })
      const [given, calls] = yield* recorded(Effect.result(program), server)
      const seen = Formatter.formatJson(given)
      assert.deepStrictEqual(
        Array.filter(["key-7f3a91", "token-7f3a91", "/home/me"], (secret) => !String.includes(seen, secret)),
        []
      )
      assert.deepStrictEqual(calls, [hiding({})])
    })
  )
})
