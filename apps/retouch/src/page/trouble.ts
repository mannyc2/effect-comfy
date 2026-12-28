/**
 * What went wrong with a try, and what to do about it, in plain words.
 *
 * @since 0.0.0
 */
import { Array, Match, Option, Predicate, Record, Schema, String } from "effect"
import { ComfyError } from "effect-comfy"
import type { EditorWorkflow, Template } from "effect-comfy/workflow"
import type { BenchBroke } from "./Studio.ts"

/**
 * What happened, and what would help.
 *
 * @since 0.0.0
 * @category models
 */
export const Trouble = Schema.Struct({ what: Schema.String, help: Schema.String })

/**
 * @since 0.0.0
 * @category models
 */
export type Trouble = typeof Trouble.Type

/**
 * The try ended without a picture: the workflow has nothing that saves one.
 *
 * @since 0.0.0
 * @category errors
 */
export class NoPicture extends Schema.TaggedError<NoPicture, { readonly brand: unique symbol }>()("NoPicture", {}) {}

type RunError =
  | ComfyError.ComfyRequestError
  | ComfyError.PromptNotFound
  | ComfyError.PromptValidationError
  | ComfyError.RunFailed
  | ComfyError.RunInterrupted
  | ComfyError.WorkflowNotFound
  | EditorWorkflow.ConversionFailed
  | Template.TemplateInvalid

const said = (what: string, help: string): Trouble => ({ what, help })

const refused = (error: ComfyError.PromptValidationError): Trouble => {
  const [missing] = ComfyError.missingNodeClasses(error)
  if (missing !== undefined) {
    return said(
      "This ComfyUI lacks a node that the workflow uses",
      `Install the custom node with "${missing.classType}", or choose another workflow.`
    )
  }
  const [choice] = ComfyError.invalidChoices(error)
  if (choice !== undefined) {
    return said(
      "The workflow names a model that this ComfyUI doesn't have",
      `Open the workflow in ComfyUI and choose one you have for "${choice.inputName}".`
    )
  }
  const [first] = Array.flatMap(Record.values(error.nodeErrors ?? {}), ({ errors }) => errors)
  return said(
    "ComfyUI refused the workflow",
    first === undefined ? error.message : `${first.message}: ${first.details}`
  )
}

const MEBIBYTES: Record.ReadonlyRecord<string, number> = { b: 1 / 1024 / 1024, k: 1 / 1024, m: 1, g: 1024 }

// An amount of memory that PyTorch names in its message, in MiB: "2.00 MiB", "22.66 GiB".
const amountIn = (message: string, named: RegExp): Option.Option<number> =>
  Option.flatMap(String.match(message, named), ([, count, unit]) =>
    Option.map(Record.get(MEBIBYTES, String.toLowerCase(unit ?? "")), (each) => Number(count) * each)
  )

// PyTorch says "out of memory" too when the card has gigabytes free and gives none of it. A smaller part wouldn't help
// then.
const outOfMemory = ({ exceptionType, message }: ComfyError.RunFailed): Trouble => {
  if (exceptionType === "MemoryError") {
    return said(
      "The computer ran out of memory",
      "Close something on the computer that ComfyUI runs on, and try again."
    )
  }
  const asked = amountIn(message, /(?:Requested\s*:|Tried to allocate)\s*([\d.]+)\s*([bkmg])/iu)
  const free = amountIn(message, /(?:Free \(according to CUDA\)\s*:|of which)\s*([\d.]+)\s*([bkmg])/iu)
  return Option.match(
    Option.filter(Option.all([asked, free]), ([wanted, there]) => there > Math.max(4096, 2 * wanted)),
    {
      onNone: () =>
        said("The graphics card ran out of memory", "Mark a smaller part, or close what else uses the card."),
      onSome: ([, there]) =>
        said(
          `ComfyUI got no memory from the graphics card, though ${Math.floor(there / 1024)} GB of it is free`,
          "The computer itself may be short of memory. Close something and try again. If that doesn't help, start ComfyUI again."
        )
    }
  )
}

/**
 * A failed try in plain words: what happened, then what would help.
 *
 * @since 0.0.0
 * @category describing
 */
export const troubleOf = (error: RunError | BenchBroke | NoPicture): Trouble =>
  Match.valueTags(error, {
    ComfyRequestError: ({ message, reason }) =>
      Predicate.isTagged(reason, "ComfyUnreachable")
        ? said("ComfyUI doesn't answer", "See whether it still runs, then try again.")
        : said("ComfyUI could not do what was asked", message),
    PromptValidationError: (invalid) => refused(invalid),
    TemplateInvalid: ({ message }) => said("The workflow can't be filled in", message),
    ConversionFailed: ({ message }) => said("The workflow can't be read", message),
    WorkflowNotFound: () => said("The workflow is gone", "Start the app again with one that is there."),
    PromptNotFound: () => said("ComfyUI forgot this try", "It was started again in between. Try again."),
    RunInterrupted: () => said("Stopped in ComfyUI", "Try again when you like."),
    RunFailed: (failure) =>
      ComfyError.isOutOfMemory(failure)
        ? outOfMemory(failure)
        : said(`"${failure.classType ?? "A node"}" broke`, failure.message),
    BenchBroke: ({ message }) => said("The page could not work with the picture", message),
    NoPicture: () => said("The workflow gave no picture", "It needs a node that saves its result.")
  })
