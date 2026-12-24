/**
 * Loading templates and running them.
 *
 * A template is checked against the node classes it uses, fetched one class
 * at a time from `GET /object_info/{class}`. A class is kept for a minute, and
 * not past a reconnect, since a restarted server may have other custom nodes.
 * A class's choices list files, such as models and input images, which change
 * while the server runs, and custom nodes can be added or updated: when
 * converting or checking a workflow finds an unknown choice, a missing class,
 * or mismatched widgets, only the classes involved are invalidated and
 * fetched again before checking once more.
 */
import {
  Array,
  Cache,
  Context,
  Duration,
  Effect,
  Exit,
  Layer,
  Option,
  Record,
  Ref,
  Result,
  Schema,
  Stream,
  String,
  SynchronizedRef
} from "effect"
import type { Rpc } from "effect/rpc"
import { ComfyConnection } from "../ComfyConnection.ts"
import * as ComfyRpcs from "../ComfyRpcs.ts"
import { filePath, TemplateSource } from "../ComfySchema.ts"
import type { ComfyRequestError, WorkflowNotFound } from "../ComfyError.ts"
import type { ApiWorkflow } from "../workflow/ApiWorkflow.ts"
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

const decodeNodeClass = Schema.decodeUnknownOption(Schema.Struct({ class_type: Schema.String }))

// The class types of every node whose id can prefix `address` (`<nodeId>.<input>`).
const classTypesAt = (workflow: ApiWorkflow, address: string): ReadonlyArray<string> =>
  Array.filterMap(Record.toEntries(workflow), ([nodeId, node]) =>
    String.startsWith(address, `${nodeId}.`)
      ? Option.match(decodeNodeClass(node), {
          onNone: () => Result.failVoid,
          onSome: (decoded) => Result.succeed(decoded.class_type)
        })
      : Result.failVoid
  )

// The classes whose kept definitions may be stale given these template
// problems: an uploaded file or downloaded model (`UnknownChoice`), or a
// newly added custom node (`UnknownNodeClass`). Falls back to `fallback` when
// a choice problem's node cannot be pinpointed.
const staleFromTemplate = (
  problems: ReadonlyArray<Template.Problem>,
  workflow: Option.Option<ApiWorkflow>,
  fallback: ReadonlyArray<string>
): ReadonlyArray<string> =>
  Array.dedupe(
    Array.flatMap(problems, (problem) => {
      if (Template.Problem.guards.UnknownNodeClass(problem)) {
        return [problem.classType]
      }
      if (Template.Problem.guards.UnknownChoice(problem)) {
        const found = Option.match(workflow, {
          onNone: () => [],
          onSome: (api) => classTypesAt(api, problem.address)
        })
        return Array.isReadonlyArrayNonEmpty(found) ? found : fallback
      }
      return []
    })
  )

// The classes whose kept definitions may be stale given these editor
// conversion problems: a newly added (`UnknownNodeClass`) or changed
// (`WidgetsMismatch`) node class.
const staleFromConversion = (problems: ReadonlyArray<EditorWorkflow.Problem>): ReadonlyArray<string> =>
  Array.dedupe(
    Array.filterMap(problems, (problem) =>
      EditorWorkflow.Problem.guards.UnknownNodeClass(problem) || EditorWorkflow.Problem.guards.WidgetsMismatch(problem)
        ? Result.succeed(problem.classType)
        : Result.failVoid
    )
  )

/** Needs the connection, for the server's node classes, and the services a run uses. */
export const layer: Layer.Layer<Templates, never, ComfyConnection | ComfyHttp | Files | Prompts> = Layer.effect(
  Templates,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const { getJson } = yield* ComfyHttp
    const files = yield* Files
    const prompts = yield* Prompts
    // Read once, when the layer is built: `load` provides these values to
    // `toApi`, so providing either around a later call changes nothing.
    const virtualNodes = yield* EditorWorkflow.VirtualNodes
    const restoreNamed = yield* EditorWorkflow.NamedValuesRestore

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

    const invalidate = (classTypes: ReadonlyArray<string>) =>
      Effect.forEach(classTypes, (classType) => Cache.invalidate(specCache, classType), { discard: true })

    // Checks with the kept classes, then once more after dropping only the
    // classes whose kept definitions may be stale. Invalidate + get shares one
    // in-flight lookup across concurrent callers and never writes a stale
    // entry back after a reconnect clears the cache.
    const checked = <A>(
      workflow: typeof Wire.AnyWorkflow.Type,
      check: (onApi: (api: ApiWorkflow) => Effect.Effect<void>) => Effect.Effect<A, LoadError>
    ): Effect.Effect<A, LoadError> =>
      Effect.gen(function* () {
        const lastApi = yield* Ref.make(Option.none<ApiWorkflow>())
        const remember = (api: ApiWorkflow) => Ref.set(lastApi, Option.some(api))
        const retry = (stale: ReadonlyArray<string>, error: LoadError) =>
          Array.isReadonlyArrayNonEmpty(stale)
            ? Effect.andThen(
                invalidate(stale),
                check((api) => remember(api))
              )
            : Effect.fail(error)
        return yield* check((api) => remember(api)).pipe(
          Effect.catchTags({
            TemplateInvalid: (invalid) =>
              Effect.flatMap(Ref.get(lastApi), (api) => {
                const fallback = Option.match(api, {
                  onNone: () => Template.classTypes(workflow),
                  onSome: (resolved) => Template.classTypes(resolved)
                })
                return retry(staleFromTemplate(invalid.problems, api, fallback), invalid)
              }),
            ConversionFailed: (failed) => retry(staleFromConversion(failed.problems), failed)
          })
        )
      })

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
      onApi: (api: ApiWorkflow) => Effect.Effect<void>
    ): Effect.fn.Return<Template.Template, LoadError> {
      if (!EditorWorkflow.isEditorFormat(workflow)) {
        yield* onApi(workflow)
        return yield* Template.make(workflow, yield* specsFor(Template.classTypes(workflow)), settings, options)
      }
      const editor = yield* EditorWorkflow.decode(workflow)
      const specs = yield* specsFor(EditorWorkflow.classTypes(editor))
      const converted = yield* EditorWorkflow.toApi(editor, specs).pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, virtualNodes),
        Effect.provideService(EditorWorkflow.NamedValuesRestore, restoreNamed)
      )
      yield* onApi(converted)
      const own = settings ?? Option.getOrUndefined(yield* EditorWorkflow.settings(editor))
      return yield* Template.make(converted, specs, own, options)
    })

    const load = Effect.fn("Templates.load")(function* (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ): Effect.fn.Return<Template.Template, LoadError> {
      const workflow = yield* fetchSource(source)
      return yield* checked(workflow, (onApi) => make(workflow, settings, options, onApi))
    })

    const run = (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const uploads = payload.uploads ?? {}
          const params = payload.params ?? {}
          const source = yield* fetchSource(payload.source)
          const { applied, outputs, template } = yield* checked(
            source,
            Effect.fnUntraced(function* (onApi: (api: ApiWorkflow) => Effect.Effect<void>) {
              // An input given a file need not hold one the server has: the
              // workflow may come from a server that had another image.
              const made = yield* make(
                source,
                payload.settings,
                { uploading: Record.keys(uploads), outputs: payload.outputs },
                onApi
              )
              const nodes =
                payload.outputs === undefined ? undefined : yield* Template.outputNodes(made, payload.outputs)
              // Check every value before any file reaches the server, with the
              // given file names standing in for the names the server will choose,
              // and draw each seed once for the run.
              const checkedWorkflow = yield* Template.apply(made, params, {
                randomizeSeeds: payload.randomizeSeeds,
                uploaded: Record.map(uploads, (upload) => upload.filename)
              })
              return { template: made, applied: checkedWorkflow, outputs: nodes }
            })
          )
          // Made only when the workflow is queued: a retry whose prompt
          // ComfyUI already has uploads nothing again.
          const workflow = Record.isEmptyReadonlyRecord(uploads)
            ? Effect.succeed(applied)
            : Effect.gen(function* () {
                const uploaded = yield* connection.reactivity.withBatch(
                  Effect.all(
                    Record.map(uploads, (upload) =>
                      connection.reactivity.mutation(
                        [
                          ComfyRpcs.ReactivityKeys.objectInfo,
                          ComfyRpcs.ReactivityKeys.assets,
                          ComfyRpcs.ReactivityKeys.assetTags
                        ],
                        Effect.map(files.upload({ image: upload.bytes, filename: upload.filename }), (answer) =>
                          filePath(answer)
                        )
                      )
                    ),
                    { concurrency: CONCURRENCY }
                  )
                )
                // `applied` already holds `params` and the drawn seeds; only
                // the uploaded file names replace their stand-ins.
                const ready: Template.Template = {
                  ...template,
                  workflow: applied,
                  parameters: Array.map(template.parameters, (parameter) => ({
                    ...parameter,
                    value: Option.getOrUndefined(
                      Option.flatMap(Record.get(applied, parameter.nodeId), (node) =>
                        Record.get(node.inputs, parameter.input)
                      )
                    )
                  }))
                }
                return yield* Template.apply(ready, {}, { uploaded })
              })
          return prompts.run({
            workflow,
            front: payload.front,
            promptId: payload.promptId,
            previews: payload.previews,
            withWorkflow: payload.withWorkflow,
            outputs,
            queueNumber: payload.queueNumber,
            extraData: payload.extraData,
            workflowMetadata: payload.workflowMetadata
          })
        })
      )

    return Templates.of({ load, run })
  })
)
