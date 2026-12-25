/**
 * What is wrong with a workflow or a file, in the words of the library, as the
 * page of `comfy app` shows it: with the input it is about, and what that takes.
 */
import { Array, Match, Option, type PlatformError, Record, type Schema } from "effect"
import { ComfyError } from "effect-comfy"
import { EditorWorkflow, type PngMetadata, Template } from "effect-comfy/workflow"
import type { Trouble } from "./contract/AppSchema.ts"

// Some problems have the address of their input, and others its node and its name.
const placeOf = (problem: Template.Problem | EditorWorkflow.Problem): Pick<Trouble, "address" | "nodeId"> => ({
  address:
    "address" in problem ? problem.address : "input" in problem ? `${problem.nodeId}.${problem.input}` : undefined,
  nodeId: "nodeId" in problem ? problem.nodeId : undefined
})

/** A problem of a workflow. */
export const troubleOf = (problem: Template.Problem): Trouble => ({
  ...placeOf(problem),
  message: Template.describeProblem(problem),
  choices:
    Template.Problem.guards.UnknownChoice(problem) && !Template.Choices.guards.Many(problem.choices)
      ? problem.choices.choices
      : undefined
})

/** Why the library or ComfyUI refused a workflow. */
export const troublesOf = (
  error: Template.TemplateInvalid | EditorWorkflow.ConversionFailed | ComfyError.PromptValidationError
): ReadonlyArray<Trouble> =>
  Match.valueTags(error, {
    TemplateInvalid: ({ problems }) => Array.map(problems, (problem) => troubleOf(problem)),
    ConversionFailed: ({ problems }) =>
      Array.map(problems, (problem) => ({
        ...placeOf(problem),
        message: EditorWorkflow.describeProblem(problem)
      })),
    PromptValidationError: (invalid) =>
      Array.match(ComfyError.validationIssues(invalid), {
        onEmpty: () => [{ message: ComfyError.formatValidationError(invalid) }],
        onNonEmpty: (issues) =>
          Array.map(issues, ({ details, extraInfo: { inputName }, message, nodeId }) => ({
            // The details are often no more than the name of the input.
            message: details === "" || details === inputName ? message : `${message}: ${details}`,
            address: inputName === undefined ? undefined : `${nodeId}.${inputName}`,
            nodeId
          }))
      })
  })

// What keeps a file from being read most often.
const fileTroubles: Readonly<Record<string, string>> = {
  NotFound: "There is no such file",
  PermissionDenied: "Permission denied",
  BadResource: "This is not a file"
}

/**
 * Why nothing was read from a file. The first two errors have a text of their
 * own that is not for the page: one has the file's path, the other all that is
 * in the file.
 */
export const unreadable = (
  error: PlatformError.PlatformError | Schema.SchemaError | PngMetadata.InvalidPng
): string =>
  Match.valueTags(error, {
    PlatformError: ({ reason }) =>
      Option.getOrElse(Record.get(fileTroubles, reason._tag), () => "The file cannot be read"),
    SchemaError: () => "This is not JSON, or not of the form it should have",
    InvalidPng: ({ message }) => message
  })
