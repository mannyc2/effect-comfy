/**
 * The client procedures over the fake ComfyUI, called in-process, with and
 * without the bearer token check, for the tests of the surfaces built on
 * them.
 */
import { NodeServices } from "@effect/platform-node"
import { Array, Effect, Layer, Ref, Schema, Stream } from "effect"
import { Tool } from "effect/ai"
import { SecureRandom } from "effect/crypto"
import { Rpc, RpcGroup, RpcTest } from "effect/rpc"
import { TestConsole } from "effect/testing"
import { ComfyHandlers, ComfyRpcs, ComfySchema, RpcGuards } from "../src/index.ts"
import { FakeComfy } from "../src/testing/index.ts"
import { FakeComfyNode, fakeComfyNodeWith } from "./FakeComfyNode.ts"

// Zero bytes make the generated ids predictable: the prompt id, and the
// connection's client id, are both this UUID.
export const ZeroRandom = Layer.succeed(
  SecureRandom.SecureRandom,
  SecureRandom.make((size) => new Uint8Array(size))
)
export const generatedId = "00000000-0000-4000-8000-000000000000"

const handlersOver = (fake: typeof FakeComfyNode) =>
  ComfyHandlers.layer.pipe(Layer.provideMerge(fake), Layer.provide(ZeroRandom))

export const Handlers = handlersOver(FakeComfyNode)

export const parseJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))

export const token = FakeComfy.token
export const authorization = { authorization: "Bearer s3cret" }
export const Env = Layer.mergeAll(Handlers, RpcGuards.layerBearerToken(token), NodeServices.layer, TestConsole.layer)

/** `Env`, over a ComfyUI started with `--enable-assets --enable-asset-hashing`. */
export const AssetsEnv = Layer.mergeAll(
  handlersOver(fakeComfyNodeWith({ assets: true, assetHashing: true })),
  NodeServices.layer,
  TestConsole.layer
)

export const client = RpcTest.makeClient(ComfyRpcs.ComfyRpcs, { flatten: true })

// The same procedures and handlers behind the bearer token check.
export const Guarded = ComfyRpcs.ComfyRpcs.middleware(RpcGuards.BearerToken)
export const guardedClient = RpcTest.makeClient(Guarded, { flatten: true })

export const sentBodies = Effect.gen(function* () {
  const { posts } = yield* FakeComfy.Fake
  return Array.map(
    Array.filter(yield* Ref.get(posts), (post) => post.path === "/prompt"),
    (post) => post.body
  )
})

export const workflow = { "3": { class_type: "KSampler", inputs: { seed: 1 } } }
export const workflowJson = '{"3":{"class_type":"KSampler","inputs":{"seed":1}}}'
export const badWorkflow = { "9": { class_type: "BadNode" } }
export const promptId = ComfySchema.NewPromptId.make("3f2b8c1e-5d4a-4e6f-9a7b-1c2d3e4f5a6b")

// Streaming procedures go through the same adapters: the CLI prints one line per
// element, MCP sends progress and returns the count and last element.
export class CountRpcs extends RpcGroup.make(
  Rpc.make("Count", { payload: { to: Schema.Int }, success: Schema.Int, stream: true }).annotate(Tool.Readonly, true)
) {}

export const CountHandlers = CountRpcs.toLayer({
  Count: ({ to }) => Stream.range(1, to)
})

export const countClient = RpcTest.makeClient(CountRpcs, { flatten: true })
