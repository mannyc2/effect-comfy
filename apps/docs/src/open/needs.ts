/** What a workflow needs beside ComfyUI and its models: custom nodes, and files to start from. */
import { Array, Option, Record, Schema, String, Predicate } from "effect"
import type { EditorWorkflow } from "effect-comfy/workflow"
import type { Pack } from "../data/Opened.ts"
import type { Api } from "../estimate/settings.ts"

const decodeOrigin = Schema.decodeUnknownOption(
  Schema.Struct({ cnr_id: Schema.optional(Schema.String), aux_id: Schema.optional(Schema.String) })
)

const nodesIn = (editor: EditorWorkflow.EditorWorkflow): ReadonlyArray<EditorWorkflow.Node> =>
  Array.flatMap([editor, ...(editor.definitions?.subgraphs ?? [])], ({ nodes }) => nodes)

const packed = (name: string, url: string) => ({ name, url })

/** Where the file says that a node came from. */
const originOf = ({ properties }: EditorWorkflow.Node) =>
  Option.flatMap(decodeOrigin(properties), ({ aux_id: repository, cnr_id: id }) =>
    id !== undefined && id !== "comfy-core"
      ? Option.some(packed(id, `https://registry.comfy.org/nodes/${encodeURIComponent(id)}`))
      : repository !== undefined && /^[\w.-]+\/[\w.-]+$/.test(repository)
        ? Option.some(
            packed(
              Option.getOrElse(Array.last(String.split(repository, "/")), () => repository),
              `https://github.com/${repository}`
            )
          )
        : Option.none()
  )

/** The packs that nodes of these classes are from, and the classes of which the file doesn't say it. */
export const packsOf = (editor: EditorWorkflow.EditorWorkflow, unknown: ReadonlyArray<string>) => {
  const nodes = Array.filter(nodesIn(editor), ({ type }) => Array.contains(unknown, type))
  const told = Array.getSomes(
    Array.map(nodes, (node) => Option.map(originOf(node), (origin) => ({ ...origin, type: node.type })))
  )
  const packs = Array.map(Record.values(Array.groupBy(told, ({ name }) => name)), (same): Pack => {
    const [{ name, url }] = same
    return { name, url, classes: Array.dedupe(Array.map(same, ({ type }) => type)) }
  })
  const known = Array.map(told, ({ type }) => type)
  return { packs, strays: Array.filter(unknown, (type) => !Array.contains(known, type)) }
}

const readers: Readonly<Record<string, string>> = {
  LoadImage: "image",
  LoadImageMask: "image",
  LoadImageOutput: "image",
  LoadVideo: "file",
  VHS_LoadVideo: "video",
  LoadAudio: "audio",
  Load3D: "model_file"
}

/** The files that a workflow reads from ComfyUI's `input` folder. */
export const inputsOf = (workflow: Api): ReadonlyArray<string> =>
  Array.dedupe(
    Array.getSomes(
      Array.map(Record.values(workflow), ({ class_type: name, inputs }) =>
        Option.filter(
          Option.flatMap(Record.get(readers, name), (key) => Record.get(inputs, key)),
          (file): file is string => Predicate.isString(file) && file !== ""
        )
      )
    )
  )
