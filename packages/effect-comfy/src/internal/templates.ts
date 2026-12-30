/**
 * Loading templates and running them.
 *
 * A template is checked against the node classes it uses, which `NodeClasses`
 * keeps for a while. A class's choices list files, such as models and input
 * images, which change while the server runs, and custom nodes can be added or
 * updated: when converting or checking a workflow finds an unknown choice, a
 * missing class, or mismatched widgets, only the classes involved are asked for
 * again before checking once more.
 *
 * A run of a workflow in the editor's format gives ComfyUI that workflow too,
 * with the values that run, as the editor does (`extra_pnginfo.workflow`).
 * ComfyUI's save nodes write it into the files they make, which then open in the
 * editor as they were made.
 */
import { Array, Context, Effect, Layer, Option, Predicate, Record, Result, Schema, Stream } from "effect"
import type { Rpc } from "effect/rpc"
import { ComfyConnection } from "../ComfyConnection.ts"
import type * as ComfyRpcs from "../ComfyRpcs.ts"
import { filePath, TemplateSource } from "../ComfySchema.ts"
import type { ComfyRequestError, PromptValidationError, WorkflowNotFound } from "../ComfyError.ts"
import { classTypes } from "../workflow/ApiWorkflow.ts"
import * as EditorWorkflow from "../workflow/EditorWorkflow.ts"
import type { NodeSpec } from "../workflow/NodeSpec.ts"
import * as Template from "../workflow/Template.ts"
import * as Workflow from "../workflow/Workflow.ts"
import { WorkflowProblem } from "../workflow/WorkflowProblem.ts"
import { checkEither } from "./checkWorkflow.ts"
import { Files, StoreUpload } from "./files.ts"
import { NodeClasses } from "./nodeClasses.ts"
import { storing } from "./operations.ts"
import { Prompts } from "./prompts.ts"
import { lookUp } from "./replaceNodes.ts"

/** Why a template could not be loaded. */
export type LoadError =
  | PromptValidationError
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
     * replace.
     */
    readonly load: (
      source: TemplateSource,
      settings: Template.Settings | undefined,
      options?: Template.MakeOptions
    ) => Effect.Effect<Template.Template, LoadError>
    /** The workflow of a source, in the format it is in. */
    readonly read: (
      source: TemplateSource
    ) => Effect.Effect<Workflow.Workflow, PromptValidationError | WorkflowNotFound | ComfyRequestError>
    readonly run: (
      payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>
    ) => Stream.Stream<Rpc.SuccessChunk<typeof ComfyRpcs.RunTemplate>, Rpc.ErrorExit<typeof ComfyRpcs.RunTemplate>>
  }
>()("effect-comfy/internal/Templates") {}

// How many files are uploaded at once.
const CONCURRENCY = 8

/** A template, and the workflow it was made of when that is in the editor's format. */
interface Made {
  readonly template: Template.Template
  readonly source: Option.Option<{
    readonly editor: EditorWorkflow.EditorWorkflow
    readonly specs: Readonly<Record<string, NodeSpec>>
  }>
}

// The classes whose kept definitions may be stale, given these problems: one that
// a custom node was added for (`UnknownNodeClass`), one that changed since
// (`WidgetsMismatch`), and one that lists a file uploaded or a model downloaded
// since (`UnknownChoice`, and `UnknownOption` when that is a DynamicCombo's key).
const staleClasses = (problems: ReadonlyArray<WorkflowProblem>): ReadonlyArray<string> =>
  Array.dedupe(
    Array.filterMap(problems, (problem) =>
      WorkflowProblem.isAnyOf(["UnknownNodeClass", "WidgetsMismatch", "UnknownChoice", "UnknownOption"])(problem)
        ? Result.succeed(problem.classType)
        : Result.failVoid
    )
  )

/** Needs the server's node classes, and what a run uses. */
export const layer: Layer.Layer<Templates, never, ComfyConnection | Files | NodeClasses | Prompts> = Layer.effect(
  Templates,
  Effect.gen(function* () {
    const connection = yield* ComfyConnection
    const files = yield* Files
    const nodeClasses = yield* NodeClasses
    const prompts = yield* Prompts
    // Read once, when the layer is built: `load` provides these values to
    // `toApi`, so providing either around a later call changes nothing.
    const virtualNodes = yield* EditorWorkflow.VirtualNodes
    const restoreNamed = yield* EditorWorkflow.NamedValuesRestore

    // Checks with the kept classes, then once more after dropping only the
    // classes whose kept definitions may be stale. Forgetting a class and asking
    // for it again shares one in-flight lookup across concurrent callers and
    // never writes a stale entry back after a reconnect clears the cache.
    const checked = <A>(check: Effect.Effect<A, LoadError>): Effect.Effect<A, LoadError> =>
      Effect.catchTag(check, ["TemplateInvalid", "ConversionFailed"], (error) => {
        const stale = staleClasses(error.problems)
        return Array.isReadonlyArrayNonEmpty(stale)
          ? Effect.andThen(nodeClasses.forget(stale), check)
          : Effect.fail(error)
      })

    // An inline workflow is checked before the call reaches this.
    const fetchSource = (source: TemplateSource) =>
      TemplateSource.match(source, {
        Inline: ({ workflow }) => Effect.succeed(workflow),
        Saved: ({ path }) =>
          Effect.flatMap(files.readWorkflow(path, Schema.Unknown), (workflow) => checkEither(workflow)),
        Gallery: ({ module, name }) =>
          Effect.flatMap(files.readGallery(name, module), (workflow) => checkEither(workflow))
      })

    // The converter as this layer was built.
    const converting = <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, E> =>
      effect.pipe(
        Effect.provideService(EditorWorkflow.VirtualNodes, virtualNodes),
        Effect.provideService(EditorWorkflow.NamedValuesRestore, restoreNamed)
      )

    const lookup = {
      classes: (names: ReadonlyArray<string>) => nodeClasses.specsOf(names),
      replacements: nodeClasses.replacements
    }

    // No node pack has a class that ComfyUI has replaced, so what is said of one
    // names the new class, which the editor offers to put in its place. What is
    // wrong is known without that name, so a failure to get it hides nothing.
    const namingNewClasses = Effect.fnUntraced(function* ({ problems }: EditorWorkflow.ConversionFailed) {
      const { guards } = WorkflowProblem
      const unknown = Array.filter(problems, (problem) => guards.UnknownNodeClass(problem))
      const newClasses = yield* lookUp(
        Array.map(unknown, ({ classType }) => classType),
        lookup
      ).pipe(
        Effect.map((found) => found.newClasses),
        Effect.catchTag("ComfyRequestError", () => Effect.succeed<Readonly<Record<string, string>>>({}))
      )
      return yield* new EditorWorkflow.ConversionFailed({
        problems: Array.map(problems, (problem) =>
          guards.UnknownNodeClass(problem)
            ? { ...problem, closest: Array.fromOption(Record.get(newClasses, problem.classType)) }
            : problem
        )
      })
    })

    const make = Effect.fnUntraced(function* (
      workflow: Workflow.Workflow,
      settings: Template.Settings | undefined,
      options: Template.MakeOptions | undefined
    ): Effect.fn.Return<Made, LoadError> {
      if (!Workflow.isEditor(workflow)) {
        // ComfyUI puts another class in for one it renamed or retired, so the
        // template is made of the workflow it runs.
        const { classes, replace } = yield* lookUp(classTypes(workflow), lookup)
        return { template: yield* Template.make(replace(workflow), classes, settings, options), source: Option.none() }
      }
      const specs = yield* nodeClasses.specsOf(EditorWorkflow.classTypes(workflow))
      const converted = yield* converting(EditorWorkflow.toApi(workflow, specs)).pipe(
        Effect.catchTag("ConversionFailed", (error) => namingNewClasses(error))
      )
      const own = settings ?? Option.getOrUndefined(yield* EditorWorkflow.settings(workflow))
      return {
        template: yield* Template.make(converted, specs, own, options),
        source: Option.some({ editor: workflow, specs })
      }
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
      return yield* checked(Effect.map(make(workflow, settings, options), ({ template }) => template))
    })

    const run = (payload: Rpc.Payload<typeof ComfyRpcs.RunTemplate>) =>
      Stream.unwrap(
        Effect.gen(function* () {
          const uploads = payload.uploads ?? {}
          const params = Record.filter(payload.params ?? {}, (value) => Predicate.isNotUndefined(value))
          const fetched = yield* fetchSource(payload.source)
          const { applied, outputs, source, template } = yield* checked(
            Effect.gen(function* () {
              // An input given a value or a file need not hold one the server
              // has: the workflow may come from one that had another model.
              const { source: own, template: made } = yield* make(fetched, payload.settings, {
                replacing: Record.keys(params),
                uploading: Record.keys(uploads),
                outputs: payload.outputs
              })
              const nodes =
                payload.outputs === undefined ? undefined : yield* Template.outputNodes(made, payload.outputs)
              // Check every value before any file reaches the server, with the
              // given file names standing in for the names the server will choose,
              // and draw each seed once for the run.
              const checkedWorkflow = yield* Template.apply(made, params, {
                randomizeSeeds: payload.randomizeSeeds,
                outputs: payload.outputs,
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
                const store = yield* StoreUpload
                const uploaded = yield* connection.reactivity.withBatch(
                  Effect.all(
                    Record.map(uploads, (upload) =>
                      store({ image: upload.bytes, filename: upload.filename }, (uploading) =>
                        files.upload(uploading)
                      ).pipe(
                        Effect.map((answer) => filePath(answer)),
                        storing(connection.reactivity)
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
                return yield* Template.apply(ready, {}, { uploaded, outputs: payload.outputs })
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

    return Templates.of({ load, read: (source) => fetchSource(source), run })
  })
)
