/**
 * The files a run's values may name, so that under `storage: "local"` the
 * uploads a run loads are copied to the backend that runs it.
 */
import { Array, HashSet, Option, Predicate, Record, Schema, String } from "effect"
import { Mime } from "effect/http"
import { fileRef, type ImageRef } from "../../ComfySchema.ts"
import { splitName } from "../../internal/files.ts"
import type { ApiNode, ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"
import type * as Template from "../../workflow/Template.ts"
import * as Workflow from "../../workflow/Workflow.ts"

// A request is untrusted: past this many values, it is not read at all.
const MAX_VALUES = 10_000

// An API node's input wired to another node's output: `[node id, output index]`.
const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int]))

/**
 * What a write sends that may name files uploaded earlier: a workflow, in
 * either format, and what a template's run gives in place of its values.
 */
export interface FileSources {
  readonly workflow?: Workflow.Workflow | undefined
  readonly params?: Readonly<Record<string, unknown>> | undefined
  /** The names of the inputs that get a file sent with the run. */
  readonly uploads?: ReadonlyArray<string> | undefined
  readonly settings?: Template.Settings | undefined
}

// An input that a run gives a value of its own, by its address or `title.input`.
interface Replaced {
  readonly name: string
  readonly isFile: boolean
}

// What comes before the first dot of an address is a node's id.
const headOf = (name: string): string => Array.headNonEmpty(String.split(name, "."))

// The values that an API workflow's nodes keep, without links. Titles, class names and ids name no file.
const keptByApi = (workflow: ApiWorkflow, replaced: ReadonlyArray<Replaced>): ReadonlyArray<unknown> => {
  const names = HashSet.fromIterable(Array.map(replaced, ({ name }) => name))
  // A name that is an address means that node's input, though another node has a title that gives the same name.
  const titles = HashSet.filter(names, (name) => !Record.has(workflow, headOf(name)))
  const isReplaced = (id: string, { _meta: meta }: ApiNode, input: string) =>
    HashSet.has(names, `${id}.${input}`) || HashSet.has(titles, `${meta?.title}.${input}`)
  return Array.flatMap(Record.toEntries(workflow), ([id, node]) =>
    Record.values(
      Record.filter(
        node.inputs,
        (value, input) => !isLink(value) && (HashSet.isEmpty(names) || !isReplaced(id, node, input))
      )
    )
  )
}

// ComfyUI's own nodes that load one picture, named by their input `image`, with the titles of their classes.
const loaders: Readonly<Record<string, string>> = {
  LoadImage: "Load Image",
  LoadImageMask: "Load Image (as Mask)"
}

// A node saved without a title has its class's, which the file does not have.
const titleOf = ({ title, type }: EditorWorkflow.Node): string =>
  title ?? Option.getOrElse(Record.get(loaders, type), () => "")

// The widget values that an editor's nodes keep, its subgraphs' included. Only
// ComfyUI's definitions say which widget of a node a value is, and a run that
// loads a file nobody asked about may load another of its name. So the only files
// left out are those of a loader that is muted or bypassed, and of one that surely
// gets another: it is in no subgraph, which may be in the run more than once, and
// the name is its address, or a title that no other node could be meant by.
const keptByEditor = (
  workflow: EditorWorkflow.EditorWorkflow,
  replaced: ReadonlyArray<Replaced>
): ReadonlyArray<unknown> => {
  const nodes = Array.filter(
    Array.flatMap([workflow, ...(workflow.definitions?.subgraphs ?? [])], (graph) => graph.nodes),
    ({ mode, type }) => !(Record.has(loaders, type) && (mode === 2 || mode === 4))
  )
  const isGiven = (node: EditorWorkflow.Node, name: string) =>
    Record.has(loaders, node.type) &&
    Array.contains(workflow.nodes, node) &&
    (name === `${node.id}.image` ||
      (name === `${titleOf(node)}.image` &&
        !Array.some(workflow.nodes, ({ id }) => `${id}` === headOf(name)) &&
        !Array.some(nodes, (other) => other !== node && String.startsWith(name, `${titleOf(other)}.`))))
  const kept = Array.filter(
    nodes,
    (node) => !Array.some(replaced, ({ isFile: isPicture, name }) => isPicture && isGiven(node, name))
  )
  return Array.flatMap(kept, (node) => [node.widgets_values, node.widgets_values_named])
}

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

const filesAmong = (values: ReadonlyArray<unknown>): Option.Option<ReadonlyArray<ImageRef>> =>
  Option.map(stringsIn(values), (texts) =>
    filesOf(Array.getSomes(Array.map(Array.dedupe(texts), (value) => fileRefOf(value))))
  )

const isFile = (value: unknown): boolean =>
  Option.exists(filesAmong([value]), (files) => Array.some(files, (file) => isAskedFor(file)))

/**
 * The files that a run of `sources` may load, or none when they hold more
 * values than the pool reads. A file that only an input the run gives another
 * value names is none of them.
 */
export const filesNamedBy = ({
  params: asked = {},
  settings,
  uploads = [],
  workflow
}: FileSources): Option.Option<ReadonlyArray<ImageRef>> => {
  // `Template.apply` takes `undefined` for a value that was not given.
  const params = Record.filter(asked, (value) => value !== undefined)
  const declared = settings?.params ?? {}
  const inputOf = (name: string) =>
    Option.match(Record.get(declared, name), { onNone: () => name, onSome: ({ input }) => input })
  const given = [
    ...Array.map(Record.toEntries(params), ([name, value]) => ({ name: inputOf(name), isFile: isFile(value) })),
    ...Array.map(uploads, (name) => ({ name: inputOf(name), isFile: true }))
  ]
  const defaults = Array.filter(
    Record.values(declared),
    ({ default: value, input }) => value !== undefined && !Array.some(given, ({ name }) => name === input)
  )
  const replaced = [
    ...given,
    ...Array.map(defaults, ({ default: value, input }) => ({ name: input, isFile: isFile(value) }))
  ]
  return filesAmong([
    ...(workflow === undefined
      ? []
      : Workflow.isEditor(workflow)
        ? keptByEditor(workflow, replaced)
        : keptByApi(workflow, replaced)),
    ...Record.values(params),
    ...Array.map(defaults, ({ default: value }) => value)
  ])
}
