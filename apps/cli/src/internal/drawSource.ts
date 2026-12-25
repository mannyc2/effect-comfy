/**
 * The workflow `comfy draw` is asked for: in a file, on stdin, saved in
 * ComfyUI, or in a job that ComfyUI ran.
 */
import { Array, Data, Effect, FileSystem, Option, Path, Record, Result, Schema, Stdio, Stream, String } from "effect"
import { type ComfyClient, type ComfyError, ComfySchema } from "effect-comfy"
import { WorkflowView } from "effect-comfy/draw"
import { ApiWorkflow, EditorWorkflow, type NodeSpec, PngMetadata } from "effect-comfy/workflow"
import { about, safe, Unusable } from "./unusable.ts"
import { decodeWorkflowPath, stripPrefix } from "./workflows.ts"

type Client = ComfyClient.ComfyClient["Service"]

/** Where a workflow is. The last two are on the ComfyUI that the command calls. */
export type Place = Data.TaggedEnum<{
  File: { readonly file: string }
  Stdin: {}
  Gallery: { readonly name: string }
  Saved: { readonly path: string }
  Job: { readonly job: string }
}>

export const Place = Data.taggedEnum<Place>()

/** A workflow, as it was found. */
export interface Source {
  /** As it was given, for what is said about it. */
  readonly given: string
  /** What its image is called, without an extension. */
  readonly name: string
  /** What it is called in the picture, when it has a name of its own. */
  readonly title: Option.Option<string>
  /** In the editor's format or the API format. */
  readonly workflow: unknown
  /** The picture it was in, when that is what it made. */
  readonly picture: Option.Option<WorkflowView.Picture>
  /** What ComfyUI ran, when that is known. */
  readonly ran: Option.Option<ApiWorkflow.Nodes>
  /** For one of ComfyUI's: what each node gave when it ran, as far as it did. */
  readonly outputs: Option.Option<ComfySchema.Outputs>
  /** For a job that failed, the id ComfyUI has for the node it stopped at. */
  readonly failed: Option.Option<string>
}

/** Reads `-`, `saved:<path>`, `job:<id>`, `job:last`, `gallery:<name>` or the name of a file. */
export const placeOf = (reference: string): Place =>
  Option.firstSomeOf([
    reference === "-" ? Option.some(Place.Stdin()) : Option.none(),
    Option.map(stripPrefix("gallery:")(reference), (name) => Place.Gallery({ name })),
    Option.map(stripPrefix("saved:")(reference), (path) => Place.Saved({ path })),
    Option.map(stripPrefix("job:")(reference), (job) => Place.Job({ job }))
  ]).pipe(Option.getOrElse(() => Place.File({ file: reference })))

export const decodeJson = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Unknown))
const decodeNodes = Schema.decodeUnknownEffect(ApiWorkflow.Nodes)

/** What ComfyUI ran to make a picture, which it writes in the PNGs that it saves. */
export const ranIn = (bytes: Uint8Array): Effect.Effect<Option.Option<ApiWorkflow.Nodes>> =>
  PngMetadata.text(bytes, "prompt").pipe(
    Effect.flatMap((text) => Effect.fromOption(text)),
    Effect.flatMap((text) => decodeJson(text)),
    Effect.flatMap((prompt) => decodeNodes(prompt)),
    Effect.option
  )

// JSON, or a PNG with the workflow in it: the graph as it was in the editor or,
// without that, what ComfyUI ran. An image that ComfyUI saved has both, and
// shows what the workflow made. One with the graph alone is a drawing of it.
const readBytes = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const picture = WorkflowView.picture(bytes)
  if (Option.isNone(picture)) {
    return { workflow: yield* decodeJson(new TextDecoder().decode(bytes)), picture, ran: Option.none() }
  }
  if (picture.value.mime !== "image/png") {
    return yield* new PngMetadata.InvalidPng({
      message: "This picture is not a PNG, the only kind of picture that a workflow is read from"
    })
  }
  return {
    workflow: yield* Option.match(yield* PngMetadata.text(bytes, "workflow"), {
      onNone: () => PngMetadata.workflow(bytes),
      onSome: (graph) => decodeJson(graph)
    }),
    picture: Option.isSome(yield* PngMetadata.text(bytes, "prompt")) ? picture : Option.none(),
    ran: yield* ranIn(bytes)
  }
})

const readFile = Effect.fnUntraced(function* (file: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const { picture, ran, workflow } = yield* about(file)(Effect.flatMap(fs.readFile(file), (bytes) => readBytes(bytes)))
  const name = path.basename(file, path.extname(file))
  return {
    given: file,
    name,
    title: Option.some(name),
    workflow,
    picture,
    ran,
    outputs: Option.none(),
    failed: Option.none()
  } satisfies Source
})

const readStdin = Effect.gen(function* () {
  const stdio = yield* Stdio.Stdio
  const { picture, ran, workflow } = yield* about("stdin")(
    Effect.flatMap(Stream.mkUint8Array(stdio.stdin), (bytes) => readBytes(bytes))
  )
  return {
    given: "stdin",
    name: "stdin",
    title: Option.none(),
    workflow,
    picture,
    ran,
    outputs: Option.none(),
    failed: Option.none()
  } satisfies Source
})

// The client has no call that gives a workflow of the gallery.
const readGallery = (name: string) =>
  new Unusable({
    given: `gallery:${name}`,
    reason: "Workflows of the gallery cannot be drawn from there. Save it in ComfyUI, and give saved:<path>"
  })

const readSaved = Effect.fnUntraced(function* (comfy: Client, saved: string) {
  const path = yield* Path.Path
  const given = `saved:${saved}`
  const workflow = yield* comfy("GetWorkflow", { path: yield* about(given)(decodeWorkflowPath(saved)) })
  const name = path.basename(saved, path.extname(saved))
  return {
    given,
    name,
    title: Option.some(name),
    workflow,
    picture: Option.none(),
    ran: Option.none(),
    outputs: Option.some({}),
    failed: Option.none()
  } satisfies Source
})

// What `POST /prompt` was sent: the graph as it was in the editor, when the
// editor or another client that knows it sent it, and what ComfyUI ran.
const decodeGraph = Schema.decodeUnknownOption(
  Schema.Struct({
    extra_data: Schema.Struct({
      extra_pnginfo: Schema.Struct({ workflow: Schema.Record(Schema.String, Schema.Unknown) })
    })
  })
)
const decodePrompt = Schema.decodeUnknownOption(Schema.Struct({ prompt: Schema.Record(Schema.String, Schema.Unknown) }))

const newestJob = Effect.fnUntraced(function* (comfy: Client) {
  const { jobs } = yield* comfy("ListJobs", { status: ["completed", "failed", "cancelled"], limit: 1 })
  return yield* Option.match(Array.head(jobs), {
    onNone: () => new Unusable({ given: "job:last", reason: "ComfyUI has run no job that it still has" }),
    onSome: ({ id }) => Effect.succeed(id)
  })
})

const readJob = Effect.fnUntraced(function* (comfy: Client, job: string) {
  const promptId = job === "last" ? yield* newestJob(comfy) : ComfySchema.PromptId.make(job)
  const { executionError, outputs = {}, workflow: queued } = yield* comfy("GetJob", { promptId })
  const workflow = Option.orElse(
    Option.map(decodeGraph(queued), ({ extra_data }): unknown => extra_data.extra_pnginfo.workflow),
    () => Option.map(decodePrompt(queued), ({ prompt }): unknown => prompt)
  )
  if (Option.isNone(workflow)) {
    return yield* new Unusable({ given: `job:${job}`, reason: "ComfyUI does not say what workflow it ran" })
  }
  return {
    given: `job:${job}`,
    name: `job-${String.takeLeft(promptId, 8)}`,
    title: Option.none(),
    workflow: workflow.value,
    picture: Option.none(),
    ran: yield* Effect.option(
      Effect.flatMap(Effect.fromOption(decodePrompt(queued)), ({ prompt }) => decodeNodes(prompt))
    ),
    outputs: Option.some(outputs),
    failed: Option.map(Option.fromUndefinedOr(executionError), ({ nodeId }) => nodeId)
  } satisfies Source
})

/** Whether the workflow is on the ComfyUI that the command calls, and so are the files it names. */
export const isServed = (place: Place): boolean => Place.$is("Saved")(place) || Place.$is("Job")(place)

/** The workflow at a place, asking `client` for it when it is one of ComfyUI's. */
export const read = <E, R>(
  place: Place,
  client: Effect.Effect<Client, E, R>
): Effect.Effect<
  Source,
  Unusable | ComfyError.ComfyRequestError | ComfyError.WorkflowNotFound | ComfyError.PromptNotFound | E,
  FileSystem.FileSystem | Path.Path | Stdio.Stdio | R
> =>
  Place.$match(place, {
    File: ({ file }) => readFile(file),
    Stdin: () => readStdin,
    Gallery: ({ name }) => readGallery(name),
    Saved: ({ path }) => Effect.flatMap(client, (comfy) => readSaved(comfy, path)),
    Job: ({ job }) => Effect.flatMap(client, (comfy) => readJob(comfy, job))
  })

/** What to do about a class whose definition was not found. */
export const remedy = "Start a ComfyUI that has them, set COMFYUI_URL to it, or pass --object-info."

/**
 * A workflow, by the format it is in. The API format does not say where its
 * nodes are or what they look like, so it is laid out anew, which takes the
 * definition of every one of them.
 */
export type Read = Data.TaggedEnum<{
  Editor: { readonly workflow: EditorWorkflow.EditorWorkflow }
  Api: { readonly workflow: ApiWorkflow.Nodes }
}>

const Read = Data.taggedEnum<Read>()

export const decode = ({ given, workflow }: Source): Effect.Effect<Read, Unusable> =>
  EditorWorkflow.isEditorFormat(workflow)
    ? about(given)(Effect.map(EditorWorkflow.decode(workflow), (editor) => Read.Editor({ workflow: editor })))
    : about(given)(Effect.map(decodeNodes(workflow), (nodes) => Read.Api({ workflow: nodes })))

/** The classes of its nodes. */
export const classTypes = (graph: Read): ReadonlyArray<string> =>
  Read.$match(graph, {
    Editor: ({ workflow }) => EditorWorkflow.classTypes(workflow),
    Api: ({ workflow }) => Array.dedupe(Array.map(Record.values(workflow), (node) => node.class_type))
  })

/** A workflow in the editor's format, and what the one it is of has that the editor has no place for. */
export interface Laid {
  readonly editor: EditorWorkflow.EditorWorkflow
  readonly lost: ReadonlyArray<EditorWorkflow.Problem>
}

// What ComfyUI runs can have what the editor has no place for, such as a value
// where a node takes a link, which a widget of a subgraph can give it. The
// editor leaves that out when it opens such a workflow, and so does a picture.
// A text that the editor would rewrite before it runs it does have a place, and
// what it makes anew at each run, as it does a view of a 3D scene, is no loss.
const layOut = Effect.fnUntraced(function* (
  workflow: ApiWorkflow.Nodes,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.fn.Return<Laid, EditorWorkflow.ConversionFailed> {
  const whole = yield* Effect.result(EditorWorkflow.fromApi(workflow, specs, { nodeIds: "keep" }))
  if (Result.isSuccess(whole)) {
    return { editor: whole.success, lost: [] }
  }
  return {
    editor: yield* EditorWorkflow.fromApi(workflow, specs, { nodeIds: "keep", unplaceable: "drop" }),
    lost: Array.filter(whole.failure.problems, (problem) => !EditorWorkflow.Problem.guards.QueueTimeValue(problem))
  }
})

/** The workflow in the editor's format, whose nodes keep the ids that a job's results have for them. */
export const toEditor = (
  { given }: Source,
  graph: Read,
  specs: Readonly<Record<string, NodeSpec.NodeSpec>>
): Effect.Effect<Laid, Unusable> =>
  Read.$match(graph, {
    Editor: ({ workflow }) => Effect.succeed({ editor: workflow, lost: [] }),
    Api: ({ workflow }) => {
      const missing = Array.filter(classTypes(graph), (name) => !Record.has(specs, name))
      return Array.isReadonlyArrayNonEmpty(missing)
        ? new Unusable({
            given,
            reason: `This is in the API format, which takes the definition of every node to draw. Missing: ${Array.join(
              Array.map(missing, (name) => safe(name)),
              ", "
            )}. ${remedy}`
          })
        : about(given)(layOut(workflow, specs))
    }
  })
