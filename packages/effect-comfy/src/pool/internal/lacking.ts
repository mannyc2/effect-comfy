/**
 * What a ComfyUI that refuses a prompt lacks and another of the pool may have:
 * a file, which the pool copies there, or a node class or a model, for which the
 * prompt goes on to the next. The backends of a pool need not have the same
 * models and node packs, and none says beforehand what it lacks.
 */
import { Array, Option, Predicate, Schema } from "effect"
import {
  invalidChoices,
  isMissingInputFile,
  isMissingNodeClass,
  missingInputFiles,
  type NodeIssue,
  PromptValidationError,
  validationIssues
} from "../../ComfyError.ts"
import type { ImageRef } from "../../ComfySchema.ts"
import { ConversionFailed } from "../../workflow/EditorWorkflow.ts"
import { TemplateInvalid } from "../../workflow/Template.ts"
import { WorkflowProblem } from "../../workflow/WorkflowProblem.ts"
import { fileRefOf, filesOf, isAskedFor } from "./uploads.ts"

const isRejected = Schema.is(PromptValidationError)
/** Whether a workflow could not be made into a prompt for the backend that was asked. */
export const isUnreadable = Schema.is(Schema.Union([TemplateInvalid, ConversionFailed]))
// A name that means nothing on one backend can mean an input of the node's version on the next.
const isChoiceOrName = WorkflowProblem.isAnyOf(["UnknownChoice", "UnknownName", "AmbiguousName"])

// The file that a value names which is none of an input's choices. Most such values are a model's or a sampler's name.
const fileIn = (value: unknown): Option.Option<ImageRef> =>
  Option.liftPredicate(value, (name) => Predicate.isString(name)).pipe(
    Option.flatMap((name) => fileRefOf(name)),
    Option.filter((ref) => isAskedFor(ref))
  )

const isOfLack = (issue: NodeIssue): boolean =>
  issue.type === "value_not_in_list" ||
  isMissingInputFile({
    nodeErrors: { [issue.nodeId]: { classType: issue.classType, dependentOutputs: [], errors: [issue] } }
  })

/**
 * The files that a prompt's refusal by a backend, `error`, says it lacks: none
 * of them when it lacks a node class or a model instead. `None` for anything
 * else that went wrong, and when every backend would refuse the prompt too, as
 * for a number out of range.
 */
export const lackedBy = (error: unknown): Option.Option<ReadonlyArray<ImageRef>> => {
  if (isRejected(error)) {
    const issues = validationIssues(error)
    const isLack = Array.isReadonlyArrayNonEmpty(issues) && Array.every(issues, (issue) => isOfLack(issue))
    const files = Array.getSomes([
      ...Array.map(missingInputFiles(error), ({ file }) => fileRefOf(file)),
      ...Array.map(invalidChoices(error), ({ value }) => fileIn(value))
    ])
    return isLack || isMissingNodeClass(error) ? Option.some(filesOf(files)) : Option.none()
  }
  if (isUnreadable(error)) {
    const { problems } = error
    // With an unknown node class, ComfyUI can't say what else it lacks.
    const isClass = Array.some(problems, (problem) => WorkflowProblem.guards.UnknownNodeClass(problem))
    const choices = Array.filter(problems, (problem) => WorkflowProblem.guards.UnknownChoice(problem))
    const isChoice = Array.isReadonlyArrayNonEmpty(choices) && Array.every(problems, (each) => isChoiceOrName(each))
    return isChoice || isClass
      ? Option.some(filesOf(Array.getSomes(Array.map(choices, ({ value }) => fileIn(value)))))
      : Option.none()
  }
  return Option.none()
}
