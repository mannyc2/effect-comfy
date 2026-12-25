import { NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, Bytes, Context, Effect, Layer, Predicate, Schema, Stream, String } from "effect"
import { FetchHttpClient, HttpClient, HttpClientError, type HttpClientRequest } from "effect/http"
import { ComfyClient, ComfyConnection, ComfyError, type ComfySchema } from "../../src/index.ts"
import { maxChunkBytes } from "../../src/internal/files.ts"
import {
  ComfyBackends,
  ComfyPool,
  ComfyRouter,
  PoolRouting,
  PoolSchema,
  PromptDirectory
} from "../../src/pool/index.ts"
import { FakeComfy, Samples } from "../../src/testing/index.ts"
import type { NodeSuggestions } from "../../src/workflow/index.ts"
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

// A backend's own client, past the pool, which records nothing of what it does.
const ownClient = (url: URL) =>
  Effect.map(Layer.build(ComfyClient.layer({ baseUrl: url })), (built) => Context.get(built, ComfyClient.ComfyClient))

// Ranks the backends as the pool lists them, so gpu-0 is asked first.
const inOrder = Layer.succeed(
  ComfyRouter.ComfyRouter,
  ComfyRouter.ComfyRouter.of({
    usesAffinity: false,
    route: (request, candidates) =>
      Effect.map(ComfyRouter.filterEligible(request, candidates), (eligible) =>
        Array.map(eligible, (snapshot) => snapshot.id)
      )
  })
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
      ).pipe(Layer.provideMerge(Layer.mergeAll(backends, PromptDirectory.layerMemory(), inOrder)))
    )
    return {
      pool: Context.get(context, ComfyPool.PoolClient),
      comfy: Context.get(context, ComfyClient.ComfyClient),
      directory: Context.get(context, PromptDirectory.PromptDirectory),
      fakes: [a.fake, b.fake] as const,
      urls: [a.url, b.url] as const,
      own: [yield* ownClient(a.url), yield* ownClient(b.url)] as const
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

const withNode = (name: string): FakeComfy.Options => ({
  objectInfo: {
    ...Samples.objectInfo,
    [name]: {
      name,
      python_module: `custom_nodes.${name}`,
      input: { required: { image: ["IMAGE", {}] } },
      output: ["IMAGE"]
    }
  }
})

// A custom node that only gpu-1 has.
const gpu1Nodes = withNode("Sharpen")

const followers = ({ outputs }: NodeSuggestions.Suggestions) =>
  Array.flatMap(outputs, ({ to }) => Array.map(to, ({ classType }) => classType))

const isSlotNotFound = Schema.is(ComfyError.NodeSlotNotFound)

const notFound = (error: unknown) => (isSlotNotFound(error) ? [error.missing, error.choices] : error)

layer(PlatformLayer, { buildPerTest: true })("ComfyPool node suggestions", (it) => {
  it.effect("come from a backend that has the node, and are all of that backend", () =>
    Effect.gen(function* () {
      const { comfy, pool } = yield* twoBackends({}, gpu1Nodes)
      assert.include(followers(yield* pool("SuggestNodes", { nodeClass: "Sharpen" })), "SaveImage")
      assert.include(followers(yield* comfy("SuggestNodes", { nodeClass: "Sharpen" })), "SaveImage")
      const from = (backend: string) =>
        Effect.map(
          pool("SuggestNodes", { nodeClass: "VAEDecode", limit: 100 }).pipe(PoolRouting.withBackend(backend)),
          (found) => followers(found)
        )
      assert.notInclude(yield* from("gpu-0"), "Sharpen")
      assert.include(yield* from("gpu-1"), "Sharpen")
    }).pipe(Effect.scoped)
  )

  it.effect("fail with the answer that found the most when no backend has what was asked for", () =>
    Effect.gen(function* () {
      const { pool } = yield* twoBackends({}, gpu1Nodes)
      const refused = (asked: { readonly nodeClass: string; readonly input?: string }) =>
        Effect.map(Effect.flip(pool("SuggestNodes", asked)), (error) => notFound(error))
      assert.deepStrictEqual(yield* refused({ nodeClass: "Sharpen", input: "mask" }), ["input", ["image"]])
      assert.deepStrictEqual(yield* refused({ nodeClass: "Sharpne" }), ["class", ["Sharpen"]])
      assert.deepStrictEqual(yield* refused({ nodeClass: "Nothing like it" }), ["class", []])
      const pinned = pool("SuggestNodes", { nodeClass: "Sharpen" }).pipe(PoolRouting.withBackend("gpu-0"))
      assert.deepStrictEqual(notFound(yield* Effect.flip(pinned)), ["class", []])
    }).pipe(Effect.scoped)
  )

  it.effect("say what a backend with the class lacks, though another has a class of a similar name", () =>
    Effect.gen(function* () {
      const { pool } = yield* twoBackends(withNode("Sharpener"), gpu1Nodes)
      const asked = { nodeClass: "Sharpen", input: "mask" }
      const pinned = pool("SuggestNodes", asked).pipe(PoolRouting.withBackend("gpu-0"))
      assert.deepStrictEqual(notFound(yield* Effect.flip(pinned)), ["class", ["Sharpener"]])
      assert.deepStrictEqual(notFound(yield* Effect.flip(pool("SuggestNodes", asked))), ["input", ["image"]])
    }).pipe(Effect.scoped)
  )

  it.effect(
    "come from the other backend when one can't be reached, and fail as it did when no other has the node",
    () =>
      Effect.gen(function* () {
        const { pool } = yield* twoBackends({}, gpu1Nodes, { drop: { backend: 0, path: "/object_info" } })
        assert.include(followers(yield* pool("SuggestNodes", { nodeClass: "VAEDecode", limit: 100 })), "Sharpen")
        // gpu-0 might have had it.
        const error = yield* Effect.flip(pool("SuggestNodes", { nodeClass: "Sharpne" }))
        assert.isTrue(isRequestError(error) && Predicate.isTagged(error.reason, "ComfyUnreachable"))
      }).pipe(Effect.scoped)
  )
})

// `size` bytes that differ from one place to the next, so pieces out of order show.
const patterned = (size: number) => new Uint8Array(Array.makeBy(size, (index) => index % 251))

const video = patterned(150 * 1024 + 3)

const missing: ComfySchema.ImageRef = { filename: "nowhere.mp4", subfolder: "", type: "output" }

// The whole of a streamed download, and whether every chunk kept to the bound.
const download = <E>(stream: Stream.Stream<Uint8Array, E>) =>
  Effect.map(Stream.runCollect(stream), (chunks) => ({
    bytes: Bytes.concat(chunks),
    bounded: Array.every(chunks, (chunk) => chunk.length <= maxChunkBytes)
  }))

const statusOf = (error: unknown) => (isRequestError(error) ? error.status : error)

layer(PlatformLayer, { buildPerTest: true })("ComfyPool streamed downloads", (it) => {
  it.effect("streams a file from the backend that holds it, and records where it is", () =>
    Effect.gen(function* () {
      const { comfy, directory, own, pool } = yield* twoBackends({}, {})
      const ref = yield* own[1]("UploadImage", { image: video, filename: "clip.mp4", type: "output" })
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [])

      const found = yield* download(pool("GetImageStream", ref))
      assert.isTrue(found.bounded)
      assert.isTrue(Bytes.Equivalence(found.bytes, video))
      assert.deepStrictEqual(yield* directory.locateArtifact(ref), [PoolSchema.BackendId.make("gpu-1")])
      // The location-transparent client reads it the same way.
      assert.isTrue(Bytes.Equivalence((yield* download(comfy("GetImageStream", ref))).bytes, video))
      // When both hold a file, one serves it, and the other's request is closed.
      const both = { filename: "both.mp4", subfolder: "", type: "output" } as const
      yield* own[0]("UploadImage", { image: video, filename: both.filename, type: "output" })
      yield* own[1]("UploadImage", { image: video, filename: both.filename, type: "output" })
      assert.isTrue(Bytes.Equivalence((yield* download(pool("GetImageStream", both))).bytes, video))
      assert.strictEqual((yield* directory.locateArtifact(both)).length, 1)

      // Pinned, it asks only that backend; nowhere, it fails as `/view` does.
      const pinned = yield* Effect.flip(download(pool("GetImageStream", ref).pipe(PoolRouting.withBackend("gpu-0"))))
      assert.strictEqual(statusOf(pinned), 404)
      assert.strictEqual(statusOf(yield* Effect.flip(download(pool("GetImageStream", missing)))), 404)
    }).pipe(Effect.scoped)
  )

  it.effect("fails as the backend that could not answer did, when no other has the file", () =>
    Effect.gen(function* () {
      const { own, pool } = yield* twoBackends({}, {}, { drop: { backend: 1, path: "/view" } })
      const ref = yield* own[0]("UploadImage", { image: video, filename: "clip.mp4", type: "output" })
      assert.isTrue(Bytes.Equivalence((yield* download(pool("GetImageStream", ref))).bytes, video))
      // gpu-1 might have had it.
      const unreachable = yield* Effect.flip(download(pool("GetImageStream", missing)))
      assert.isTrue(isRequestError(unreachable) && Predicate.isTagged(unreachable.reason, "ComfyUnreachable"))
    }).pipe(Effect.scoped)
  )

  it.effect("under shared storage, hands a read to the next backend only when the first could not answer", () =>
    Effect.gen(function* () {
      const cut = yield* twoBackends({}, {}, { storage: "shared", drop: { backend: 0, path: "/view" } })
      // Two fakes share no disk, so the file goes on the one the read ends up at.
      const ref = yield* cut.own[1]("UploadImage", { image: video, filename: "clip.mp4", type: "output" })
      assert.isTrue(Bytes.Equivalence((yield* download(cut.pool("GetImageStream", ref))).bytes, video))

      // gpu-0, asked first, answers that it has no such file, which under
      // shared storage is every backend's answer.
      const answering = yield* twoBackends({}, {}, { storage: "shared" })
      const onGpu1 = yield* answering.own[1]("UploadImage", { image: video, filename: "clip.mp4", type: "output" })
      assert.strictEqual(statusOf(yield* Effect.flip(download(answering.pool("GetImageStream", onGpu1)))), 404)
    }).pipe(Effect.scoped)
  )
})
