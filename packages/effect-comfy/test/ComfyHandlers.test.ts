/**
 * What the handlers add to the spans Effect's RPC server opens, against the
 * fake ComfyUI: ids and counts, and nothing of the user's data.
 */
import { assert, layer } from "@effect/vitest"
import { Array, Cause, Effect, Exit, Formatter, Option, Predicate, Record, Stream, String, Tracer } from "effect"
import { ComfyClient, ComfyError, ComfySchema } from "../src/index.ts"
import { FakeComfy, Samples } from "../src/testing/index.ts"

// A tracer that keeps every span it makes, in the order it made them.
const recording = () => {
  const spans: Array<Tracer.NativeSpan> = []
  const tracer = Tracer.make({
    span(options) {
      const span = new Tracer.NativeSpan(options)
      spans.push(span)
      return span
    }
  })
  return { spans, tracer }
}

const served = (spans: ReadonlyArray<Tracer.NativeSpan>, procedure: string): Tracer.NativeSpan =>
  Array.findFirst(spans, (span) => span.name === procedure && span.kind === "server").pipe(
    Option.getOrElse(() => assert.fail(`no server span for ${procedure}`))
  )

const parentOf = (span: Tracer.NativeSpan): string | undefined =>
  Option.getOrUndefined(Option.map(span.parent, (parent) => parent.spanId))

layer(FakeComfy.layerClient, { buildPerTest: true })("ComfyHandlers", (fake) => {
  fake.effect("adds ids and counts to the span the RPC server opens for each call", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const comfy = yield* ComfyClient.ComfyClient
      const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)

      const queued = yield* traced(comfy("QueuePrompt", { workflow: Samples.txt2img, front: true }))
      yield* traced(comfy("ListModels", { folder: "checkpoints" }))
      yield* traced(comfy("CancelQueued", { promptIds: [queued.promptId] }))
      const events = yield* traced(Stream.runCollect(comfy("Run", { workflow: Samples.txt2img })))
      const ran = Array.findFirst(events, (event) => ComfySchema.RunEvent.guards.Queued(event)).pipe(
        Option.getOrElse(() => assert.fail("the run was not queued"))
      )

      const queueing = served(spans, "QueuePrompt")
      assert.strictEqual(queueing.attributes.get("rpc.method"), "QueuePrompt")
      assert.strictEqual(queueing.attributes.get("comfy.node_count"), 7)
      assert.strictEqual(queueing.attributes.get("comfy.front"), true)
      assert.strictEqual(queueing.attributes.get("comfy.prompt_id"), queued.promptId)
      assert.strictEqual(queueing.attributes.get("comfy.queue_number"), queued.number)
      // The inner steps nest under the call's span, which is the only one.
      const posting = Array.findFirst(spans, (span) => span.name === "Prompts.queuePrompt")
      assert.strictEqual(Option.getOrUndefined(Option.map(posting, (span) => parentOf(span))), queueing.spanId)
      assert.lengthOf(
        Array.filter(spans, (span) => span.name === "QueuePrompt" && span.kind === "server"),
        1
      )

      const models = served(spans, "ListModels")
      assert.strictEqual(models.attributes.get("comfy.model_folder"), "checkpoints")
      assert.strictEqual(models.attributes.get("comfy.model_count"), 2)

      assert.strictEqual(served(spans, "CancelQueued").attributes.get("comfy.prompt_count"), 1)

      const run = served(spans, "Run")
      assert.strictEqual(run.attributes.get("comfy.node_count"), 7)
      assert.strictEqual(run.attributes.get("comfy.prompt_id"), ran.promptId)
      assert.strictEqual(run.attributes.get("comfy.queue_number"), ran.number)
      // Left out, as the call left them out.
      assert.isFalse(run.attributes.has("comfy.front"))
      assert.isFalse(run.attributes.has("comfy.output_count"))
    })
  )

  fake.effect("keeps the names of files and saved workflows, and a workflow's values, out of every span", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const comfy = yield* ComfyClient.ComfyClient
      const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)
      const secret = "private-portrait"

      const uploaded = yield* traced(
        comfy("UploadImage", { image: FakeComfy.imageBytes, filename: `${secret}.png`, subfolder: secret })
      )
      const image = yield* traced(comfy("GetImage", uploaded))
      yield* traced(Stream.runDrain(comfy("GetImageStream", uploaded)))
      const saved = yield* traced(comfy("GetWorkflow", { path: ComfySchema.WorkflowPath.make("txt2img.json") }))
      const path = ComfySchema.WorkflowPath.make(`${secret}/again.json`)
      yield* traced(comfy("SaveWorkflow", { path, workflow: saved }))
      yield* traced(comfy("GetWorkflow", { path }))
      yield* traced(
        Stream.runDrain(
          comfy("Run", {
            workflow: {
              ...Samples.txt2img,
              "6": { class_type: "CLIPTextEncode", inputs: { text: `a ${secret}`, clip: ["4", 1] } },
              "9": { class_type: "SaveImage", inputs: { images: ["8", 0], filename_prefix: secret } }
            }
          })
        )
      )

      assert.isAbove(spans.length, 0)
      for (const span of spans) {
        assert.notInclude(span.name, secret)
        for (const [key, value] of span.attributes) {
          const text = Formatter.format(value)
          assert.isFalse(String.includes(text, secret), `${span.name} ${key}: ${text}`)
        }
      }

      const getImage = served(spans, "GetImage")
      assert.strictEqual(getImage.attributes.get("comfy.size_bytes"), image.length)
      assert.strictEqual(getImage.attributes.get("comfy.folder_type"), "input")
      assert.strictEqual(served(spans, "GetImageStream").attributes.get("comfy.folder_type"), "input")
      assert.strictEqual(served(spans, "UploadImage").attributes.get("comfy.size_bytes"), FakeComfy.imageBytes.length)
      // `GET /view` keeps its span, with its file's name hidden.
      const view = Array.findFirst(
        spans,
        (span) => span.kind === "client" && span.attributes.get("url.path") === "/view"
      )
      assert.isTrue(Option.isSome(view))
      // A request that names a saved workflow in its path makes none.
      assert.isFalse(
        Array.some(spans, (span) => {
          const requested = span.attributes.get("url.path")
          return Predicate.isString(requested) && String.includes(requested, "/userdata/")
        })
      )
      assert.lengthOf(
        Array.filter(spans, (span) => span.name === "GetWorkflow" && span.kind === "server"),
        2
      )
    })
  )

  fake.effect("counts the server's feature flags and replaced classes", () =>
    Effect.gen(function* () {
      const { spans, tracer } = recording()
      const comfy = yield* ComfyClient.ComfyClient
      const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)

      const features = yield* traced(comfy("GetFeatures", undefined))
      const replacements = yield* traced(comfy("GetNodeReplacements", undefined))

      assert.strictEqual(served(spans, "GetFeatures").attributes.get("comfy.feature_count"), Record.size(features))
      assert.strictEqual(
        served(spans, "GetNodeReplacements").attributes.get("comfy.replaced_class_count"),
        Record.size(replacements)
      )
      assert.isAbove(Record.size(replacements), 0)
    })
  )
})

layer(FakeComfy.layerClientWith({ assets: true, assetHashing: true }), { buildPerTest: true })(
  "ComfyHandlers assets",
  (fake) => {
    fake.effect("keeps asset names, tags, metadata, cursors and content hashes out of every span", () =>
      Effect.gen(function* () {
        const { spans, tracer } = recording()
        const comfy = yield* ComfyClient.ComfyClient
        const traced = <A, E>(effect: Effect.Effect<A, E>) => Effect.withTracer(effect, tracer)
        const secret = "private-asset"
        const content = new TextEncoder().encode("secret-asset-bytes")

        const uploaded = yield* traced(
          comfy("UploadAsset", {
            content,
            filename: `${secret}.txt`,
            name: `${secret}-title.txt`,
            tags: ["input", secret],
            userMetadata: { note: secret }
          })
        )
        const hash = Option.getOrThrow(Option.fromUndefinedOr(uploaded.hash))
        const digest = String.slice(hash, "blake3:".length)

        assert.isTrue(yield* traced(comfy("HasAssetHash", { hash })))
        const copy = yield* traced(
          comfy("CreateAssetFromHash", {
            hash,
            name: `${secret}-copy.txt`,
            tags: ["input", secret],
            userMetadata: { note: secret }
          })
        )
        const page = yield* traced(
          comfy("ListAssets", {
            tagsAll: [secret],
            nameContains: secret,
            sortBy: "name",
            limit: 1
          })
        )
        const cursor = Option.getOrThrow(Option.fromUndefinedOr(page.nextCursor))
        yield* traced(comfy("ListAssets", { sortBy: "name", limit: 1, after: cursor }))
        yield* traced(comfy("GetAsset", { id: uploaded.id }))
        yield* traced(comfy("GetAssetContent", { id: uploaded.id }))
        yield* traced(Stream.runDrain(comfy("GetAssetContentStream", { id: uploaded.id })))
        yield* traced(comfy("UpdateAsset", { id: uploaded.id, name: `${secret}-new.txt`, userMetadata: { k: secret } }))
        yield* traced(comfy("ListAssetTags", { prefix: secret }))
        yield* traced(comfy("RefineAssetTags", { tagsAll: [secret], nameContains: secret, limit: 10 }))
        yield* traced(comfy("AddAssetTags", { id: uploaded.id, tags: [`${secret}-added`] }))
        yield* traced(comfy("RemoveAssetTags", { id: uploaded.id, tags: [`${secret}-added`] }))
        yield* traced(comfy("DeleteAsset", { id: copy.id }))
        const unknown = ComfySchema.AssetHash.make(`blake3:${String.repeat("0", 64)}`)
        const missing = yield* traced(Effect.flip(comfy("CreateAssetFromHash", { hash: unknown })))
        assert.deepStrictEqual<unknown>(missing, new ComfyError.AssetBlobNotFound({ hash: unknown }))

        assert.isAbove(spans.length, 0)
        const failed = Array.filter(
          spans,
          (span) => Predicate.isTagged(span.status, "Ended") && Exit.isFailure(span.status.exit)
        )
        assert.isAbove(failed.length, 0)
        for (const span of spans) {
          // An exporter sends the messages of the errors a span ends with.
          const messages =
            Predicate.isTagged(span.status, "Ended") && Exit.isFailure(span.status.exit)
              ? Array.map(Cause.prettyErrors(span.status.exit.cause), (error) => error.message)
              : []
          for (const needle of [secret, hash, digest, cursor, unknown]) {
            assert.notInclude(span.name, needle)
            assert.notInclude(Array.join(messages, "\n"), needle)
            for (const [key, value] of span.attributes) {
              const text = Formatter.format(value)
              assert.isFalse(String.includes(text, needle), `${span.name} ${key}: ${text}`)
            }
          }
        }

        // Ids, counts, sizes and found flag remain on the server spans.
        assert.strictEqual(served(spans, "UploadAsset").attributes.get("comfy.asset_id"), uploaded.id)
        assert.strictEqual(served(spans, "UploadAsset").attributes.get("comfy.size_bytes"), content.length)
        assert.strictEqual(served(spans, "HasAssetHash").attributes.get("comfy.asset_found"), true)
        assert.strictEqual(served(spans, "CreateAssetFromHash").attributes.get("comfy.asset_id"), copy.id)
        assert.strictEqual(served(spans, "GetAsset").attributes.get("comfy.asset_id"), uploaded.id)
        assert.strictEqual(served(spans, "GetAssetContent").attributes.get("comfy.size_bytes"), content.length)
        // `HEAD /api/assets/hash/<hash>` makes no HTTP client span.
        assert.isFalse(
          Array.some(spans, (span) => {
            const requested = span.attributes.get("url.path")
            return Predicate.isString(requested) && String.includes(requested, "/api/assets/hash/")
          })
        )
      })
    )
  }
)
