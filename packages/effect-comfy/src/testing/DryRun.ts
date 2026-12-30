/**
 * A dry run: a `ComfyClient` that answers every procedure as a ComfyUI with
 * a given set of node classes would, with no server and no GPU, so a
 * program's own code runs as it would against that ComfyUI.
 *
 * It is the fake ComfyUI (`FakeComfy.layerClientWith`) serving those
 * classes, the server's models and its input files, and it adds three things:
 *
 * - Each workflow it is asked to queue or run is checked as ComfyUI checks
 *   it, against the classes it was given: a workflow ComfyUI would refuse
 *   fails with the `PromptValidationError` ComfyUI's answer makes, with the
 *   same `node_errors`. Where the check differs: it refuses a workflow when
 *   any of its outputs fails, where ComfyUI queues it to run the others; it
 *   runs no node's own `VALIDATE_INPUTS` beyond the fake's check of the
 *   files ComfyUI's loaders name; and it reports a problem only the library's
 *   own check finds as the nearest issue ComfyUI raises. A workflow that
 *   passes runs at once: every node in turn, with ComfyUI's events, and each
 *   output node that saves or shows images gives one, a PNG `GetImage` serves,
 *   named as `SaveImage` or `PreviewImage` names its files, but with the tokens
 *   of a `filename_prefix` (`%year%`) left in. A prefix that leaves the output
 *   folder fails the run at its node, as in ComfyUI, whatever the node saves.
 * - The files a server's loaders offer (`LoadImage`'s images) are there, so a
 *   workflow loading one passes as it would, and files uploaded during the
 *   run are kept (`DryRun.uploads`) for a later workflow to load. A file that
 *   no loader offers, since it is in a folder (`pasted/cat.png`) or among the
 *   outputs (`cat.png [output]`), passes too: the dry run cannot tell whether
 *   the server has it.
 * - Every call is recorded, as a cassette records it (`DryRun.calls`), with
 *   the workflows it queued (`DryRun.queued`).
 *
 * The classes come as `GET /object_info` sends them: given (`layer`), or read
 * once from a real ComfyUI, with its model folders, system stats, feature
 * flags and node replacements (`layerFromClient`), which nothing else then
 * calls.
 *
 * It has none of the server's saved workflows and templates: save those your
 * code runs with `SaveWorkflow` first.
 *
 * Where the run is not ComfyUI's: nothing is cached, and output nodes that
 * save video, audio or other files give no outputs.
 *
 * @since 0.0.4
 */
import { Array, Context, Effect, Layer, Predicate, Record, Result } from "effect"
import { ComfyClient } from "../ComfyClient.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import * as ComfySchema from "../ComfySchema.ts"
import * as ComfyHttp from "../internal/http.ts"
import type * as ApiWorkflow from "../workflow/ApiWorkflow.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import * as Cassette from "./Cassette.ts"
import * as FakeComfy from "./FakeComfy.ts"
import * as FileLoaders from "./internal/fileLoaders.ts"
import { isSameFile, makeOnPrompt } from "./internal/dryRunPrompt.ts"
import { memoryClient } from "./internal/memoryClient.ts"

/**
 * What a dry run's ComfyUI has.
 *
 * @since 0.0.4
 * @category models
 */
export interface Options {
  /** Its node classes, as `GET /object_info` sends them. */
  readonly objectInfo: NodeSpec.ObjectInfo
  /**
   * Its model folders, and the files in each, as `GET /models` and
   * `GET /models/{folder}` list them; none when left out. `ListEmbeddings`
   * answers those in `embeddings`.
   */
  readonly models?: Readonly<Record<string, ReadonlyArray<string>>> | undefined
  /**
   * The metadata of its model files, by folder and file, as
   * `GetModelMetadata` answers it; none when left out.
   */
  readonly modelMetadata?: Readonly<Record<string, Readonly<Record<string, ComfySchema.ModelMetadata>>>> | undefined
  /** What `GET /system_stats` answers, in place of `FakeComfy.systemStats`. */
  readonly systemStats?: ComfySchema.SystemStats | undefined
  /** Its feature flags, in place of `FakeComfy.serverFeatures`. */
  readonly features?: ComfySchema.ServerFeatures | undefined
  /**
   * What it replaces the classes it renamed with, in the workflows it is
   * asked to run too; none when left out.
   */
  readonly nodeReplacements?: ComfySchema.NodeReplacements | undefined
}

/**
 * What a dry run was asked to do.
 *
 * @since 0.0.4
 * @category services
 */
export class DryRun extends Context.Service<
  DryRun,
  {
    /** Every call made of the client, in the order they started, with how each ended. */
    readonly calls: Effect.Effect<ReadonlyArray<Cassette.Call>>
    /** The workflows it queued, in order. A workflow it refused is not among them; `calls` has it. */
    readonly queued: Effect.Effect<ReadonlyArray<ApiWorkflow.ApiWorkflow>>
    /** The files uploaded that are still there, each with its bytes. */
    readonly uploads: Effect.Effect<ReadonlyArray<FakeComfy.StoredFile>>
  }
>()("effect-comfy/testing/DryRun") {}

// The files the server's loaders offer: each choice of an input the editor
// uploads to, or whose file its class checks for, with the fake's PNG as its
// bytes.
const offeredFiles = (specs: Readonly<Record<string, NodeSpec.NodeSpec>>): ReadonlyArray<FakeComfy.StoredFile> =>
  Array.dedupeWith(
    Array.flatMap(Record.values(specs), (spec) =>
      Array.flatMap(spec.inputs, (slot) =>
        NodeSpec.InputSpec.guards.Combo(slot.spec) &&
        (slot.spec.upload !== undefined || FileLoaders.checksFile(spec.classType, slot.name))
          ? Array.filterMap(slot.spec.options, (choice) =>
              Predicate.isString(choice)
                ? Result.succeed({ file: ComfySchema.fileRef(choice), bytes: FakeComfy.imageBytes })
                : Result.failVoid
            )
          : []
      )
    ),
    (a, b) => isSameFile(a.file, b.file)
  )

// Replacements as `GET /node_replacements` writes them (ComfyUI's `NodeReplace.as_dict`).
const wireReplacements = (replacements: ComfySchema.NodeReplacements): Readonly<Record<string, unknown>> =>
  Record.map(replacements, (all, oldClass) =>
    Array.map(all, ({ inputs, newClass, oldWidgets, outputs }) => ({
      new_node_id: newClass,
      old_node_id: oldClass,
      old_widget_ids: oldWidgets,
      input_mapping: Array.map(inputs, (mapping) =>
        ComfySchema.InputMapping.match(mapping, {
          FromOld: ({ input, oldInput }) => ({ new_id: input, old_id: oldInput }),
          SetValue: ({ input, value }) => ({ new_id: input, set_value: value })
        })
      ),
      output_mapping: Array.map(outputs, ({ newIndex, oldIndex }) => ({ new_idx: newIndex, old_idx: oldIndex }))
    }))
  )

/**
 * A dry run of a ComfyUI that has `options`: its node classes, its models
 * and what it says of itself. The files its loaders offer are there to load.
 *
 * **Example** (Running a workflow to its outputs with no ComfyUI)
 *
 * ```ts import.meta.vitest
 * import { Effect, Schema } from "effect"
 * import { ComfyClient, ComfySchema } from "effect-comfy"
 * import { DryRun, Samples } from "effect-comfy/testing"
 * import { NodeSpec } from "effect-comfy/workflow"
 *
 * const images = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   const outputs = yield* ComfySchema.outputsOf(comfy("Run", { workflow: Samples.txt2img }))
 *   return ComfySchema.imagesOf(outputs)
 * })
 *
 * const objectInfo = Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo)
 * await Effect.runPromise(Effect.provide(images, DryRun.layer({ objectInfo }))) // => [{ filename: "ComfyUI_00001_.png", subfolder: "", type: "output" }]
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layer = (options: Options): Layer.Layer<ComfyClient | DryRun> =>
  Layer.unwrap(
    Effect.map(makeOnPrompt(options.objectInfo), (onPrompt) =>
      Layer.effectContext(
        Effect.gen(function* () {
          const fake = yield* FakeComfy.Fake
          const recorder = yield* Cassette.Recorder
          const client = yield* ComfyClient
          return Context.make(ComfyClient, client).pipe(
            Context.add(
              DryRun,
              DryRun.of({
                calls: Effect.map(recorder.cassette, (cassette) => cassette.calls),
                queued: fake.submittedWorkflows,
                uploads: fake.uploads
              })
            )
          )
        })
      ).pipe(
        // The recording client, over the fake's own: of two clients, the
        // layer `provideMerge` is piped into keeps its own.
        Layer.provide(
          Cassette.layerRecord.pipe(
            Layer.provideMerge(
              memoryClient({
                objectInfo: options.objectInfo,
                models: options.models ?? {},
                modelMetadata: options.modelMetadata ?? {},
                systemStats: options.systemStats,
                features: options.features,
                nodeReplacements: wireReplacements(options.nodeReplacements ?? {}),
                files: offeredFiles(NodeSpec.fromObjectInfo(options.objectInfo)),
                trustsUnlisted: true,
                // The samples' are no server's.
                workflows: {},
                templates: { index: [], custom: {}, workflows: {} },
                onPrompt
              })
            )
          )
        )
      )
    )
  )

/**
 * A dry run of the ComfyUI the given `ComfyClient` reaches: it reads the
 * server's node classes, model folders, system stats, feature flags and node
 * replacements once, as it is built, and calls it no more. It has none of the
 * server's saved workflows and templates (save those your code runs with
 * `SaveWorkflow` first), and no model metadata, which a server gives one file
 * at a time: `GetModelMetadata` answers as for files that hold none. Each use
 * of this layer is a dry run of its own, so take the client and its `DryRun`
 * from one.
 *
 * **Example** (A dry run of a ComfyUI, here the fake one)
 *
 * ```ts import.meta.vitest
 * import { Effect, Layer } from "effect"
 * import { ComfyClient } from "effect-comfy"
 * import { DryRun, FakeComfy } from "effect-comfy/testing"
 *
 * const models = Effect.gen(function* () {
 *   const comfy = yield* ComfyClient.ComfyClient
 *   return yield* comfy("ListModels", { folder: "checkpoints" })
 * })
 *
 * const dryRun = DryRun.layerFromClient.pipe(Layer.provide(FakeComfy.layerClient))
 * await Effect.runPromise(Effect.provide(models, dryRun)) // => ["sd_xl_base_1.0.safetensors", "v1-5-pruned-emaonly.safetensors"]
 * ```
 *
 * @since 0.0.4
 * @category layers
 */
export const layerFromClient: Layer.Layer<ComfyClient | DryRun, ComfyRequestError, ComfyClient> =
  // Fresh, or a dry run of a second server would answer as the first one.
  Layer.fresh(
    Layer.unwrap(
      Effect.gen(function* () {
        const comfy = yield* ComfyClient
        const objectInfo = yield* comfy("GetObjectInfo", {})
        const folders = yield* comfy("ListModelFolders")
        const models = yield* Effect.forEach(
          folders,
          (folder) => Effect.map(comfy("ListModels", { folder }), (files) => [folder, files] as const),
          { concurrency: 4 }
        )
        const systemStats = yield* comfy("GetSystemStats")
        // A server older than `GET /features` has none to show.
        const features = yield* Effect.catchIf(
          comfy("GetFeatures"),
          (error) => ComfyHttp.isNotFound(error),
          () => Effect.succeed<ComfySchema.ServerFeatures>({})
        )
        const nodeReplacements = yield* comfy("GetNodeReplacements")
        return layer({ objectInfo, models: Record.fromEntries(models), systemStats, features, nodeReplacements })
      })
    )
  )
