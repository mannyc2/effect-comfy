/** The files of a workflow that someone opened. Nobody says how large theirs are. */
import { Array, Option, Record } from "effect"
import type { ModelFile } from "../data/RecipePage.ts"
import type { KnownFiles } from "../describe/family.ts"
import { bytesEach } from "./makers.ts"

/** Those of a family have as many weights as each other, and differ in what each of them takes. */
export const sizedLike = (
  models: ReadonlyArray<ModelFile>,
  family: string | undefined,
  known: KnownFiles
): ReadonlyArray<ModelFile> => {
  const like = Array.findFirst(
    Record.values(known),
    (each) => family !== undefined && each.family === family && each.bytes !== undefined
  )
  return Array.map(models, (model) =>
    model.bytes !== undefined || !/^(?:checkpoints|diffusion_models|unet)$/.test(model.folder)
      ? model
      : {
          ...model,
          ...Option.match(like, {
            onNone: () => ({}),
            onSome: ({ bytes = 0, file }) => ({
              bytes: Math.round((bytes / bytesEach(file)) * bytesEach(model.file)),
              isGuess: true as const
            })
          })
        }
  )
}
