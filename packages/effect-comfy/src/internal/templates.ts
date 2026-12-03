/**
 * Loading templates and running them.
 *
 * A template is checked against the node classes it uses, fetched one class
 * at a time from `GET /object_info/{class}`. A class is kept for a minute, and
 * not past a reconnect, since a restarted server may have other custom nodes.
 * A class's choices list files, such as models and input images, which change
 * while the server runs: a check that finds a choice or a class the kept
 * classes lack fetches them again and checks once more.
 */
import { Array, Cache, Context, Duration, Effect, Exit, Layer, Option, Record, Stream, SynchronizedRef } from "effect"
import type { Rpc } from "effect/rpc"
import { ComfyConnection } from "../ComfyConnection.ts"
import type * as ComfyRpcs from "../ComfyRpcs.ts"
import { TemplateSource } from "../ComfySchema.ts"
import type { ComfyRequestError, WorkflowNotFound } from "../ComfyError.ts"
import { ObjectInfo } from "../workflow/NodeSpec.ts"
import * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import * as Template from "../workflow/Template.ts"
import { Files } from "./files.ts"
import { ComfyHttp, pathPart } from "./http.ts"
import { Prompts } from "./prompts.ts"
import * as Wire from "./wire.ts"

/** Why a template could not be loaded. */
export type LoadError =
  | Template.TemplateInvalid
  | EditorWorkflow.ConversionFailed
  | WorkflowNotFound
  | ComfyRequestError

/** Templates against this server's node classes. */
export class Templates extends Context.Service<
  Templates,
  {
    /**
     * A workflow in the editor's format is converted, and carries its own
     * settings, used when the call gives none. `options` say what a run will
     * replace, such as the inputs it uploads files for.
     */
    readonly load: (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ) => Effect.Effect<Template.Template, LoadError>
    readonly run: (
      payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>
    ) => Stream.Stream<Rpc.SuccessChunk<typeof ComfyRpcs.RunTemplate>, Rpc.ErrorExit<typeof ComfyRpcs.RunTemplate>>
  }
>()("effect-comfy/internal/Templates") {}

// How many node classes are fetched, or files uploaded, at once.
const CONCURRENCY = 8

// More node classes than any server has, so the cache never evicts in use.
const SPEC_CAPACITY = 4096

// How long a node class is kept, so that a template loaded again soon after
// lists the same models and images without asking the server.
const SPEC_TIME_TO_LIVE = Duration.minutes(1)

// The problems a newer copy of the classes may not have: a model downloaded or
// an image uploaded since the classes were fetched.
const mayBeNew = Template.Problem.isAnyOf(["UnknownChoice", "UnknownNodeClass"])

/** Needs the connection, for the server's node classes, and the services a run uses. */
export const layer: Layer.Layer<Templates, never, ComfyConnection | ComfyHttp | Files | Prompts> = Layer.effect(
  Templates,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson } = yield* ComfyHttp
    const files = yield* Files
    const prompts = yield* Prompts
    // Read once, when the layer is built: `load` provides this value to
    // `toApi`, so providing `VirtualNodes` around a later call changes nothing.
    const virtualNodes = yield* EditorWorkflow.VirtualNodes

    // A class the server does not have is absent, not an error: the template
    // check reports it with the rest. Failures are not kept.
    const specCache = yield* Cache.makeWith(
      (classType: string) =>
        Effect.map(getJson(`/object_info/${pathPart(classType)}`, ObjectInfo), (info) =>
          Option.map(Record.get(info, classType), (definition) => NodeSpec.fromDefinition(classType, definition))
        ),
      {
        capacity: SPEC_CAPACITY,
        timeToLive: (exit) => (Exit.isSuccess(exit) ? SPEC_TIME_TO_LIVE : Duration.zero)
      }
    )
    // The connection count the cache was filled under. Updated with the
    // invalidation, so no lookup reads the cache while it is being emptied.
    const cachedAt = yield* SynchronizedRef.make(0)

    // How `specsFor` reads one class: as kept, or fetched again.
    type Read = (classType: string) => Effect.Effect<Option.Option<NodeSpec.NodeSpec>, ComfyRequestError>

    const specsFor = Effect.fn("Templates.specsFor")(function* (classTypes: ReadonlyArray<string>, read: Read) {
      // A reconnect may mean a restarted server with other nodes or models.
      const connects = yield* connection.connects
      yield* SynchronizedRef.updateEffect(cachedAt, (filledAt) =>
        filledAt === connects ? Effect.succeed(filledAt) : Effect.as(Cache.invalidateAll(specCache), connects)
      )
      const specs = yield* Effect.all(
        Record.fromIterableWith(classTypes, (classType) => [classType, read(classType)]),
        { concurrency: CONCURRENCY }
      )
      return Record.getSomes(specs)
    })

    // Checks with the kept classes, then once more with classes fetched again
    // when the kept ones lack a choice or a class.
    const checked = <A>(check: (read: Read) => Effect.Effect<A, LoadError>): Effect.Effect<A, LoadError> =>
      Effect.catchTag(
        check((classType) => Cache.get(specCache, classType)),
        "TemplateInvalid",
        (invalid) =>
          Array.some(invalid.problems, (problem) => mayBeNew(problem))
            ? check((classType) => Cache.refresh(specCache, classType))
            : Effect.fail(invalid)
      )

    const fetchSource = (source: TemplateSource) =>
      TemplateSource.match(source, {
        Inline: ({ workflow }) => Effect.succeed(workflow),
        Saved: ({ path }) => files.readWorkflow(path, Wire.AnyWorkflow),
        Gallery: ({ module, name }) => files.readGallery(name, module)
      })

    const make = Effect.fnUntraced(function* (
      workflow: typeof Wire.AnyWorkflow.Type,
      settings: Template.Settings | undefined,
      options: Template.MakeOptions | undefined,
      read: Read
    ): Effect.fn.Return<Template.Template, LoadError> {
      if (!EditorWorkflow.isEditorFormat(workflow)) {
        return yield* Template.make(workflow, yield* specsFor(Template.classTypes(workflow), read), settings, options)
      }
      const editor = yield* EditorWorkflow.decode(workflow)
      const specs = yield* specsFor(EditorWorkflow.classTypes(editor), read)
      const converted = yield* EditorWorkflow.toApi(editor, specs).pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, virtualNodes)
      )
      const own = settings ?? Option.getOrUndefined(yield* EditorWorkflow.settings(editor))
      return yield* Template.make(converted, specs, own, options)
    })

    const load = Effect.fn("Templates.load")(function* (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ): Effect.fn.Return<Template.Template, LoadError> {
      const workflow = yield* fetchSource(source)
      return yield* checked((read) => make(workflow, settings, options, read))
    })

    const run = (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const uploads = payload.uploads ?? {}
          const params = payload.params ?? {}
          const source = yield* fetchSource(payload.source)
          const { template, outputs } = yield* checked(
            Effect.fnUntraced(function* (read: Read) {
              // An input given a file need not hold one the server has: the
              // workflow may come from a server that had another image.
              const made = yield* make(source, payload.settings, { uploading: Record.keys(uploads) }, read)
              const nodes =
                payload.outputs === undefined ? undefined : yield* Template.outputNodes(made, payload.outputs)
              // Check every value before any file reaches the server, with the
              // given file names standing in for the names the server will choose,
              // and seeds drawn as the run will draw them.
              yield* Template.apply(made, params, {
                randomizeSeeds: payload.randomizeSeeds,
                uploaded: Record.map(uploads, (upload) => upload.filename)
              })
              return { template: made, outputs: nodes }
            })
          )
          // Made only when the workflow is queued: a retry whose prompt
          // ComfyUI already has uploads nothing again.
          const workflow = Effect.gen(function* () {
            const uploaded = yield* Effect.all(
              Record.map(uploads, (upload) =>
                Effect.map(files.upload({ image: upload.bytes, filename: upload.filename }), (answer) =>
                  Wire.uploadedName(answer)
                )
              ),
              { concurrency: CONCURRENCY }
            )
            return yield* Template.apply(template, params, { randomizeSeeds: payload.randomizeSeeds, uploaded })
          })
          return prompts.run({
            workflow,
            front: payload.front,
            promptId: payload.promptId,
            previews: payload.previews,
            outputs
          })
        })
      )

    return Templates.of({ load, run })
  })
)
