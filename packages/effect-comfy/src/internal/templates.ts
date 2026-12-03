/**
 * Loading templates and running them.
 *
 * A template is checked against the node classes it uses, fetched one class
 * at a time from `GET /object_info/{class}` and cached until the socket
 * reconnects, since a restarted server may have other custom nodes or models.
 */
import { Cache, Context, Duration, Effect, Exit, Layer, Option, Record, Stream, SynchronizedRef } from "effect"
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
        timeToLive: (exit) => (Exit.isSuccess(exit) ? Duration.infinity : Duration.zero)
      }
    )
    // The connection count the cache was filled under. Updated with the
    // invalidation, so no lookup reads the cache while it is being emptied.
    const cachedAt = yield* SynchronizedRef.make(0)

    const specsFor = Effect.fn("Templates.specsFor")(function* (classTypes: ReadonlyArray<string>) {
      // A reconnect may mean a restarted server with other nodes or models.
      const connects = yield* connection.connects
      yield* SynchronizedRef.updateEffect(cachedAt, (filledAt) =>
        filledAt === connects ? Effect.succeed(filledAt) : Effect.as(Cache.invalidateAll(specCache), connects)
      )
      const specs = yield* Effect.all(
        Record.fromIterableWith(classTypes, (classType) => [classType, Cache.get(specCache, classType)]),
        { concurrency: CONCURRENCY }
      )
      return Record.getSomes(specs)
    })

    const fetchSource = (source: TemplateSource) =>
      TemplateSource.match(source, {
        Inline: ({ workflow }) => Effect.succeed(workflow),
        Saved: ({ path }) => files.readWorkflow(path, Wire.AnyWorkflow),
        Gallery: ({ module, name }) => files.readGallery(name, module)
      })

    const load = Effect.fn("Templates.load")(function* (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ): Effect.fn.Return<Template.Template, LoadError> {
      const workflow = yield* fetchSource(source)
      if (!EditorWorkflow.isEditorFormat(workflow)) {
        return yield* Template.make(workflow, yield* specsFor(Template.classTypes(workflow)), settings, options)
      }
      const editor = yield* EditorWorkflow.decode(workflow)
      const specs = yield* specsFor(EditorWorkflow.classTypes(editor))
      const converted = yield* EditorWorkflow.toApi(editor, specs).pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, virtualNodes)
      )
      const own = settings ?? Option.getOrUndefined(yield* EditorWorkflow.settings(editor))
      return yield* Template.make(converted, specs, own, options)
    })

    const run = (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const uploads = payload.uploads ?? {}
          // An input given a file need not hold one the server has: the
          // workflow may come from a server that had another image.
          const template = yield* load(payload.source, payload.settings, { uploading: Record.keys(uploads) })
          const params = payload.params ?? {}
          const outputs =
            payload.outputs === undefined ? undefined : yield* Template.outputNodes(template, payload.outputs)
          // Check every value before any file reaches the server, with the
          // given file names standing in for the names the server will choose,
          // and seeds drawn as the run will draw them.
          yield* Template.apply(template, params, {
            randomizeSeeds: payload.randomizeSeeds,
            uploaded: Record.map(uploads, (upload) => upload.filename)
          })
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
