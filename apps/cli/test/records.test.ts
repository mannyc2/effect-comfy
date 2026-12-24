/** What `comfy run` leaves in its records, and that it does nothing else because of them. */
import { assert, layer } from "@effect/vitest"
import { Array, ConfigProvider, Effect, Exit, Predicate, String } from "effect"
import { TestConsole } from "effect/testing"
import { RunRecord, RunRecords } from "effect-comfy/records"
import { comfyIn, Env, provideNew, setUp } from "./recording.ts"

const withConfig = (config: Record<string, string>) =>
  Effect.provideService(ConfigProvider.ConfigProvider, ConfigProvider.fromUnknown(config))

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
