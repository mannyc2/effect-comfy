/**
 * Where the files of the fake ComfyUI are: the folders it keeps images in, by
 * the paths they would have on a ComfyUI started in `/ComfyUI`.
 */
import { Array, Option, Record, Schema, String } from "effect"
import * as ComfySchema from "../../ComfySchema.ts"
import * as Python from "./python.ts"

export const outputFolder = ["ComfyUI", "output"]
export const inputFolder = ["ComfyUI", "input"]
export const modelsFolder = ["ComfyUI", "models"]

/** The parts of the paths of the folders `GET /view` serves, by the `type` that names them. */
export const comfyFolders: Readonly<Record<string, ReadonlyArray<string>>> = {
  output: outputFolder,
  input: inputFolder,
  temp: ["ComfyUI", "temp"]
}

export const pathOf = (parts: ReadonlyArray<string>) => `/${Array.join(parts, "/")}`

/**
 * Where `GET /view` looks for the file an `ImageRef` names: none for a name
 * or a subfolder it refuses.
 */
export const refPath = (ref: ComfySchema.ImageRef): Option.Option<string> => {
  if (ref.filename === "" || String.startsWith(ref.filename, "/") || String.includes(ref.filename, "..")) {
    return Option.none()
  }
  return Option.flatMap(Record.get(comfyFolders, ref.type), (folder) => {
    const parts = Python.resolve(folder, ref.subfolder)
    return Option.as(Python.within(folder, parts), pathOf([...parts, Python.basename(ref.filename)]))
  })
}

const isFolderType = Schema.is(ComfySchema.FolderType)

/** The `ImageRef` of a file in one of ComfyUI's folders, by its path. */
export const refOf = (path: string): Option.Option<ComfySchema.ImageRef> =>
  Array.findFirst(Record.toEntries(comfyFolders), ([type, folder]) => {
    const prefix = `${pathOf(folder)}/`
    if (!isFolderType(type) || !String.startsWith(path, prefix)) {
      return Option.none()
    }
    const parts = String.split(String.slice(path, prefix.length), "/")
    return Option.map(Array.last(parts), (filename) => ({
      filename,
      subfolder: Array.join(Array.dropRight(parts, 1), "/"),
      type
    }))
  })
