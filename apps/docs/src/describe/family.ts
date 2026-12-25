/** The model that a workflow is built around, by the files that it loads. */
import { Array, Option, Order, Record, Schema, String } from "effect"
import { ModelFile } from "../data/RecipePage.ts"

/** A model file that a workflow of the collection loads. */
export const KnownFile = Schema.Struct({
  ...ModelFile.fields,
  /** For one that makes the picture, whose it is, as the gallery calls it. */
  family: Schema.optionalKey(Schema.String)
})
export type KnownFile = typeof KnownFile.Type

/** By their names without a folder. */
export const KnownFiles = Schema.Record(Schema.String, KnownFile)
export type KnownFiles = typeof KnownFiles.Type

/** The name of a file without its folder. */
export const baseOf = (file: string): string => Option.getOrElse(Array.last(String.split(file, /[\\/]/)), () => file)

const isMain = ({ folder }: ModelFile): boolean => /^(?:checkpoints|diffusion_models|unet)$/.test(folder)

// What people call their files. A name that says several, such as `flux_xl`, is of the first.
const names: ReadonlyArray<readonly [family: string, name: RegExp]> = [
  ["Wan2.2", /wan.?2[._]?2/i],
  ["Wan2.1", /wan.?2[._]?1|(?:^|[-_])wan(?:[-_]|video)/i],
  ["LTX-2", /ltx.?2/i],
  ["LTX", /ltx/i],
  ["Hunyuan Video", /hunyuan.?video/i],
  ["HiDream", /hidream/i],
  ["Qwen-Image-Edit", /qwen.?image.?edit/i],
  ["Qwen-Image", /qwen.?image/i],
  ["Z-Image-Turbo", /z.?image.?turbo/i],
  ["Z-Image", /z.?image/i],
  ["FLUX.1 Kontext", /kontext/i],
  ["FLUX.2", /flux.?2/i],
  ["FLUX.1", /flux/i],
  ["SD3.5", /sd.?3[._]?5|sd3/i],
  ["SVD", /svd/i],
  ["SDXL", /xl|pony|illustrious|noob|animagine/i],
  [
    "SD1.5",
    /v1-5|sd.?v?1[._-]?5|dreamshaper_?[5-8]|realisticvision|epicrealism|revanimated|majicmix|deliberate|counterfeit|meinamix|absolutereality|anything/i
  ]
]

const named = (file: string): Option.Option<string> =>
  Option.map(
    Array.findFirst(names, ([, name]) => name.test(file)),
    ([family]) => family
  )

// What goes with a model often has its name too.
const isBeside = (file: string): boolean => /vae|lora|control|adapter|motion|clip|t5|upscal|esrgan|encoder/i.test(file)

const filesOf = (all: ReadonlyArray<ModelFile>) => Array.map(all, ({ file }) => baseOf(file))

export const familyOf = (models: ReadonlyArray<ModelFile>, known: KnownFiles): Option.Option<string> => {
  const main = filesOf(Array.filter(models, (each) => isMain(each)))
  // A custom node can call its input anything, so nobody knows the folder of its file.
  const other = filesOf(Array.filter(models, ({ file, folder }) => folder === "" && !isBeside(file)))
  return Option.firstSomeOf([
    ...Array.map([...main, ...other], (file) =>
      Option.flatMap(Record.get(known, file), ({ family }) => Option.fromUndefinedOr(family))
    ),
    ...Array.map([...main, ...other], (file) => named(file))
  ])
}

/** What the collection tells of files, from the files of each of its workflows. */
export const knownFiles = (
  recipes: ReadonlyArray<{ readonly family: Option.Option<string>; readonly models: ReadonlyArray<ModelFile> }>
): KnownFiles => {
  const loaded = Array.flatMap(recipes, ({ family, models }) => Array.map(models, (model) => ({ model, family })))
  return Record.map(
    Array.groupBy(loaded, ({ model }) => baseOf(model.file)),
    (same): KnownFile => {
      const [first] = same
      const withUrl = Array.findFirst(same, ({ model }) => model.url !== undefined)
      const families = Array.getSomes(Array.map(same, ({ family }) => family))
      const counts = Record.map(
        Array.groupBy(families, (name) => name),
        (each) => each.length
      )
      const most = Array.head(Array.sortWith(Record.toEntries(counts), ([, count]) => -count, Order.Number))
      return {
        ...Option.getOrElse(withUrl, () => first).model,
        ...Record.getSomes({
          family: Option.filter(
            Option.map(most, ([name]) => name),
            () => isMain(first.model)
          )
        })
      }
    }
  )
}

/** With the folder and the address that the collection has for a file of which the workflow doesn't say them. */
export const completed = (models: ReadonlyArray<ModelFile>, known: KnownFiles): ReadonlyArray<ModelFile> =>
  Array.map(models, (model) =>
    Option.match(Record.get(known, baseOf(model.file)), {
      onNone: () => model,
      onSome: ({ bytes, folder, url }) => ({
        ...(bytes !== undefined && { bytes }),
        ...model,
        folder: model.folder === "" ? folder : model.folder,
        ...((model.url ?? url) !== undefined && { url: model.url ?? url })
      })
    })
  )
