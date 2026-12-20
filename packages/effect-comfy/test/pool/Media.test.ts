import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Context, Effect, Layer, Predicate, Schema, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, type HttpClientRequest } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError } from "../../src/index.ts"
import { ComfyBackends, ComfyPool, PoolRouting, PromptDirectory } from "../../src/pool/index.ts"
import { FakeComfy } from "../../src/testing/index.ts"
import { nodeHttpServer } from "../FakeComfyNode.ts"

const PlatformLayer = Layer.mergeAll(FetchHttpClient.layer, NodeSocket.layerWebSocketConstructor)

// A fake ComfyUI on a port of its own, answering as `options` say.
const fakeBackend = (options: FakeComfy.Options) =>
  Effect.map(Layer.build(FakeComfy.layerWith(options).pipe(Layer.provide(nodeHttpServer))), (context) => ({
    fake: Context.get(context, FakeComfy.Fake),
    url: Context.get(context, ComfyConnection.ComfyConnection).baseUrl
  }))

// Requests to `url` whose path holds `path` fail as a dropped connection does.
const dropping = (url: URL, path: string) =>
  Layer.effect(
    HttpClient.HttpClient,
    Effect.map(HttpClient.HttpClient, (client) =>
      HttpClient.transform(client, (own, request: HttpClientRequest.HttpClientRequest) => {
        const target = new URL(request.url)
        return target.origin === url.origin && String.includes(target.pathname, path)
          ? Effect.fail(
              new HttpClientError.HttpClientError({
                reason: new HttpClientError.TransportError({ request, description: "connection reset" })
              })
            )
          : own
      })
    )
  )

// A pool of two fake backends, each with the models its options give.
const twoBackends = (
  gpu0: FakeComfy.Options,
  gpu1: FakeComfy.Options,
  options?: {
    readonly storage?: "local" | "shared"
    readonly drop?: { readonly backend: 0 | 1; readonly path: string }
  }
) =>
  Effect.gen(function* () {
    const a = yield* fakeBackend(gpu0)
    const b = yield* fakeBackend(gpu1)
    const drop = options?.drop
    const backends = ComfyBackends.layer(
      { "gpu-0": { connection: { baseUrl: a.url } }, "gpu-1": { connection: { baseUrl: b.url } } },
      { healthCheckInterval: false }
    ).pipe(Layer.provide(drop === undefined ? Layer.empty : dropping(drop.backend === 0 ? a.url : b.url, drop.path)))
    const context = yield* Layer.build(
      Layer.mergeAll(
        ComfyPool.layerClient({ storage: options?.storage }),
        ComfyPool.layerComfyClient({ storage: options?.storage })
      ).pipe(Layer.provideMerge(Layer.mergeAll(backends, PromptDirectory.layerMemory())))
    )
    return {
      pool: Context.get(context, ComfyPool.PoolClient),
      comfy: Context.get(context, ComfyClient.ComfyClient),
      directory: Context.get(context, PromptDirectory.PromptDirectory),
      fakes: [a.fake, b.fake] as const,
      urls: [a.url, b.url] as const
    }
  })

const inkMetadata = { ss_base_model_version: "sdxl_base_v1-0", ss_output_name: "ink" }
const fluxMetadata = { "modelspec.architecture": "flux-1-dev" }

// gpu-0 holds `ink.safetensors` and a LoRA without metadata; gpu-1 holds
// `flux.safetensors` and no loras folder at all.
const gpu0Models: FakeComfy.Options = {
  models: { loras: ["ink.safetensors", "bare.safetensors"] },
  modelMetadata: { loras: { "ink.safetensors": inkMetadata } }
}
const gpu1Models: FakeComfy.Options = {
  models: { diffusion_models: ["flux.safetensors"] },
  modelMetadata: { diffusion_models: { "flux.safetensors": fluxMetadata } }
}

const isNotFound = Schema.is(ComfyError.ModelMetadataNotFound)
const isRequestError = Schema.is(ComfyError.ComfyRequestError)

// What a failed read said was missing, or the error itself.
const missingOf = (error: unknown) => (isNotFound(error) ? error.missing : error)

layer(PlatformLayer, { buildPerTest: true })("ComfyPool model metadata", (it) => {
  it.effect("reads a model's metadata from the backend that has the file", () =>
    Effect.gen(function* () {
      const { comfy, pool } = yield* twoBackends(gpu0Models, gpu1Models)
      assert.deepStrictEqual(
        yield* pool("GetModelMetadata", { folder: "loras", filename: "ink.safetensors" }),
        inkMetadata
      )
      assert.deepStrictEqual(
        yield* pool("GetModelMetadata", { folder: "diffusion_models", filename: "flux.safetensors" }),
        fluxMetadata
      )
      // The location-transparent client gives the same, errors included.
      assert.deepStrictEqual(
        yield* comfy("GetModelMetadata", { folder: "unet", filename: "flux.safetensors" }),
        fluxMetadata
      )

      // Of the backends' answers, the one that found the most: gpu-0 has the
      // file without metadata, gpu-1 not even the folder.
      const bare = yield* Effect.flip(pool("GetModelMetadata", { folder: "loras", filename: "bare.safetensors" }))
      assert.strictEqual(missingOf(bare), "metadata")
      const gone = yield* Effect.flip(comfy("GetModelMetadata", { folder: "loras", filename: "gone.safetensors" }))
      assert.strictEqual(missingOf(gone), "file")
      const nowhere = yield* Effect.flip(pool("GetModelMetadata", { folder: "nope", filename: "x.safetensors" }))
      assert.strictEqual(missingOf(nowhere), "folder")

      // Pinned, it asks only that backend.
      const pinned = yield* Effect.flip(
        pool("GetModelMetadata", { folder: "loras", filename: "ink.safetensors" }).pipe(
          PoolRouting.withBackend("gpu-1")
        )
      )
      assert.deepStrictEqual(
        pinned,
        new ComfyError.ModelMetadataNotFound({ folder: "loras", filename: "ink.safetensors", missing: "folder" })
      )
    }).pipe(Effect.scoped)
  )

  it.effect("fails as the backend that could not answer did, when no other has the file", () =>
    Effect.gen(function* () {
      const { pool } = yield* twoBackends(gpu0Models, gpu1Models, { drop: { backend: 1, path: "/view_metadata" } })
      // gpu-0 has it, whatever gpu-1 does.
      assert.deepStrictEqual(
        yield* pool("GetModelMetadata", { folder: "loras", filename: "ink.safetensors" }),
        inkMetadata
      )
      // gpu-1 might have had it.
      const flux = yield* Effect.flip(
        pool("GetModelMetadata", { folder: "diffusion_models", filename: "flux.safetensors" })
      )
      assert.isTrue(isRequestError(flux) && Predicate.isTagged(flux.reason, "ComfyUnreachable"))
    }).pipe(Effect.scoped)
  )
})
