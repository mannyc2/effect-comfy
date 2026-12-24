/** What `comfy run` leaves in its records, and that it does nothing else because of them. */
import { NodeServices, NodeSocket } from "@effect/platform-node"
import { assert, layer } from "@effect/vitest"
import { Array, ConfigProvider, Effect, Exit, FileSystem, Layer, Path, Predicate, Schema, String } from "effect"
import { SecureRandom } from "effect/crypto"
import { FetchHttpClient } from "effect/http"
import { TestClock, TestConsole } from "effect/testing"
import { ComfyClient, ComfyConnection } from "effect-comfy"
import { RunRecord, RunRecords } from "effect-comfy/records"
import { FakeComfy, Samples } from "effect-comfy/testing"
import * as Cli from "../src/Cli.ts"
import { ephemeralLoopbackServer, nodeServer } from "./nodeServer.ts"

const Env = ComfyClient.layerFromConnection.pipe(
  Layer.provideMerge(FakeComfy.layer),
  Layer.provideMerge(Layer.merge(ephemeralLoopbackServer(), NodeSocket.layerWebSocketConstructor)),
  Layer.provideMerge(
    Layer.mergeAll(FetchHttpClient.layer, NodeServices.layer, TestConsole.layer, SecureRandom.layerWebCrypto)
  )
)

// `comfy` with its records in `directory`, or with none.
const comfyIn = (directory: string | undefined, args: ReadonlyArray<string>) =>
  Effect.andThen(
    // The order of the records is that of when their runs started.
    TestClock.adjust("1 second"),
    Cli.run({
      version: "0.0.0",
      server: ({ host, maxPayload }) => nodeServer({ host, maxPayload }),
      client: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
      logClient: Layer.effect(ComfyClient.ComfyClient, Effect.service(ComfyClient.ComfyClient)),
      connection: Layer.effect(ComfyConnection.ComfyConnection, Effect.service(ComfyConnection.ComfyConnection)),
      records: directory === undefined ? undefined : RunRecords.layerWith({ directory })
    })(args)
  )

const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

const toJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown))

// A folder for records, and beside it the workflows the tests run.
const setUp = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const at = yield* fs.makeTempDirectoryScoped()
  const file = (name: string) => path.join(at, name)
  yield* fs.writeFileString(file("api.json"), yield* toJson(Samples.txt2img))
  yield* fs.writeFileString(file("editor.json"), yield* toJson(Samples.txt2imgEditor))
  yield* fs.writeFileString(
    file("fails.json"),
    yield* toJson({
      "3": { class_type: "Fails", inputs: { seed: 1 } },
      "9": { class_type: "SaveImage", inputs: { images: ["3", 0] } }
    })
  )
  return { directory: file("records"), file }
})

// Runs `effect` in what `layer` builds anew, for a test that needs more than one of a kind.
const provideNew = <A, E, R, Provided, LayerError, Needed>(
  effect: Effect.Effect<A, E, R>,
  of: Layer.Layer<Provided, LayerError, Needed>
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const context = yield* Layer.buildWithMemoMap(of, yield* Layer.makeMemoMap, yield* Effect.scope)
      return yield* Effect.provide(effect, context)
    })
  )

const recordsIn = (directory: string) =>
  provideNew(
    Effect.gen(function* () {
      const listed = yield* (yield* RunRecords.RunRecords).recent(100)
      return yield* Effect.forEach(listed, ({ record }) => Effect.fromResult(record))
    }),
    RunRecords.layerWith({ directory })
  )

// What was printed since the last call, with the prompt's id left out, which
// is another for each run.
const printed = Effect.gen(function* () {
  const lines = [...(yield* TestConsole.logLines), ...(yield* TestConsole.errorLines)]
  return Array.map(
    Array.filter(lines, (line) => Predicate.isString(line)),
    (line) =>
      String.replace(
        String.replaceAll(line, /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>"),
        /"queueNumber":\d+/,
        ""
      )
  )
})

// What a run prints and whether it succeeds, on a ComfyUI of its own, whose
// cache and file names start anew.
const outcomeOf = (records: string | undefined, args: ReadonlyArray<string>) =>
  provideNew(
    Effect.gen(function* () {
      const exit = yield* Effect.exit(comfyIn(records, ["run", ...args]))
      return { succeeded: Exit.isSuccess(exit), printed: yield* printed }
    }),
    Env
  )

const endOf = (record: RunRecord.RunRecord) => RunRecord.statusOf(record, record.writtenAt)

layer(Env, { buildPerTest: true })("the records of comfy run", (it) => {
  it.effect("hold the workflow as it was queued, with its texts hidden", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      yield* comfyIn(directory, ["run", file("api.json")])
      yield* comfyIn(directory, ["run", file("editor.json"), "--set", "Positive.text=a fox", "--set", "3.steps=25"])
      yield* comfyIn(directory, ["run", "gallery:default"])
      const [gallery, editor, api] = yield* recordsIn(directory)
      assert.deepStrictEqual(gallery?.source, { kind: "gallery", name: "default" })
      assert.strictEqual(editor?.source?.kind, "file")
      assert.isTrue(RunRecord.isHidden(editor?.source?.name ?? ""))
      for (const record of [gallery, editor, api]) {
        assert.isTrue(Predicate.isTagged(record?.outcome, "Succeeded"))
        assert.isTrue(RunRecord.isHidden(record?.workflow?.["6"]?.inputs.text))
        assert.strictEqual(record?.workflow?.["4"]?.inputs.ckpt_name, "v1-5-pruned-emaonly.safetensors")
        assert.strictEqual(record?.server?.comfyui, "0.3.40")
      }
      assert.strictEqual(editor?.workflow?.["3"]?.inputs.steps, 25)
      assert.strictEqual(api?.workflow?.["3"]?.inputs.steps, 20)
      assert.notStrictEqual(editor?.workflow?.["6"]?.inputs.text, api?.workflow?.["6"]?.inputs.text)
    }).pipe(Effect.scoped)
  )

  it.effect("change nothing that is printed, and no error, also where they cannot be written", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      const runs = [
        [file("api.json")],
        [file("editor.json"), "--set", "3.steps=25"],
        [file("editor.json"), "--set", "3.steps=0"],
        [file("fails.json")],
        ["saved:nope.json"]
      ]
      for (const args of runs) {
        const plain = yield* outcomeOf(undefined, args)
        assert.isNotEmpty(plain.printed)
        assert.deepStrictEqual(yield* outcomeOf(directory, args), plain)
        // A file is where the folder should be.
        assert.deepStrictEqual(yield* outcomeOf(file("api.json"), args), plain)
      }
      assert.deepStrictEqual(
        Array.map(yield* recordsIn(directory), (record) => endOf(record)),
        ["refused", "failed", "refused", "succeeded", "succeeded"]
      )
    }).pipe(Effect.scoped)
  )

  it.effect("are kept unless --no-record or COMFY_RECORD says not to", () =>
    Effect.gen(function* () {
      const { directory, file } = yield* setUp
      const count = Effect.map(recordsIn(directory), (records) => records.length)
      const run = (...flags: ReadonlyArray<string>) => comfyIn(directory, ["run", file("api.json"), ...flags])
      yield* run("--no-record")
      yield* run("--params")
      for (const off of ["false", "0", "off", "nonsense"]) {
        yield* withConfig({ COMFY_RECORD: off })(run())
      }
      assert.strictEqual(yield* count, 0)
      yield* withConfig({ COMFY_RECORD: "false" })(run("--record"))
      yield* withConfig({ COMFY_RECORD: "true" })(run())
      yield* withConfig({ COMFY_RECORD: "" })(run())
      assert.strictEqual(yield* count, 3)
    }).pipe(Effect.scoped)
  )
})
