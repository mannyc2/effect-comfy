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
 *
 * `inspect` lists what it can of a workflow with problems, a missing class
 * among them, looking once more as well before it reports them.
 *
 * A class whose definition fails counts as one the server does not have, since
 * ComfyUI cannot run a node of it either. In a pool, another server then gets
 * the call, and the one with that class stays in use.
 *
 * A run of a workflow in the editor's format gives ComfyUI that workflow too,
 * with the values that run, as the editor does (`extra_pnginfo.workflow`).
 * ComfyUI's save nodes write it into the files they make, which then open in the
 * editor as they were made.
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
    /** What `load` would read, with what is wrong with it in place of a failure (`Template.inspect`). */
    readonly inspect: (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ) => Effect.Effect<Template.Description, LoadError>
    readonly run: (
      payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>
    ) => Stream.Stream<Rpc.SuccessChunk<typeof ComfyRpcs.RunTemplate>, Rpc.ErrorExit<typeof ComfyRpcs.RunTemplate>>
  }
>()("effect-comfy/internal/Templates") {}

// How many node classes are fetched, or files uploaded, at once.
const CONCURRENCY = 8

/** A template, and the workflow it was made of when that is in the editor's format. */
interface Made {
  readonly template: Template.Template
  readonly source: Option.Option<{
    readonly editor: EditorWorkflow.EditorWorkflow
    readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  }>
}

/** A workflow in the API format, and what its template is made with. */
interface Opened {
  readonly api: ApiWorkflow
  readonly specs: Readonly<Record<string, NodeSpec.NodeSpec>>
  /** The call's settings, or else those a workflow in the editor's format carries, which may be unreadable. */
  readonly settings: Effect.Effect<Template.Settings | undefined, Template.TemplateInvalid>
  readonly source: Made["source"]
}

// A class the server does not have, for the converter: it leaves the values of
// its nodes out, as it does those past the widgets of one of ComfyUI's own
// classes (`module`), and keeps their links.
const standIn = (classType: string): NodeSpec.NodeSpec => ({
  classType,
  displayName: classType,
  module: "nodes",
  outputNode: false,
  inputs: [],
  hidden: [],
  outputs: []
})

// Converts a workflow as `toApi` does, but keeps the nodes whose class the
// server does not have, for `Template.inspect` to report. With any other
// problem it fails as `toApi` does.
const toApiWithMissing = (editor: EditorWorkflow.EditorWorkflow, specs: Opened["specs"]) =>
  Effect.catchTag(EditorWorkflow.toApi(editor, specs), "ConversionFailed", (failed) => {
    const missing = Array.filter(failed.problems, (problem) => EditorWorkflow.Problem.guards.UnknownNodeClass(problem))
    return missing.length < failed.problems.length
      ? Effect.fail(failed)
      : EditorWorkflow.toApi(editor, {
          ...specs,
          ...Record.fromIterableWith(missing, ({ classType }) => [classType, standIn(classType)])
        })
  })

// More node classes than any server has, so the cache never evicts in use.
const SPEC_CAPACITY = 4096

// How long an answer about node classes is kept, so that a template loaded
// again soon after lists the same models and images without asking the server.
// Failures are not kept.
const timeToLive = (exit: Exit.Exit<unknown, unknown>): Duration.Duration =>
  Exit.isSuccess(exit) ? Duration.minutes(1) : Duration.zero

// The list of all classes, read for its names alone: a class in it that cannot
// be read says nothing about the others.
const ClassNames = Schema.Record(Schema.String, Schema.Unknown)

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

    // The names of all classes whose definition works.
    const working = yield* Cache.makeWith(
      (_all: "all") => Effect.map(getJson("/object_info", ClassNames), (info) => Record.keys(info)),
      { capacity: 1, timeToLive: (exit) => timeToLive(exit) }
    )

    // ComfyUI answers 500 each time it is asked about a class whose definition
    // fails, and leaves that class out when it is asked about all of them. An
    // error that passes says nothing about the class, so that one stays an error.
    const definitionOf = (classType: string) =>
      Effect.catchIf(
        getJson(`/object_info/${pathPart(classType)}`, ObjectInfo),
        ({ status }) => status === 500,
        (error) =>
          Effect.flatMap(Cache.get(working, "all"), (names) =>
            Array.contains(names, classType) ? Effect.fail(error) : Effect.succeed<ObjectInfo>({})
          )
      )

    // A class the server does not have is absent, not an error: the template
    // check reports it with the rest.
    const specCache = yield* Cache.makeWith(
      (classType: string) =>
        Effect.map(definitionOf(classType), (info) =>
          Option.map(Record.get(info, classType), (definition) => NodeSpec.fromDefinition(classType, definition))
        ),
      { capacity: SPEC_CAPACITY, timeToLive: (exit) => timeToLive(exit) }
    )
    // The connection count the caches were filled under. Updated with the
    // invalidation, so no lookup reads them while they are being emptied.
    const cachedAt = yield* SynchronizedRef.make(0)
    const forgetAll = Effect.andThen(Cache.invalidateAll(working), Cache.invalidateAll(specCache))

    const specsFor = Effect.fn("Templates.specsFor")(function* (classTypes: ReadonlyArray<string>) {
      // A reconnect may mean a restarted server with other nodes or models.
      const connects = yield* connection.connects
      yield* SynchronizedRef.updateEffect(cachedAt, (filledAt) =>
        filledAt === connects ? Effect.succeed(filledAt) : Effect.as(forgetAll, connects)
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

    // The converter as this layer was built.
    const converting = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      effect.pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, virtualNodes),
        Effect.provideService(EditorWorkflow.NamedValuesRestore, restoreNamed)
      )

    const open = Effect.fnUntraced(function* (
      workflow: typeof Wire.AnyWorkflow.Type,
      settings: Template.Settings | undefined,
      missingClasses: "refuse" | "keep",
      onApi: (api: ApiWorkflow) => Effect.Effect<void>
    ): Effect.fn.Return<Opened, LoadError> {
      if (!EditorWorkflow.isEditorFormat(workflow)) {
        yield* onApi(workflow)
        const own = yield* specsFor(Template.classTypes(workflow))
        return { api: workflow, specs: own, settings: Effect.succeed(settings), source: Option.none() }
      }
      const editor = yield* EditorWorkflow.decode(workflow)
      const specs = yield* specsFor(EditorWorkflow.classTypes(editor))
      const api = yield* converting(
        missingClasses === "keep" ? toApiWithMissing(editor, specs) : EditorWorkflow.toApi(editor, specs)
      )
      yield* onApi(api)
      return {
        api,
        specs,
        settings:
          settings === undefined
            ? Effect.map(EditorWorkflow.settings(editor), (own) => Option.getOrUndefined(own))
            : Effect.succeed(settings),
        source: Option.some({ editor, specs })
      }
    })

    const make = Effect.fnUntraced(function* (
      workflow: typeof Wire.AnyWorkflow.Type,
      settings: Template.Settings | undefined,
      options: Template.MakeOptions | undefined,
      onApi: (api: ApiWorkflow) => Effect.Effect<void>
    ): Effect.fn.Return<Made, LoadError> {
      const opened = yield* open(workflow, settings, "refuse", onApi)
      const own = yield* opened.settings
      return { template: yield* Template.make(opened.api, opened.specs, own, options), source: opened.source }
    })

    // What a run sends beside its prompt: the workflow it was made of too, with
    // the values in `prompt`, unless the caller says what a file is to hold
    // (`extra_pnginfo`). A workflow that cannot hold those values is left out: a
    // file without one opens from its prompt, which is better than one that opens
    // with other values than it was made with.
    const extraDataFor = (
      given: Readonly<Record<string, unknown>> | undefined,
      source: Made["source"],
      prompt: Template.Template["workflow"]
    ): Effect.Effect<Readonly<Record<string, unknown>> | undefined> =>
      Option.match(
        Option.filter(source, () => given === undefined || !Record.has(given, "extra_pnginfo")),
        {
          onNone: () => Effect.succeed(given),
          onSome: ({ editor, specs }) =>
            converting(EditorWorkflow.withValues(editor, prompt, specs)).pipe(
              Effect.map((workflow) => ({ ...given, extra_pnginfo: { workflow } })),
              Effect.catchTag("ConversionFailed", ({ problems }) =>
                Effect.as(
                  Effect.logDebug("The run's workflow is left out of its files: it cannot hold the values of the run", {
                    inputs: problems.length
                  }),
                  given
                )
              )
            )
        }
      )

    const load = Effect.fn("Templates.load")(function* (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ): Effect.fn.Return<Template.Template, LoadError> {
      const workflow = yield* fetchSource(source)
      return yield* checked(workflow, (onApi) =>
        Effect.map(make(workflow, settings, options, onApi), ({ template }) => template)
      )
    })

    const inspect = Effect.fn("Templates.inspect")(function* (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ): Effect.fn.Return<Template.Description, LoadError> {
      const workflow = yield* fetchSource(source)
      const inspected = yield* Ref.make(Option.none<Template.Description>())
      // Problems fail the check, so that it looks once more at the classes that
      // may be stale. What it listed last is then the answer.
      return yield* checked(
        workflow,
        Effect.fnUntraced(function* (onApi: (api: ApiWorkflow) => Effect.Effect<void>) {
          const opened = yield* open(workflow, settings, "keep", onApi)
          const own = yield* Effect.result(opened.settings)
          const listed = yield* Template.inspect(opened.api, opened.specs, Result.getOrUndefined(own), options)
          const problems = [
            ...Result.match(own, { onFailure: (unreadable) => unreadable.problems, onSuccess: () => [] }),
            ...(listed.problems ?? [])
          ]
          if (!Array.isReadonlyArrayNonEmpty(problems)) {
            return listed
          }
          yield* Ref.set(inspected, Option.some({ ...listed, problems }))
          return yield* new Template.TemplateInvalid({ problems })
        })
      ).pipe(
        Effect.catchTag("TemplateInvalid", (invalid) =>
          Effect.flatMap(Ref.get(inspected), (last) =>
            Option.match(last, {
              onNone: () => Effect.fail(invalid),
              onSome: (description) => Effect.succeed(description)
            })
          )
        )
      )
    })

    const run = (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const uploads = payload.uploads ?? {}
          const params = payload.params ?? {}
          const fetched = yield* fetchSource(payload.source)
          const { applied, outputs, source, template } = yield* checked(
            fetched,
            Effect.fnUntraced(function* (onApi: (api: ApiWorkflow) => Effect.Effect<void>) {
              // An input given a value or a file need not hold one the server
              // has: the workflow may come from a server that had another model
              // or image.
              const { source: own, template: made } = yield* make(
                fetched,
                payload.settings,
                { uploading: Record.keys(uploads), applying: Record.keys(params), outputs: payload.outputs },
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
              return { template: made, applied: checkedWorkflow, outputs: nodes, source: own }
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
            prompt: Effect.flatMap(workflow, (made) =>
              Effect.map(extraDataFor(payload.extraData, source, made), (extraData) => ({ workflow: made, extraData }))
            ),
            front: payload.front,
            promptId: payload.promptId,
            previews: payload.previews,
            withWorkflow: payload.withWorkflow,
            outputs,
            queueNumber: payload.queueNumber,
            workflowMetadata: payload.workflowMetadata
          })
        })
      )

    return Templates.of({ load, inspect, run })
  })
)
