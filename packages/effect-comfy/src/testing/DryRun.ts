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
 *   files ComfyUI's loaders name; and it reports a problem only the library's own check finds as
 *   the nearest issue ComfyUI raises. A workflow that passes runs at once: every node
 *   in turn, with ComfyUI's events, and each output node that saves or shows
 *   images gives one, a PNG `GetImage` serves, named as `SaveImage` or
 *   `PreviewImage` names its files.
 * - The files a server's loaders offer (`LoadImage`'s images) are there, so a
 *   workflow loading one passes as it would, and files uploaded during the
 *   run are kept (`DryRun.uploads`) for a later workflow to load.
 * - Every call is recorded, as a cassette records it (`DryRun.calls`), with
 *   the workflows it queued (`DryRun.queued`).
 *
 * The classes come as `GET /object_info` sends them: given (`layer`), or read
 * once from a real ComfyUI, with its model folders, system stats, feature
 * flags and node replacements (`layerFromClient`), which nothing else then
 * calls.
 *
 * Where the run is not ComfyUI's: nothing is cached, and output nodes that
 * save video, audio or other files give no outputs.
 *
 * @since 0.0.4
 */
import { Array, Context, Effect, Layer, Option, Predicate, Random, Record, Ref, Result, Schema, String } from "effect"
import { ComfyClient } from "../ComfyClient.ts"
import type { ComfyRequestError } from "../ComfyError.ts"
import * as ComfySchema from "../ComfySchema.ts"
import * as ComfyHttp from "../internal/http.ts"
import * as ApiWorkflow from "../workflow/ApiWorkflow.ts"
import * as NodeSpec from "../workflow/NodeSpec.ts"
import * as Cassette from "./Cassette.ts"
import * as FakeComfy from "./FakeComfy.ts"
import * as FileLoaders from "./internal/fileLoaders.ts"
import * as ValidatePrompt from "./internal/validatePrompt.ts"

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
   * `GET /models/{folder}` list them; none when left out.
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

// The folders ComfyUI's loaders name a file in with an annotation at the end
// of its name (`folder_paths.annotated_filepath`), or else the input folder.
const annotations: ReadonlyArray<readonly [suffix: string, type: ComfySchema.FolderType]> = [
  [" [input]", "input"],
  [" [output]", "output"],
  [" [temp]", "temp"]
]

// A file name as ComfyUI splits it into its folder and its name.
const splitPath = (path: string): { readonly subfolder: string; readonly filename: string } =>
  Option.match(String.lastIndexOf(path, "/"), {
    onNone: () => ({ subfolder: "", filename: path }),
    onSome: (at) => ({ subfolder: String.slice(path, 0, at), filename: String.slice(path, at + 1) })
  })

const refOf = (name: string): ComfySchema.ImageRef => {
  const [path, type] = Option.getOrElse(
    Array.findFirst(annotations, ([suffix, folder]) =>
      String.endsWith(name, suffix)
        ? Option.some([String.slice(name, 0, -suffix.length), folder] as const)
        : Option.none()
    ),
    () => [name, "input"] as const
  )
  return { ...splitPath(path), type }
}

const isSameFile = (a: ComfySchema.ImageRef, b: ComfySchema.ImageRef): boolean =>
  a.filename === b.filename && a.subfolder === b.subfolder && a.type === b.type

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
                ? Result.succeed({ file: refOf(choice), bytes: FakeComfy.imageBytes })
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

// The letters `PreviewImage` picks its five from.
const previewLetters = "abcdefghijklmnopqrstupvxyz"

const randomLetters = Effect.map(
  Effect.forEach(Array.range(1, 5), () => Random.nextIntBetween(0, previewLetters.length - 1)),
  (indexes) =>
    Array.join(
      Array.map(indexes, (index) => String.slice(previewLetters, index, index + 1)),
      ""
    )
)

const decodeNode = Schema.decodeUnknownOption(ApiWorkflow.ApiNode)

// What an output node that gives an image is: one that saves it under a
// `filename_prefix` in the output folder, as `SaveImage` does, or one that
// shows it from the temp folder, as `PreviewImage` does.
interface ImageOutput {
  readonly saves: boolean
}

// The output nodes that give images: those that take an image.
const imageOutputs = (specs: Readonly<Record<string, NodeSpec.NodeSpec>>): Readonly<Record<string, ImageOutput>> =>
  Record.filterMap(specs, (spec) =>
    spec.outputNode &&
    Array.some(
      spec.inputs,
      (slot) => NodeSpec.InputSpec.guards.Link(slot.spec) && Array.contains(slot.spec.types, "IMAGE")
    )
      ? Result.succeed({ saves: Array.some(spec.inputs, (slot) => slot.name === "filename_prefix") })
      : Result.failVoid
  )

const makeOnPrompt = (options: Options) =>
  Effect.map(Ref.make<Readonly<Record<string, number>>>({}), (counters) => {
    const classes = ValidatePrompt.classesOf(options.objectInfo)
    const images = imageOutputs(NodeSpec.fromObjectInfo(options.objectInfo))
    // The next file a node saving under `prefix` writes, as ComfyUI's
    // `get_save_image_path` counts them: from 1, for each folder and name.
    const saved = (prefix: string) => {
      const { filename, subfolder } = splitPath(prefix)
      const key = `${subfolder}/${filename}`
      return Effect.map(
        Ref.modify(counters, (all): readonly [number, Readonly<Record<string, number>>] => {
          const counter = Option.getOrElse(Record.get(all, key), () => 0) + 1
          return [counter, Record.set(all, key, counter)]
        }),
        (counter): ComfySchema.ImageRef => ({
          filename: `${filename}_${String.padStart(`${counter}`, 5, "0")}_.png`,
          subfolder,
          type: "output"
        })
      )
    }
    const shown = Effect.map(randomLetters, (letters): ComfySchema.ImageRef => ({
      filename: `ComfyUI_temp_${letters}_00001_.png`,
      subfolder: "",
      type: "temp"
    }))
    const imageOf = (node: ApiWorkflow.ApiNode, output: ImageOutput) =>
      output.saves
        ? saved(
            Option.getOrElse(
              Option.filter(Record.get(node.inputs, "filename_prefix"), (prefix) => Predicate.isString(prefix)),
              () => "ComfyUI"
            )
          )
        : shown
    // Only of the nodes that will run: a file named for another would leave a
    // gap in the counters.
    const outputsOf = (prompt: FakeComfy.Prompt): Effect.Effect<ComfySchema.Outputs> =>
      Effect.map(
        Effect.forEach(
          Array.difference(ValidatePrompt.outputNodes(classes, prompt.workflow, prompt.outputs), prompt.missingFiles),
          (id) =>
            Option.match(
              Option.flatMap(decodeNode(Option.getOrUndefined(Record.get(prompt.workflow, id))), (node) =>
                Option.map(Record.get(images, node.class_type), (output) => [node, output] as const)
              ),
              {
                onNone: () => Effect.succeed([]),
                onSome: ([node, output]) =>
                  Effect.map(imageOf(node, output), (ref) => [[id, { images: [ref] }] as const])
              }
            )
        ),
        (entries) => Record.fromEntries(Array.flatten(entries))
      )
    return Effect.fnUntraced(function* (
      prompt: FakeComfy.Prompt
    ): Effect.fn.Return<FakeComfy.Outcome, never, FakeComfy.Fake> {
      const fake = yield* FakeComfy.Fake
      const uploads = yield* fake.uploads
      const refused = ValidatePrompt.validatePrompt(classes, prompt.workflow, prompt.outputs, (name) =>
        Array.some(uploads, ({ file }) => isSameFile(file, refOf(name)))
      )
      return Option.isSome(refused)
        ? FakeComfy.Outcome.cases.Reject.make(refused.value)
        : FakeComfy.Outcome.cases.Succeed.make({ outputs: yield* outputsOf(prompt) })
    })
  })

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
    Effect.map(makeOnPrompt(options), (onPrompt) =>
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
        // layer `provideMerge` is piped into keeps its own. Fresh, so that
        // neither shares what it builds with a client or a recorder of the
        // program's own, as layers built from the same ones would.
        Layer.provide(
          Layer.fresh(
            Cassette.layerRecord.pipe(
              Layer.provideMerge(
                FakeComfy.layerClientWith({
                  objectInfo: options.objectInfo,
                  models: options.models ?? {},
                  modelMetadata: options.modelMetadata ?? {},
                  systemStats: options.systemStats,
                  features: options.features,
                  nodeReplacements: wireReplacements(options.nodeReplacements ?? {}),
                  files: offeredFiles(NodeSpec.fromObjectInfo(options.objectInfo)),
                  onPrompt
                })
              )
            )
          )
        )
      )
    )
  )

/**
 * A dry run of the ComfyUI the given `ComfyClient` reaches: it reads the
 * server's node classes, model folders, system stats, feature flags and node
 * replacements once, as it is built, and calls it no more. It has no model
 * metadata, which a server gives one file at a time: `GetModelMetadata`
 * answers as for files that hold none.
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
export const layerFromClient: Layer.Layer<ComfyClient | DryRun, ComfyRequestError, ComfyClient> = Layer.unwrap(
  Effect.gen(function* () {
    const comfy = yield* ComfyClient
    const objectInfo = yield* comfy("GetObjectInfo", {})
    const folders = yield* comfy("ListModelFolders", undefined)
    const models = yield* Effect.forEach(
      folders,
      (folder) => Effect.map(comfy("ListModels", { folder }), (files) => [folder, files] as const),
      { concurrency: 4 }
    )
    const systemStats = yield* comfy("GetSystemStats", undefined)
    // A server older than `GET /features` has none to show.
    const features = yield* Effect.catchIf(
      comfy("GetFeatures", undefined),
      (error) => ComfyHttp.isNotFound(error),
      () => Effect.succeed<ComfySchema.ServerFeatures>({})
    )
    const nodeReplacements = yield* comfy("GetNodeReplacements", undefined)
    return layer({ objectInfo, models: Record.fromEntries(models), systemStats, features, nodeReplacements })
  })
)
