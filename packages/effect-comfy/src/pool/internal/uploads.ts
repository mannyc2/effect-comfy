/**
 * The files a run's values may name, so that under `storage: "local"` the
 * uploads a run loads are copied to the backend that runs it.
 */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import { fileRef, type ImageRef } from "../../ComfySchema.ts"
import { splitName } from "../../internal/files.ts"
import { ApiNode } from "../../workflow/ApiWorkflow.ts"
import * as EditorWorkflow from "../../workflow/EditorWorkflow.ts"

// A request is untrusted: past this many values, it is not read at all.
const MAX_VALUES = 10_000

const decodeApiNode = Schema.decodeUnknownOption(ApiNode)
const decodeEditorNode = Schema.decodeUnknownOption(EditorWorkflow.Node)
// Where an editor workflow keeps its nodes, read without decoding a node, so
// that counting them costs little whatever they hold.
const decodeEditorShape = Schema.decodeUnknownOption(
  Schema.Struct({
    nodes: Schema.Array(Schema.Unknown),
    definitions: Schema.optional(
      Schema.Struct({
        subgraphs: Schema.optional(Schema.Array(Schema.Struct({ nodes: Schema.Array(Schema.Unknown) })))
      })
    )
  })
)
// An API node's input wired to another node's output: `[node id, output index]`.
const isLink = Schema.is(Schema.Tuple([Schema.String, Schema.Int]))

/**
 * What a write sends that may name files uploaded earlier: a workflow, in
 * either format, and a template's params.
 */
export interface FileSources {
  readonly workflow?: Readonly<Record<string, unknown>> | undefined
  readonly params?: Readonly<Record<string, unknown>> | undefined
}

// The values a workflow gives its nodes: an editor node's widget values, its
// subgraphs' included, or an API node's inputs without its links. Titles,
// class names and ids name no file. None past `MAX_VALUES` nodes, counted
// before any is decoded.
const nodeValues = (workflow: Readonly<Record<string, unknown>>): Option.Option<ReadonlyArray<unknown>> => {
  if (!EditorWorkflow.isEditorFormat(workflow)) {
    const nodes = Record.values(workflow)
    return nodes.length > MAX_VALUES
      ? Option.none()
      : Option.some(
          Array.flatMap(nodes, (raw) =>
            Option.match(decodeApiNode(raw), {
              onNone: () => [],
              onSome: (node) => Array.filter(Record.values(node.inputs), (value) => !isLink(value))
            })
          )
        )
  }
  return Option.match(decodeEditorShape(workflow), {
    onNone: () => Option.some([]),
    onSome: (editor) => {
      const nodes = [
        ...editor.nodes,
        ...Array.flatMap(editor.definitions?.subgraphs ?? [], (subgraph) => subgraph.nodes)
      ]
      return nodes.length > MAX_VALUES
        ? Option.none()
        : Option.some(
            Array.flatMap(nodes, (raw) =>
              Option.match(decodeEditorNode(raw), {
                onNone: () => [],
                onSome: (node) => [node.widgets_values, node.widgets_values_named]
              })
            )
          )
    }
  })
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

/**
 * The file `value` names when an input that loads a file holds it, as ComfyUI
 * reads it: `<subfolder>/<filename>`, with an optional folder suffix.
 */
export const fileRefOf = (value: string): Option.Option<ImageRef> =>
  Option.liftPredicate(fileRef(value), ({ filename }) => !String.isEmpty(filename))

/**
 * The files `sources` may name, or none when they hold more values than the
 * pool reads.
 */
export const filesNamedBy = (sources: FileSources): Option.Option<ReadonlyArray<ImageRef>> =>
  Option.flatMap(sources.workflow === undefined ? Option.some([]) : nodeValues(sources.workflow), (values) =>
    Option.map(
      stringsIn([...values, ...(sources.params === undefined ? [] : Record.values(sources.params))]),
      (strings) => Array.getSomes(Array.map(Array.dedupe(strings), (value) => fileRefOf(value)))
    )
  )
