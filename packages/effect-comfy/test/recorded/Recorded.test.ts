/**
 * The library against what a real ComfyUI sent (`Recording.ts`): every
 * answer it reads decodes, every transcript follows to the end it really
 * had, and the files ComfyUI wrote read back.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, describe, layer } from "@effect/vitest"
import { Array, DateTime, Effect, Layer, Option, Order, Predicate, Record, Result, Schema, String } from "effect"
import { decodeFrame } from "../../src/ComfyEvents.ts"
import { imagesOf, PromptId, RunEvent, SystemStats, WorkflowPath } from "../../src/ComfySchema.ts"
import * as Follow from "../../src/internal/follow.ts"
import * as Wire from "../../src/internal/wire.ts"
import { EditorWorkflow, NodeSpec, PngMetadata } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))

/** The id of the recorder's prompt `n` (`scripts/fixtures/Scenarios.ts`). */
const promptId = (n: number) => `00000000-0000-4000-8000-${String.padStart(12, "0")(`${n}`)}`

/** The image the success scenario saved first. */
const savedImage = "fixture_00001_.png"

// The messages the client reads, and the ones it has decided to skip.
const read = [
  "status",
  "execution_start",
  "execution_cached",
  "executing",
  "progress",
  "executed",
  "execution_success",
  "execution_error",
  "execution_interrupted"
]
const skipped = [
  // The server's answer to the client's own feature flags.
  "feature_flags",
  // Every node's state at once; `progress` and `executing` say the same for the node that runs.
  "progress_state"
]

const exchange = (recording: Recording.Recording["Service"], name: string) =>
  Option.getOrElse(
    Array.findFirst(recording.http, (e) => e.name === name),
    () => assert.fail(`no exchange ${name}`)
  )

const jsonBody = (e: Recording.Exchange): unknown =>
  Recording.Body.guards.Json(e.response.body) ? e.response.body.value : assert.fail(`${e.name} has no JSON body`)

const decode = <A>(schema: Schema.Decoder<A>, value: unknown) => Schema.decodeUnknownEffect(schema)(value)

const specsOf = (recording: Recording.Recording["Service"]) =>
  Effect.flatMap(recording.objectInfo, (objectInfo) =>
    Effect.map(decode(NodeSpec.ObjectInfo, objectInfo), (decoded) => NodeSpec.fromObjectInfo(decoded))
  )

// Follows a scenario's first prompt through its messages, as a stream
// would, and ends it from the history when the messages say to.
const follow = Effect.fnUntraced(function* (scenario: string, id: string) {
  const recording = yield* Recording.Recording
  const transcript = yield* recording.transcript(scenario)
  const events = Array.getSomes(
    Array.filterMap(transcript.frames, (frame) =>
      "binary" in frame
        ? Result.failVoid
        : Result.succeed(Option.flatMap(encodeJson(frame), (text) => decodeFrame(text)))
    )
  )
  const followed: Follow.Followed = { promptId: PromptId.make(id), previews: true, own: true }
  const steps: Array<Follow.Step> = []
  for (const [i, event] of events.entries()) {
    const reaction = Follow.react(followed, event, i === events.length - 1)
    if (Follow.Reaction.$is("Emit")(reaction)) {
      steps.push(reaction.step)
    }
    if (Follow.Reaction.$is("ReadHistory")(reaction) && i === events.length - 1) {
      const history = yield* decode(
        Wire.RawHistory,
        jsonBody(
          Option.getOrElse(
            Array.findFirst(recording.http, (e) => e.request.url === `/history/${id}`),
            () => assert.fail(`no history of ${id}`)
          )
        )
      )
      const entry = Option.getOrElse(Wire.historyEntry(history, id), () => assert.fail(`${id} is not in its history`))
      steps.push(Follow.finish(entry))
    }
  }
  return steps
})

// The year a file was last changed, 0 when the server did not say.
const year = (modified: DateTime.Utc | undefined) =>
  modified === undefined ? 0 : DateTime.getPartUtc(modified, "year")

describe("Recordings", () => {
  layer(NodeServices.layer)((it) => {
    it.effect("cover every folder under test/fixtures/comfyui", () =>
      Effect.map(Recording.versions, (versions) => assert.deepStrictEqual(versions, Recording.recorded))
    )
  })
})

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version}`, (it) => {
    it.effect("system_stats decodes", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const stats = yield* decode(SystemStats, recording.systemStats)
        assert.strictEqual(stats.system.comfyui_version, version)
      })
    )

    it.effect("object_info decodes, every class", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const raw = yield* decode(Schema.Record(Schema.String, Schema.Unknown), yield* recording.objectInfo)
        const specs = yield* specsOf(recording)
        assert.deepStrictEqual(Record.keys(specs), Record.keys(raw))
      })
    )

    it.effect("every message a scenario received is one the client reads or skips on purpose", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        for (const scenario of recording.manifest.scenarios) {
          const transcript = yield* recording.transcript(scenario)
          for (const frame of transcript.frames) {
            if ("binary" in frame) {
              continue
            }
            if (Array.contains(skipped, frame.type)) {
              continue
            }
            assert.isTrue(
              Array.contains(read, frame.type),
              `${scenario}: a ${frame.type} message the client does not know`
            )
            assert.isTrue(
              Option.isSome(Option.flatMap(encodeJson(frame), (text) => decodeFrame(text))),
              `${scenario}: a ${frame.type} message the client cannot decode`
            )
          }
        }
      })
    )

    it.effect("the success scenario follows to its outputs", () =>
      Effect.gen(function* () {
        const steps = yield* follow("success", promptId(1))
        const events = Array.getSuccesses(steps)
        assert.isTrue(Array.some(events, (event) => RunEvent.guards.Started(event)))
        assert.isTrue(Array.some(events, (event) => RunEvent.guards.Progress(event)))
        const last = Option.getOrElse(Array.last(events), () => assert.fail("no steps"))
        assert.isTrue(RunEvent.guards.Succeeded(last))
        if (RunEvent.guards.Succeeded(last)) {
          assert.isTrue(
            Array.some(
              imagesOf(last.outputs),
              (image) => image.filename === savedImage && image.subfolder === "" && image.type === "output"
            ),
            `${savedImage} is not among the outputs`
          )
        }
      })
    )

    it.effect("the cached scenario follows to the same outputs", () =>
      Effect.gen(function* () {
        const steps = yield* follow("cached", promptId(2))
        const last = Option.getOrElse(Array.last(steps), () => assert.fail("no steps"))
        assert.isTrue(Result.isSuccess(last) && RunEvent.guards.Succeeded(last.success))
      })
    )

    it.effect("the error scenario follows to the node that raised", () =>
      Effect.gen(function* () {
        const steps = yield* follow("error", promptId(3))
        const failure = Option.getOrElse(
          Array.findFirst(steps, (step) => Result.isFailure(step)),
          () => assert.fail("no failure")
        )
        assert.isTrue(Result.isFailure(failure))
        if (Result.isFailure(failure)) {
          assert.isTrue(Predicate.isTagged(failure.failure, "RunFailed") && failure.failure.nodeType === "RegexReplace")
        }
      })
    )

    it.effect("the interrupt scenario follows to the interrupt", () =>
      Effect.gen(function* () {
        const steps = yield* follow("interrupt", promptId(4))
        const failure = Option.getOrElse(
          Array.findFirst(steps, (step) => Result.isFailure(step)),
          () => assert.fail("no failure")
        )
        assert.isTrue(Result.isFailure(failure) && Predicate.isTagged(failure.failure, "RunInterrupted"))
      })
    )

    it.effect("the queue decodes while one prompt runs and one waits", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const { exchanges } = yield* recording.transcript("interrupt")
        const at = (name: string) =>
          Option.getOrElse(
            Array.findFirst(exchanges, (e) => e.name === name),
            () => assert.fail(`no ${name}`)
          )
        const running = Wire.toQueue(yield* decode(Wire.RawQueue, jsonBody(at("queue while running"))))
        assert.deepStrictEqual(
          Array.map(running.running, (entry) => entry.promptId),
          [promptId(4)]
        )
        assert.deepStrictEqual(
          Array.map(running.pending, (entry) => entry.promptId),
          [promptId(5)]
        )
        const after = Wire.toQueue(yield* decode(Wire.RawQueue, jsonBody(at("queue after the delete"))))
        assert.deepStrictEqual(after.pending, [])
        yield* decode(Wire.PromptAccepted, jsonBody(at(`queue ${promptId(4)}`)))
      })
    )

    it.effect("every rejected prompt decodes as a rejection", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const rejections = Array.filter(recording.http, (e) => String.startsWith("reject ")(e.name))
        assert.isAbove(rejections.length, 0)
        for (const rejection of rejections) {
          assert.strictEqual(rejection.response.status, 400, rejection.name)
          yield* decode(Wire.PromptRejected, jsonBody(rejection))
        }
      })
    )

    it.effect("saved workflows list and save with the units the client expects", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const listed = yield* decode(
          Schema.Array(Wire.RawUserFile),
          jsonBody(exchange(recording, "list workflows (v2)"))
        )
        const entries = Array.getSuccesses(Array.map(listed, (file) => Wire.toWorkflowEntry(file)))
        const paths: ReadonlyArray<string> = Array.map(entries, (entry) => entry.path)
        assert.deepStrictEqual(Array.sort(paths, Order.String), ["aA.json", "fixture.json", "sub/nested.json"])
        // Listings give seconds, writes milliseconds; either way, a date in this century.
        for (const entry of entries) {
          assert.strictEqual(year(entry.modified), 2025, `${entry.path} listed as modified in ${year(entry.modified)}`)
        }
        const info = yield* decode(Wire.RawFileInfo, jsonBody(exchange(recording, "save a workflow")))
        const saved = Wire.savedEntry(info, WorkflowPath.make("fixture.json"))
        assert.strictEqual(year(saved.modified), 2025)
      })
    )

    it.effect("a workflow path reaches ComfyUI as the file it names", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        // ComfyUI decodes a user data path a second time when it holds a `%`.
        const percent = exchange(recording, "save one whose name has a percent escape")
        assert.strictEqual(percent.request.url, "/userdata/workflows%2Fa%2541.json?full_info=true")
        const stored = yield* decode(Schema.Struct({ path: Schema.String }), jsonBody(percent))
        assert.strictEqual(stored.path, "workflows/aA.json")
        // So the client sends a path with a `%` encoded once more.
        assert.strictEqual(Wire.workflowUrl(WorkflowPath.make("a%41.json")), "/userdata/workflows%2Fa%252541.json")
      })
    )

    it.effect("uploads decode", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        for (const name of ["upload an image", "upload it again", "upload into a subfolder"]) {
          yield* decode(Wire.Uploaded, jsonBody(exchange(recording, name)))
        }
      })
    )

    it.effect("the gallery index decodes, and names every template", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const index = yield* decode(Wire.RawGalleryIndex, yield* recording.galleryIndex)
        const entries = Wire.toGalleryEntries(index, {})
        const templates = yield* recording.templates
        assert.strictEqual(templates.length, recording.manifest.templates)
        assert.deepStrictEqual(
          Array.sort(Array.dedupe(Array.map(entries, (entry) => entry.name)), Order.String),
          Array.map(templates, (template) => template.name)
        )
      })
    )

    // The prompt the success scenario queued.
    const successPrompt = Effect.gen(function* () {
      const recording = yield* Recording.Recording
      const transcript = yield* recording.transcript("success")
      return Option.getOrElse(Record.get(transcript.prompts, promptId(1)), () => assert.fail("no success prompt"))
    })

    it.effect("the image ComfyUI saved carries the prompt that made it", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const bytes = yield* recording.image(savedImage)
        const workflow = yield* PngMetadata.workflow(bytes)
        assert.deepStrictEqual(workflow, yield* successPrompt)
      })
    )

    it.effect("the editor's save of the success prompt converts back to it", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const specs = yield* specsOf(recording)
        const saved = yield* EditorWorkflow.decode(jsonBody(exchange(recording, "read a workflow")))
        const api = yield* EditorWorkflow.toApi(saved, specs)
        assert.deepStrictEqual(
          Record.map(api, (node) => ({ class_type: node.class_type, inputs: node.inputs })),
          yield* successPrompt
        )
      })
    )
  })
}
