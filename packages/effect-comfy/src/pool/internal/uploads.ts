/**
 * The files a run's values may name, so that under `storage: "local"` the
 * uploads a run loads are copied to the backend that runs it.
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { Mime } from "effect/http"
import { fileRef, type ImageRef } from "../../ComfySchema.ts"
import { splitName } from "../../internal/files.ts"
import * as Workflow from "../../workflow/Workflow.ts"

// A request is untrusted: past this many values, it is not read at all.
const MAX_VALUES = 10_000

// An API node's input wired to another node's output: `[node id, output index]`.
const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int]))

/**
 * What a write sends that may name files uploaded earlier: a workflow, in
 * either format, and a template's params.
 */
export interface FileSources {
  readonly workflow?: Workflow.Workflow | undefined
  readonly params?: Readonly<Record<string, unknown>> | undefined
  /** Whether other values may take the place of the workflow's own, so that it may name files that are not loaded. */
  readonly isChanged?: boolean
}

// The values a workflow gives its nodes: an editor node's widget values, its
// subgraphs' included, or an API node's inputs without its links. Titles,
// class names and ids name no file.
const nodeValues = (workflow: Workflow.Workflow): ReadonlyArray<unknown> =>
  Workflow.isEditor(workflow)
    ? Array.flatMap([workflow, ...(workflow.definitions?.subgraphs ?? [])], ({ nodes }) =>
        Array.flatMap(nodes, (node) => [node.widgets_values, node.widgets_values_named])
      )
    : Array.flatMap(Record.values(workflow), (node) =>
        Array.filter(Record.values(node.inputs), (value) => !isLink(value))
      )

// Every string in `roots`, however deeply nested, or none past `MAX_VALUES`
// values: a file left unread could be on another backend, so a partial list
// would name the wrong one.
const stringsIn = (roots: ReadonlyArray<unknown>): Option.Option<ReadonlyArray<string>> => {
  if (roots.length > MAX_VALUES) {
    return Option.none()
  }
  const found: Array<string> = []
  const pending: Array<unknown> = [...roots]
  let queued = pending.length
  while (Array.isArrayNonEmpty(pending)) {
    const value = pending.pop()
    if (Predicate.isString(value)) {
      found.push(value)
      continue
    }
    const children = Array.isArray(value) ? value : Predicate.isObject(value) ? Record.values(value) : []
    queued += children.length
    if (queued > MAX_VALUES) {
      return Option.none()
    }
    pending.push(...children)
  }
  return Option.some(found)
}

// As `ComfySchema.fileRef` splits a path.
const separator = /[/\\]/

// ComfyUI joins a subfolder onto its folder as a path, so `pets/`, `pets` and
// `./pets//` are one folder; an upload's answer echoes the subfolder as sent.
const canonicalSubfolder = (subfolder: string): string =>
  Array.join(
    Array.filter(String.split(subfolder, separator), (part) => !String.isEmpty(part) && part !== "."),
    "/"
  )

/**
 * `ref` with its whole folder in `subfolder`, written one way, and without any
 * per-run asset `id`, so that the pool keys each file once.
 */
export const canonicalRef = (ref: ImageRef): ImageRef => {
  const { filename, subfolder, type } = splitName(ref)
  return { filename, subfolder: canonicalSubfolder(subfolder), type }
}

/** Each file of `refs` once. */
export const filesOf = (refs: ReadonlyArray<ImageRef>): ReadonlyArray<ImageRef> =>
  Array.dedupe(Array.map(refs, (ref) => canonicalRef(ref)))

/**
 * The file `value` names when an input that loads a file holds it, as ComfyUI
 * reads it: `<subfolder>/<filename>`, with an optional folder suffix.
 */
export const fileRefOf = (value: string): Option.Option<ImageRef> =>
  Option.liftPredicate(fileRef(value), ({ filename }) => !String.isEmpty(filename))

// What ComfyUI's nodes load from its input folder, by its type, or by its extension when Effect knows no type for it.
const loadedType = /^(?:audio|image|model|video)\//u
const loadedExtension =
  /\.(?:aiff?|avi|fbx|flac|flv|hdr|ico|ksplat|latent|m4v|mka|mkv|ply|psd|splat|spz|tga|usdz|wma|wmv)$/iu

/**
 * Whether a value that names `ref` is worth asking the backends about when the
 * pool has no record of the file. An output or temp file is: its suffix says that
 * it is one. Of the others, most are a prompt, a sampler or a model's name, so
 * only one with the extension of a picture, a video, a sound or a 3D model is.
 */
export const isAskedFor = ({ filename, type }: ImageRef): boolean =>
  type !== "input" ||
  loadedExtension.test(filename) ||
  (String.includes(filename, ".") && Option.exists(Mime.getType(filename), (mimeType) => loadedType.test(mimeType)))

/**
 * The files `sources` may name, or none when they hold more values than the
 * pool reads.
 */
export const filesNamedBy = ({ params = {}, workflow }: FileSources): Option.Option<ReadonlyArray<ImageRef>> =>
  Option.map(stringsIn([...(workflow === undefined ? [] : nodeValues(workflow)), ...Record.values(params)]), (texts) =>
    filesOf(Array.getSomes(Array.map(Array.dedupe(texts), (value) => fileRefOf(value))))
  )
