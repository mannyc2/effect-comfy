/** The model files of a workflow, and where in ComfyUI they go. */
import { Array } from "effect"
import type { Html } from "effect/ui/html"
import type { ModelFile } from "../data/RecipePage.ts"

export const Files = <M>(
  h: Html.H<M>,
  models: ReadonlyArray<ModelFile>,
  /** Those that a connected ComfyUI hasn't, once that is known. */
  missing?: ReadonlyArray<string>
) =>
  h.ul.class("files").children(
    Array.map(models, ({ file, folder, url }) => {
      const isMissing = missing !== undefined && Array.contains(missing, file)
      return h.li
        .key(file)
        .children(
          h.span.class("file-name").children(url === undefined ? file : h.a.attr("href", url).children(file)),
          h.span
            .class("file-folder")
            .children(
              folder === "" ? "models" : `models/${folder}`,
              missing !== undefined &&
                h.span
                  .class("file-state", isMissing && "is-missing")
                  .children(isMissing ? "Yours doesn’t have it" : "Yours has it")
            )
        )
    })
  )
