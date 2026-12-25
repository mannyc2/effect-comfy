/** The model files that a workflow loads: where in ComfyUI each goes, and where the workflow says to get it. */
import { Array, Option, Predicate, Record, Schema, String } from "effect"
import type { EditorWorkflow } from "effect-comfy/workflow"
import type { ModelFile } from "../data/RecipePage.ts"
import type { Api } from "../estimate/settings.ts"

// ComfyUI's folder for the file that an input of this name takes.
const folders: Readonly<Record<string, string>> = {
  ckpt_name: "checkpoints",
  unet_name: "diffusion_models",
  clip_name: "text_encoders",
  clip_name1: "text_encoders",
  clip_name2: "text_encoders",
  clip_name3: "text_encoders",
  vae_name: "vae",
  lora_name: "loras",
  control_net_name: "controlnet",
  model_name: "upscale_models",
  style_model_name: "style_models",
  name: "model_patches"
}

const Download = Schema.Struct({ name: Schema.String, url: Schema.String, directory: Schema.String })
type Download = typeof Download.Type

const decode = Schema.decodeUnknownOption(
  Schema.Struct({ properties: Schema.Struct({ models: Schema.Array(Schema.Unknown) }) })
)
const decodeDownload = Schema.decodeUnknownOption(Download)

// The nodes of a subgraph are deeper in the file than the others.
const downloadsIn = (value: unknown): ReadonlyArray<Download> => {
  const own = Option.match(decode(value), {
    onNone: () => [],
    onSome: ({ properties: { models } }) => Array.getSomes(Array.map(models, (each) => decodeDownload(each)))
  })
  const inner = Array.isArray(value) ? value : Predicate.isObject(value) ? Record.values(value) : []
  return [...own, ...Array.flatMap(inner, (each) => downloadsIn(each))]
}

/** The name of a file without its folder. */
const nameOf = (file: string): string => Option.getOrElse(Array.last(String.split(file, /[\\/]/)), () => file)

const isModel = (value: unknown): value is string =>
  Predicate.isString(value) && /\.(?:safetensors|sft|ckpt|pth|pt|gguf)$/.test(value)

export const modelsOf = (api: Api, editor: EditorWorkflow.EditorWorkflow): ReadonlyArray<ModelFile> => {
  const downloads = Record.fromEntries(Array.map(downloadsIn(editor), (each) => [each.name, each] as const))
  const loaded = Array.flatMap(Record.values(api), ({ inputs }) =>
    Array.flatMap(Record.toEntries(inputs), ([input, value]) => (isModel(value) ? [{ input, file: value }] : []))
  )
  return Array.map(
    Array.dedupeWith(loaded, (a, b) => a.file === b.file),
    ({ file, input }) => {
      const download = Record.get(downloads, nameOf(file))
      return {
        file,
        folder: Option.getOrElse(
          Option.orElse(
            Option.map(download, ({ directory }) => directory),
            () => Record.get(folders, input)
          ),
          () => ""
        ),
        // It is a link on the page, and the file is anybody's.
        ...Record.getSomes({
          url: Option.filter(
            Option.map(download, ({ url }) => url),
            (url) => /^https?:\/\//i.test(url)
          )
        })
      }
    }
  )
}
