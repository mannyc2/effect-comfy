/**
 * The library against what a real ComfyUI sent (`Recording.ts`): every
 * answer it reads decodes, every transcript follows to the end it really
 * had, and the files ComfyUI wrote read back.
 */
import { NodeServices } from "@effect/platform-node"
import { assert, describe, layer } from "@effect/vitest"
import {
  Array,
  DateTime,
  Effect,
  Layer,
  Option,
  Order,
  Predicate,
  Record,
  Result,
  Schema,
  SchemaIssue,
  String
} from "effect"
import { RunFailed, RunInterrupted } from "../../src/ComfyError.ts"
import { decodeFrame } from "../../src/ComfyEvents.ts"
import { filesOf, imagesOf, PromptId, RunEvent, SystemStats, WorkflowPath } from "../../src/ComfySchema.ts"
import * as ImageInfo from "../../src/ImageInfo.ts"
import * as Follow from "../../src/internal/follow.ts"
import * as Wire from "../../src/internal/wire.ts"
import { EditorWorkflow, NodeSpec, PngMetadata } from "../../src/workflow/index.ts"
import * as Recording from "./Recording.ts"

const encodeJson = Schema.encodeOption(Schema.fromJsonString(Schema.Unknown))

/** The id of the recorder's prompt `n` (`scripts/fixtures/Scenarios.ts`). */
const promptId = (n: number) => `00000000-0000-4000-8000-${String.padStart(`${n}`, 12, "0")}`

/** The image the success scenario saved first. */
const savedImage = "fixture_00001_.png"

// The messages the client reads, and the ones it has decided to skip.
const read = [
  "status",
  "execution_start",
  "execution_cached",
  "executing",
  "progress",
  "progress_state",
  "executed",
  "execution_success",
  "execution_error",
  "execution_interrupted"
]
const skipped = [
  // The server's answer to the client's own feature flags.
  "feature_flags"
]

const exchange = (exchanges: ReadonlyArray<Recording.Exchange>, name: string) =>
  Option.getOrElse(
    Array.findFirst(exchanges, (e) => e.name === name),
    () => assert.fail(`no exchange ${name}`)
  )

const jsonBody = (e: Recording.Exchange): unknown =>
  Recording.Body.guards.Json(e.response.body) ? e.response.body.value : assert.fail(`${e.name} has no JSON body`)

const decode = <A>(schema: Schema.Decoder<A>, value: unknown) => Schema.decodeUnknownEffect(schema)(value)

// A recorded `GET /api/jobs` answer, as the client reads it.
const jobsPage = (exchanges: ReadonlyArray<Recording.Exchange>, name: string) =>
  Effect.map(decode(Wire.RawJobsListResponse, jsonBody(exchange(exchanges, name))), (raw) => Wire.toJobsPage(raw, true))

const specsOf = (recording: Recording.Recording["Service"]) =>
  Effect.flatMap(recording.objectInfo, (objectInfo) =>
    Effect.map(decode(NodeSpec.ObjectInfo, objectInfo), (decoded) => NodeSpec.fromObjectInfo(decoded))
  )

// Follows a scenario's first prompt through its messages, as a stream
// would, and ends it from the history when the last message says to.
const follow = Effect.fnUntraced(function* (scenario: string, id: string) {
  const recording = yield* Recording.Recording
  const transcript = yield* recording.transcript(scenario)
  const events = Array.getSomes(
    Array.map(transcript.frames, (frame) =>
      "binary" in frame ? Option.none() : Option.flatMap(encodeJson(frame), (text) => decodeFrame(text))
    )
  )
  const followed: Follow.Followed = { promptId: PromptId.make(id), previews: true, own: true }
  const finished = Effect.gen(function* () {
    const answer = Option.getOrElse(
      Array.findFirst(recording.http, (e) => e.request.url === `/history/${id}`),
      () => assert.fail(`no history of ${id}`)
    )
    const history = yield* decode(Wire.RawHistory, jsonBody(answer))
    return Follow.finish(
      Option.getOrElse(Wire.historyEntry(history, id), () => assert.fail(`${id} is not in its history`))
    )
  })
  const last = events.length - 1
  const steps = yield* Effect.forEach(events, (event, i) =>
    Follow.Reaction.$match(Follow.react(followed, event), {
      Emit: ({ step }) => Effect.succeedSome(step),
      Skip: () => Effect.succeedNone,
      Check: () => (i === last ? Effect.asSome(finished) : Effect.succeedNone)
    })
  )
  return Array.getSomes(steps)
})

// The year a file was last changed, 0 when the server did not say.
const year = (modified: DateTime.Utc | undefined) =>
  modified === undefined ? 0 : DateTime.getPartUtc(modified, "year")

describe("Recordings", () => {
  layer(NodeServices.layer)((it) => {
    it.effect("cover every folder under test/fixtures/comfyui", () =>
      Effect.gen(function* () {
        const versions = yield* Recording.versions
        const assetVersions = yield* Recording.assetVersions
        const folders = yield* Recording.folders
        assert.deepStrictEqual(versions, Recording.recorded)
        assert.deepStrictEqual(assetVersions, Recording.recordedAssets)
        assert.deepStrictEqual(folders, Array.sort([...Recording.recorded, ...Recording.recordedAssets], Order.String))
      })
    )
  })
})

/**
 * What the client reads an answer with (`ComfyHandlers.ts` and `internal/`):
 * the request it makes and the status, and whether the answer is a record
 * keyed by name or id.
 */
interface Reader {
  readonly request: string
  readonly status: number
  readonly schema: Schema.Decoder<unknown>
  readonly keyed: boolean
}

const readers: ReadonlyArray<Reader> = [
  { request: "GET /system_stats", status: 200, schema: SystemStats, keyed: false },
  { request: "GET /object_info", status: 200, schema: NodeSpec.ObjectInfo, keyed: true },
  { request: "GET /templates/index.json", status: 200, schema: Wire.RawGalleryIndex, keyed: false },
  { request: "GET /api/workflow_templates", status: 200, schema: Wire.RawCustomTemplates, keyed: true },
  { request: "GET /queue", status: 200, schema: Wire.RawQueue, keyed: false },
  { request: "GET /history", status: 200, schema: Wire.RawHistory, keyed: true },
  { request: "POST /prompt", status: 200, schema: Wire.PromptAccepted, keyed: false },
  { request: "POST /prompt", status: 400, schema: Wire.PromptRejected, keyed: false },
  { request: "POST /userdata/", status: 200, schema: Wire.RawFileInfo, keyed: false },
  { request: "GET /v2/userdata", status: 200, schema: Schema.Array(Wire.RawUserFile), keyed: false },
  { request: "POST /upload/image", status: 200, schema: Wire.Uploaded, keyed: false },
  { request: "POST /upload/mask", status: 200, schema: Wire.Uploaded, keyed: false },
  // Before `GET /api/jobs`, which a job's own URL starts with too.
  { request: "GET /api/jobs/", status: 200, schema: Wire.RawJobDetailResponse, keyed: false },
  { request: "GET /api/jobs", status: 200, schema: Wire.RawJobsListResponse, keyed: false }
]

const readerOf = (request: string, status: number): Option.Option<Reader> =>
  Array.findFirst(readers, (reader) => reader.status === status && String.startsWith(request, reader.request))

// A key a schema leaves unread, told apart from every other issue.
const unreadKey = "unread key"
const byKind = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => (Predicate.isTagged(issue, "UnexpectedKey") ? unreadKey : "other")
})

const isId = (key: string) => /^\d+$/.test(key) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-/.test(key)

// A path, with each key named for what it is when it is a name or an id.
const showPath = (path: ReadonlyArray<PropertyKey | { readonly key: PropertyKey }>, keyed: boolean) =>
  Array.join(
    Array.map(path, (segment, i) => {
      const key = Predicate.hasProperty(segment, "key") ? segment.key : segment
      if (Predicate.isNumber(key)) {
        return "[]"
      }
      const text = Predicate.isString(key) ? key : key.toString()
      return i === 0 && keyed ? "{key}" : isId(text) ? "{id}" : text
    }),
    "."
  )

/** The keys of an answer that the client's schema for it leaves unread. */
const unread = (reader: Reader, value: unknown): ReadonlyArray<string> =>
  Result.match(Schema.decodeUnknownResult(reader.schema)(value, { errors: "all", onExcessProperty: "error" }), {
    onSuccess: () => [],
    onFailure: (error) =>
      Array.filterMap(byKind(error.issue).issues, ({ message, path }) =>
        message === unreadKey
          ? Result.succeed(`${reader.request}: ${showPath(path ?? [], reader.keyed)}`)
          : Result.failVoid
      )
  })

for (const version of Recording.recorded) {
  layer(Recording.layer(version).pipe(Layer.provideMerge(NodeServices.layer)))(`ComfyUI ${version}`, (it) => {
    it.effect("lists the keys ComfyUI sends that the client does not read", ({ expect }) =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const transcripts = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
          recording.transcript(scenario)
        )
        const answers = [
          ["GET /system_stats", 200, recording.systemStats] as const,
          ["GET /object_info", 200, yield* recording.objectInfo] as const,
          ["GET /templates/index.json", 200, yield* recording.galleryIndex] as const,
          ...Array.filterMap(
            [...recording.http, ...Array.flatMap(transcripts, (transcript) => transcript.exchanges)],
            (e) =>
              Recording.Body.guards.Json(e.response.body)
                ? Result.succeed([
                    `${e.request.method} ${Array.headNonEmpty(String.split(e.request.url, "?"))}`,
                    e.response.status,
                    e.response.body.value
                  ] as const)
                : Result.failVoid
          )
        ]
        const lines = Array.sort(
          Array.dedupe(
            Array.flatMap(answers, ([request, status, value]) =>
              Option.match(readerOf(request, status), { onNone: () => [], onSome: (reader) => unread(reader, value) })
            )
          ),
          Order.String
        )
        const report = Array.join(
          [`ComfyUI ${version}: ${lines.length} keys the client does not read`, "", ...lines, ""],
          "\n"
        )
        yield* Effect.promise(() => expect(report).toMatchFileSnapshot(`./__snapshots__/unread-${version}.txt`))
      })
    )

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
        const messages = yield* Effect.forEach(recording.manifest.scenarios, (scenario) =>
          Effect.map(recording.transcript(scenario), ({ frames }) =>
            Array.filterMap(frames, (frame) =>
              "binary" in frame || Array.contains(skipped, frame.type)
                ? Result.failVoid
                : Result.succeed([scenario, frame] as const)
            )
          )
        )
        for (const [scenario, frame] of Array.flatten(messages)) {
          assert.isTrue(
            Array.contains(read, frame.type),
            `${scenario}: a ${frame.type} message the client does not know`
          )
          assert.isTrue(
            Option.isSome(Option.flatMap(encodeJson(frame), (text) => decodeFrame(text))),
            `${scenario}: a ${frame.type} message the client cannot decode`
          )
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
        assert(RunEvent.guards.Succeeded(last), "the last step is not Succeeded")
        assert.isTrue(
          Array.some(
            imagesOf(last.outputs),
            (image) => image.filename === savedImage && image.subfolder === "" && image.type === "output"
          ),
          `${savedImage} is not among the outputs`
        )
        // The recorded images are the only files, as SaveImage reports them.
        assert.deepStrictEqual(filesOf(last.outputs), imagesOf(last.outputs))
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
        const failure = Option.getOrElse(Array.head(Array.getFailures(steps)), () => assert.fail("no failure"))
        assert.instanceOf(failure, RunFailed)
        assert.strictEqual(failure.nodeType, "RegexReplace")
      })
    )

    it.effect("the interrupt scenario follows to the interrupt", () =>
      Effect.gen(function* () {
        const steps = yield* follow("interrupt", promptId(4))
        const failure = Option.getOrElse(Array.head(Array.getFailures(steps)), () => assert.fail("no failure"))
        assert.instanceOf(failure, RunInterrupted)
      })
    )

    it.effect("the queue decodes while one prompt runs and one waits", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const { exchanges } = yield* recording.transcript("interrupt")
        const running = Wire.toQueue(yield* decode(Wire.RawQueue, jsonBody(exchange(exchanges, "queue while running"))))
        assert.deepStrictEqual(
          Array.map(running.running, (entry) => entry.promptId),
          [promptId(4)]
        )
        assert.deepStrictEqual(
          Array.map(running.pending, (entry) => entry.promptId),
          [promptId(5)]
        )
        const after = Wire.toQueue(
          yield* decode(Wire.RawQueue, jsonBody(exchange(exchanges, "queue after the delete")))
        )
        assert.deepStrictEqual(after.pending, [])
        yield* decode(Wire.PromptAccepted, jsonBody(exchange(exchanges, `queue ${promptId(4)}`)))
      })
    )

    it.effect("every rejected prompt decodes as a rejection", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const rejections = Array.filter(recording.http, (e) => String.startsWith(e.name, "reject "))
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
          jsonBody(exchange(recording.http, "list workflows (v2)"))
        )
        const entries = Array.getSuccesses(Array.map(listed, (file) => Wire.toWorkflowEntry(file)))
        const paths: ReadonlyArray<string> = Array.map(entries, (entry) => entry.path)
        assert.deepStrictEqual(Array.sort(paths, Order.String), ["aA.json", "fixture.json", "sub/nested.json"])
        // Listings give seconds, writes milliseconds; either way, a date in this century.
        for (const entry of entries) {
          assert.strictEqual(year(entry.modified), 2025, `${entry.path} listed as modified in ${year(entry.modified)}`)
        }
        const info = yield* decode(Wire.RawFileInfo, jsonBody(exchange(recording.http, "save a workflow")))
        const saved = Wire.savedEntry(info, WorkflowPath.make("fixture.json"))
        assert.strictEqual(year(saved.modified), 2025)
      })
    )

    it.effect("a workflow path reaches ComfyUI as the file it names", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        // ComfyUI decodes a user data path a second time when it holds a `%`.
        const percent = exchange(recording.http, "save one whose name has a percent escape")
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
        yield* Effect.forEach(["upload an image", "upload it again", "upload into a subfolder"], (name) =>
          decode(Wire.Uploaded, jsonBody(exchange(recording.http, name)))
        )
      })
    )

    if (Recording.hasJobs(version)) {
      it.effect("jobs decode: each filter, sort and page ComfyUI applied, and each job", () =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const listed = (name: string) =>
            Effect.map(jobsPage(recording.http, name), ({ jobs }) =>
              Array.map(jobs, (job) => `${job.id} ${job.status}`)
            )
          const success = promptId(1)
          const cached = promptId(2)
          const failed = promptId(3)
          const cancelled = promptId(4)
          assert.deepStrictEqual(yield* listed("jobs"), [
            `${cancelled} cancelled`,
            `${failed} failed`,
            `${cached} completed`,
            `${success} completed`
          ])
          const all = yield* jobsPage(recording.http, "jobs")
          assert.deepStrictEqual(all.pagination, { offset: 0, total: 4, hasMore: false })
          // Each job's number in the queue, and when it was queued, as the
          // recorder fixes every time (`scripts/fixtures/Session.ts`).
          const queued = 1_764_000_000_000
          assert.deepStrictEqual(
            Array.map(all.jobs, (job) => [job.priority, job.createTime]),
            [
              [3, queued],
              [2, queued],
              [1, queued],
              [0, queued]
            ]
          )
          const second = yield* jobsPage(recording.http, "jobs, two after the first")
          assert.deepStrictEqual(
            Array.map(second.jobs, (job) => job.id),
            [failed, cached]
          )
          assert.deepStrictEqual(second.pagination, { offset: 1, limit: 2, total: 4, hasMore: true })
          assert.deepStrictEqual(yield* listed("jobs, oldest first"), Array.reverse(yield* listed("jobs")))
          assert.deepStrictEqual(yield* listed("failed and cancelled jobs"), [
            `${cancelled} cancelled`,
            `${failed} failed`
          ])
          assert.deepStrictEqual(yield* listed("completed jobs, shortest first"), [
            `${cached} completed`,
            `${success} completed`
          ])
          assert.deepStrictEqual(yield* listed("jobs of the saved workflow"), [
            `${cached} completed`,
            `${success} completed`
          ])
          assert.deepStrictEqual(yield* listed("jobs of an unknown workflow"), [])
          // A negative offset counts from the start.
          const negative = yield* jobsPage(recording.http, "jobs from a negative offset")
          assert.deepStrictEqual(negative.pagination, { offset: 0, limit: 1, total: 4, hasMore: true })

          const detail = (name: string) =>
            Effect.map(decode(Wire.RawJobDetailResponse, jsonBody(exchange(recording.http, name))), (raw) =>
              Wire.toJobDetail(raw, true)
            )
          const done = yield* detail("the success job")
          assert.strictEqual(done.outputsCount, 4)
          assert.strictEqual(done.previewOutput?.filename, savedImage)
          assert.isDefined(done.workflow)
          assert.isDefined(done.executionStatus)
          const error = (yield* detail("the failed job")).executionError
          assert.strictEqual(error?.nodeType, "RegexReplace")
          assert.isDefined(error?.traceback)
          assert.strictEqual((yield* detail("the cancelled job")).status, "cancelled")

          // While the interrupted prompt ran and the deleted one waited.
          const { exchanges } = yield* recording.transcript("interrupt")
          const running = yield* jobsPage(exchanges, "jobs while running")
          assert.deepStrictEqual(
            Array.map(Array.take(running.jobs, 2), (job) => [`${job.id} ${job.status}`, job.priority, job.createTime]),
            [
              [`${promptId(5)} pending`, 4, queued],
              [`${cancelled} in_progress`, 3, queued]
            ]
          )
          for (const [name, status] of [
            ["the running job", "in_progress"],
            ["the pending job", "pending"]
          ] as const) {
            const job = Wire.toJobDetail(
              yield* decode(Wire.RawJobDetailResponse, jsonBody(exchange(exchanges, name))),
              true
            )
            assert.strictEqual(job.status, status, name)
          }
        })
      )

      it.effect("masks upload, and decode", () =>
        Effect.gen(function* () {
          const recording = yield* Recording.Recording
          const uploaded = (name: string) => decode(Wire.Uploaded, jsonBody(exchange(recording.http, name)))
          assert.deepStrictEqual(yield* uploaded("upload a mask"), {
            filename: "fixture-mask.png",
            subfolder: "clipspace",
            type: "input"
          })
          // What ComfyUI stored is the original with the mask's alpha, not the
          // mask, so the same mask again is another file.
          assert.strictEqual((yield* uploaded("upload the mask again")).filename, "fixture-mask (1).png")
          // An original ComfyUI does not find, or of a type it does not have,
          // writes nothing, and still answers 200.
          assert.strictEqual((yield* uploaded("a mask whose original is not there")).filename, "orphan-mask.png")
          assert.strictEqual(exchange(recording.http, "the mask whose original is not there").response.status, 404)
          assert.strictEqual((yield* uploaded("a mask whose original has an unknown type")).filename, "bad-mask.png")
          // One that `original_ref` does not name at all raises.
          assert.strictEqual(exchange(recording.http, "a mask without original_ref").response.status, 500)
        })
      )
    }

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

    it.effect("the image ComfyUI saved has the size its EmptyImage made", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const size = Schema.Struct({ width: Schema.Int, height: Schema.Int })
        const made = yield* decode(Schema.Struct({ "1": Schema.Struct({ inputs: size }) }), yield* successPrompt)
        const info = yield* ImageInfo.fromBytes(yield* recording.image(savedImage))
        assert.deepStrictEqual(info, { format: "png", ...made["1"].inputs, orientation: 1 })
      })
    )

    it.effect("the editor's save of the success prompt converts back to it", () =>
      Effect.gen(function* () {
        const recording = yield* Recording.Recording
        const specs = yield* specsOf(recording)
        const saved = yield* EditorWorkflow.decode(jsonBody(exchange(recording.http, "read a workflow")))
        const api = yield* EditorWorkflow.toApi(saved, specs)
        assert.deepStrictEqual(
          Record.map(api, (node) => ({ class_type: node.class_type, inputs: node.inputs })),
          yield* successPrompt
        )
      })
    )
  })
}
