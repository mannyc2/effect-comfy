/**
 * Rendering with ComfyUI as a step: a workflow already rendered gives the same
 * pictures again, without ComfyUI.
 *
 * The one module of `effect-comfy/eval` that knows ComfyUI.
 *
 * @since 0.0.5
 */
import { Array, Context, Effect, Option, Record, Schema, String } from "effect"
import { ComfyClient } from "../ComfyClient.ts"
import type {
  ComfyRequestError,
  PromptNotFound,
  PromptValidationError,
  RunFailed,
  RunInterrupted
} from "../ComfyError.ts"
import * as ComfySchema from "../ComfySchema.ts"
import { ComfyUploads } from "../ComfyUploads.ts"
import { mimeTypeOf } from "../internal/media.ts"
import { checkApi } from "../internal/checkWorkflow.ts"
import { checkedByHandler } from "../internal/jsonValue.ts"
import * as ApiWorkflow from "../workflow/ApiWorkflow.ts"
import * as Artifact from "./Artifact.ts"
import { NotOneImage, StoreError } from "./EvalError.ts"
import * as Step from "./Step.ts"

/**
 * Stands for what a picture depends on that its workflow does not say, such as
 * the version of a custom node. With another value here, every workflow is sent
 * to ComfyUI again.
 *
 * A model counts only by its file name, here and in ComfyUI, which keeps the
 * results of earlier runs and does not look whether a model file changed. So
 * give each training of a model a file name of its own. When one was replaced
 * under its name, restart ComfyUI (in a pool, each one that ran the old model)
 * and provide another value here: with the value alone, ComfyUI can answer
 * with the old model's pictures, and they are kept as the new one's.
 *
 * @since 0.0.5
 * @category references
 */
export const Revision: Context.Reference<string> = Context.Reference("effect-comfy/eval/ComfyEval/Revision", {
  defaultValue: () => ""
})

/**
 * The images a render gave, by the id of the node that gave them. Previews
 * count too: name a node to `image` to leave them out.
 *
 * @since 0.0.5
 * @category models
 */
export const Rendered = Schema.Struct({
  nodes: Schema.Record(Schema.String, Schema.Array(Artifact.Artifact))
})

/**
 * @since 0.0.5
 * @category models
 */
export type Rendered = typeof Rendered.Type

/**
 * What a render fails with: what `Run` does.
 *
 * @since 0.0.5
 * @category errors
 */
export type RenderError = ComfyRequestError | PromptNotFound | PromptValidationError | RunFailed | RunInterrupted

type Around = <A>(run: Effect.Effect<A, RenderError>) => Effect.Effect<A, RenderError | StoreError>

// How a call sends its workflow. Not part of its payload, since the pictures don't depend on it.
class Sending extends Context.Service<Sending, { readonly around: Around }>()("effect-comfy/eval/ComfyEval/Sending") {}

// Titles and file names don't change a picture, so they are the same for all.
const withoutNames = (workflow: ApiWorkflow.ApiWorkflow): ApiWorkflow.ApiWorkflow =>
  Record.map(workflow, ({ _meta, ...node }) => ({
    ...node,
    inputs: Record.map(node.inputs, (value, name) => (name === "filename_prefix" ? "eval/render" : value))
  }))

const renderStep = Step.make("comfy-render", {
  version: 1,
  payload: { workflow: checkedByHandler(ApiWorkflow.ApiWorkflow), revision: Schema.String },
  success: Rendered,
  run: Effect.fnUntraced(function* ({ workflow }) {
    const comfy = yield* ComfyClient
    const { around } = yield* Sending
    const outputs = yield* around(ComfySchema.outputsOf(comfy("Run", { workflow })))
    const nodes = yield* Effect.forEach(Record.keys(outputs), (nodeId) =>
      Effect.map(
        Effect.forEach(
          ComfySchema.imagesOf(outputs, { nodeId }),
          Effect.fnUntraced(function* (ref) {
            const bytes = yield* comfy("GetImage", ref)
            return yield* Artifact.put(bytes, mimeTypeOf(bytes, ref.filename))
          })
        ),
        (images) => [nodeId, images] as const
      )
    )
    // A pool of several servers has no one version to give.
    const stats = yield* Effect.option(comfy("GetSystemStats"))
    const version = Option.flatMapNullishOr(stats, ({ system }) => system.comfyui_version)
    yield* Effect.forEach(Option.toArray(version), (found) => Step.annotate("comfyui", found), { discard: true })
    return { nodes: Record.filter(Record.fromEntries(nodes), (images) => Array.isReadonlyArrayNonEmpty(images)) }
  })
})

// Checked here too, since the names are taken out before the call sees the workflow.
const send = (workflow: ApiWorkflow.ApiWorkflow, around: Around) =>
  checkApi(workflow).pipe(
    Effect.andThen(Revision),
    Effect.flatMap((revision) => renderStep({ workflow: withoutNames(workflow), revision })),
    Effect.provideService(Sending, { around })
  )

/**
 * Runs an API-format workflow and keeps its images, or gives those it kept for
 * an equal one. The workflow may come from `Template`, the typed builder or a
 * file, and any `ComfyClient` may run it: one ComfyUI, a host or a pool.
 *
 * - Titles (`_meta`) and `filename_prefix` don't count, and ComfyUI saves the
 *   files under `eval/` in its output folder. `Revision` does count.
 * - ComfyUI's version is noted with the result (`comfyui` in a report's
 *   steps), except on a pool of several servers.
 * - ComfyUI writes the workflow into the images it saves, so two workflows give
 *   different files even when the pictures are equal.
 *
 * @since 0.0.5
 * @category steps
 */
export const render = (
  workflow: ApiWorkflow.ApiWorkflow
): Effect.Effect<Rendered, RenderError | StoreError, ComfyClient | Step.StepCache | Artifact.Artifacts> =>
  send(workflow, (run) => run)

const extensionPattern = /^[0-9a-z]+$/u

// The name `ComfyUploads` gives a file: its hash, and the extension that goes with its type.
const uploadName = ({ hash, mediaType }: Artifact.Artifact): string => {
  const subtype = Option.getOrElse(Array.last(String.split(mediaType, "/")), () => "")
  const extension = subtype === "jpeg" ? "jpg" : subtype
  return extensionPattern.test(extension) ? `${hash}.${extension}` : hash
}

/**
 * Like `render`, for a workflow that takes files, such as a photo to edit.
 * `build` makes the workflow from the name each file will have in ComfyUI's
 * input folder, which is known before anything is sent. The files are sent
 * only when there is something to render, and again when ComfyUI lost them
 * (`ComfyUploads`).
 *
 * @since 0.0.5
 * @category steps
 */
export const renderWith = Effect.fnUntraced(function* <const Name extends string, E, R>(
  files: Readonly<Record<Name, Artifact.Artifact>>,
  build: (names: Readonly<Record<Name, string>>) => Effect.Effect<ApiWorkflow.ApiWorkflow, E, R>
) {
  const uploads = yield* ComfyUploads
  const artifacts = yield* Artifact.Artifacts
  const workflow = yield* build(Record.map(files, (file) => uploadName(file)))
  const upload = Effect.fnUntraced(function* (file: Artifact.Artifact) {
    const expected = uploadName(file)
    const kept = ComfySchema.filePath(yield* uploads.upload(yield* artifacts.get(file), { filename: expected }))
    return kept === expected
      ? kept
      : yield* new StoreError({
          message: `ComfyUI keeps ${expected} as ${kept}: is its media type (${file.mediaType}) right?`
        })
  })
  return yield* send(workflow, (run) =>
    uploads.retryStale(
      Effect.andThen(
        Effect.forEach(Record.values(files), (file) => upload(file), { discard: true }),
        run
      )
    )
  )
})

/**
 * The one image of a render, or of the node named. Fails when there is none or
 * more than one, rather than judge a preview by mistake.
 *
 * @since 0.0.5
 * @category utils
 */
export const image = (rendered: Rendered, nodeId?: string): Effect.Effect<Artifact.Artifact, NotOneImage> => {
  const images =
    nodeId === undefined
      ? Array.flatten(Record.values(rendered.nodes))
      : Option.getOrElse(Record.get(rendered.nodes, nodeId), () => [])
  const [only, ...others] = images
  return only === undefined || Array.isReadonlyArrayNonEmpty(others)
    ? Effect.fail(new NotOneImage({ nodeId, nodes: Record.map(rendered.nodes, (given) => given.length) }))
    : Effect.succeed(only)
}
