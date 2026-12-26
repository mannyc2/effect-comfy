/**
 * Workflows as `run` and `mcp` take them: a file, `saved:<path>` or
 * `gallery:<name>`.
 */
import { Effect, FileSystem, Option, Path, Schema, String } from "effect"
import { Argument, Flag } from "effect/cli"
import { ComfySchema } from "effect-comfy"
import { ApiWorkflow, EditorWorkflow, PngMetadata, Template } from "effect-comfy/workflow"
import { about } from "./unusable.ts"
import { Contents, contentsOf, decodeWorkflow } from "./workflowFile.ts"

/** The path of a workflow saved in ComfyUI. */
export const decodeWorkflowPath = Schema.decodeUnknownEffect(ComfySchema.WorkflowPath)
const decodeGalleryName = Schema.decodeUnknownEffect(ComfySchema.GalleryName)
const decodeSettings = Schema.decodeUnknownEffect(Schema.fromJsonString(Template.Settings))

/** What follows a prefix such as `saved:`, in text that starts with it. */
export const stripPrefix =
  (prefix: string) =>
  (text: string): Option.Option<string> =>
    String.startsWith(text, prefix) ? Option.some(String.slice(text, prefix.length)) : Option.none()

/** Whether the files that ComfyUI saves hold the workflow, as those of its editor do. */
export const embedFlag = Flag.Boolean("embed").pipe(
  Flag.withDescription(
    "Keep a workflow in the editor's format in the files that ComfyUI saves, notes and all, so that its editor opens it from them (default; --no-embed leaves just the prompt)"
  ),
  Flag.withDefault(true)
)

/** The `extraData` of a run whose files are to hold the prompt alone. */
export const withoutWorkflow = { extra_pnginfo: {} }

// `gallery:<name>`, or `gallery:<custom node>/<name>` split at the first `/`.
const galleryParts = (rest: string): { readonly module: string | undefined; readonly name: string } =>
  Option.match(String.indexOf(rest, "/"), {
    onNone: () => ({ module: undefined, name: rest }),
    onSome: (slash) => ({ module: String.slice(rest, 0, slash), name: String.slice(rest, slash + 1) })
  })

// What ComfyUI ran to make the image. One that shows the workflow itself, from
// `comfy draw` or the editor's own export, holds the graph alone.
const readPng = Effect.fnUntraced(function* (bytes: Uint8Array) {
  const hasRun = Option.isSome(yield* PngMetadata.text(bytes, "prompt"))
  return yield* Option.match(hasRun ? Option.none() : yield* PngMetadata.text(bytes, "workflow"), {
    onNone: () => PngMetadata.workflow(bytes),
    onSome: (graph) => decodeWorkflow(graph)
  })
})

/**
 * A workflow file: JSON in either format, or a PNG that holds its workflow. The
 * formats are told apart afterwards.
 */
export const readWorkflowFile = Effect.fnUntraced(
  function* (file: string) {
    const fs = yield* FileSystem.FileSystem
    return yield* Contents.$match(yield* contentsOf(yield* fs.readFile(file)), {
      Json: ({ workflow }) => Effect.succeed(workflow),
      Png: ({ bytes }) => readPng(bytes)
    })
  },
  (read, file) => about(file)(read)
)

const decodeApi = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

/** The nodes of a workflow in the API format that was read from `file`. */
export const nodesIn = (file: string, workflow: unknown) => about(file)(decodeApi(workflow))

/**
 * A workflow as `run` and `mcp` take it, its name, its source for the
 * template procedures, and its settings.
 *
 * - `saved:<path>`: a workflow saved in ComfyUI.
 * - `gallery:<name>` or `gallery:<custom node>/<name>`: one from the
 *   template gallery.
 * - Anything else is a file: JSON in either format, or a PNG that ComfyUI
 *   saved, which holds its workflow.
 *
 * Settings are the file given, or for a file `<name>.template.json` beside
 * it when there is one; without either, a workflow in the editor's format
 * uses its own. `api` is the workflow when it is a file in the API format,
 * which `run` can queue as it is.
 */
export const readTemplate = Effect.fnUntraced(function* (reference: string, settingsFile: Option.Option<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const readSettings = (file: Option.Option<string>) =>
    Option.match(file, {
      onNone: () => Effect.undefined,
      onSome: (chosen) => about(chosen)(Effect.flatMap(fs.readFileString(chosen), (text) => decodeSettings(text)))
    })
  const saved = stripPrefix("saved:")(reference)
  if (Option.isSome(saved)) {
    const file = yield* about(reference)(decodeWorkflowPath(saved.value))
    return {
      name: path.basename(file, path.extname(file)),
      source: ComfySchema.TemplateSource.cases.Saved.make({ path: file }),
      settings: yield* readSettings(settingsFile),
      api: Option.none<ApiWorkflow.ApiWorkflow>()
    }
  }
  const gallery = stripPrefix("gallery:")(reference)
  if (Option.isSome(gallery)) {
    const { module, name } = galleryParts(gallery.value)
    const source = ComfySchema.TemplateSource.cases.Gallery.make({
      name: yield* about(reference)(decodeGalleryName(name)),
      module: module === undefined ? undefined : yield* about(reference)(decodeGalleryName(module))
    })
    return {
      name: source.name,
      source,
      settings: yield* readSettings(settingsFile),
      api: Option.none<ApiWorkflow.ApiWorkflow>()
    }
  }
  const extension = path.extname(reference)
  const workflow = yield* readWorkflowFile(reference)
  const beside = path.join(path.dirname(reference), `${path.basename(reference, extension)}.template.json`)
  const found = Option.isSome(settingsFile)
    ? settingsFile
    : (yield* about(beside)(fs.exists(beside)))
      ? Option.some(beside)
      : Option.none<string>()
  return {
    name: path.basename(reference, extension),
    source: ComfySchema.TemplateSource.cases.Inline.make({ workflow }),
    settings: yield* readSettings(found),
    api: EditorWorkflow.isEditorFormat(workflow) ? Option.none() : Option.some(workflow)
  }
})

/** An argument that names a workflow, as `readTemplate` reads it. */
export const workflowArgument = (name: string, description: string) =>
  Argument.String(name).pipe(Argument.withDescription(description))
