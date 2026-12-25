/** The model files of a workflow, and where in ComfyUI they go. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { Lacking } from "../comfy/Lacking.ts"
import type { ModelFile } from "../data/RecipePage.ts"
import { FileList } from "../ui/FileList.ts"
import { hostOf } from "../value/hostOf.ts"

export const Files = <M>(
  h: Html.H<M>,
  models: ReadonlyArray<ModelFile>,
  /** What a connected ComfyUI said of them, once it has. */
  yours?: Pick<Lacking, "files" | "has">
) =>
  FileList(
    h,
    Array.map(models, ({ file, folder, url }) => {
      const isMissing = yours !== undefined && Array.contains(yours.files, file)
      const isThere = !isMissing && yours !== undefined && Array.contains(yours.has, file)
      return {
        name: file,
        folder: folder === "" ? "models" : `models/${folder}`,
        href: url,
        note: url === undefined ? undefined : hostOf(url),
        ...(isMissing && { says: "Yours doesn’t have it", tone: "wrong" }),
        ...(isThere && { says: "Yours has it", tone: "good" })
      }
    })
  )
