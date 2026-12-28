/** What the tests of templates share: small workflows, and problems in a few words. */
import { Array, Effect, Formatter, Schema } from "effect"
import { type ApiWorkflow, Template, WorkflowProblem } from "../src/workflow/index.ts"

const Problem = WorkflowProblem.WorkflowProblem

type Inputs = Readonly<Record<string, unknown>>

export const node = (classType: string, inputs: Inputs = {}, title?: string): ApiWorkflow.ApiNode => ({
  class_type: classType,
  inputs,
  ...(title === undefined ? {} : { _meta: { title } })
})

/** An image loaded, for the inputs of the nodes after it: `["1", 0]`. */
export const load = (image: string, title?: string) => node("LoadImage", { image }, title)

export const scale = (inputs: Inputs, title?: string) =>
  node("ImageScaleBy", { upscale_method: "area", scale_by: 2, ...inputs }, title)

export const save = (images: unknown, title?: string) =>
  node("SaveImage", { ...(images === undefined ? {} : { images }), filename_prefix: "x" }, title)

const or = (names: ReadonlyArray<string>) => (Array.isReadonlyArrayEmpty(names) ? "nothing" : Array.join(names, ", "))

// An input by its address, after the name it was given by, when that is another.
const at = (of: { readonly nodeId: string; readonly input: string; readonly name?: string | undefined }) =>
  `${of.name === undefined ? "" : `${of.name} = `}${of.nodeId}.${of.input}`

const offered: (choices: WorkflowProblem.Choices) => string = WorkflowProblem.Choices.match({
  Closest: ({ choices }) => `near ${or(Array.map(choices, (choice) => `${choice}`))}`,
  All: ({ choices }) => `of ${or(Array.map(choices, (choice) => `${choice}`))}`,
  Many: ({ count }) => `of ${count}`
})

/** A problem in a few words: its kind, where it is, and what it says of it. */
export const brief = Problem.matchOrElse(
  {
    BadSettings: ({ message }) => `BadSettings: ${message}`,
    UnknownNodeClass: ({ classType, closest, nodeId }) =>
      `UnknownNodeClass ${nodeId}: ${classType}${Array.isReadonlyArrayEmpty(closest) ? "" : `, near ${or(closest)}`}`,
    UnknownInput: ({ closest, ...of }) => `UnknownInput ${at(of)}, near ${or(closest)}`,
    MissingSource: ({ source, ...of }) => `MissingSource ${at(of)}: ${source}`,
    MissingOutput: ({ outputs, slot, source, sourceClass, ...of }) =>
      `MissingOutput ${at(of)}: ${slot} of the ${outputs} of ${source} (${sourceClass})`,
    TypeMismatch: ({ expected, received, slot, source, ...of }) =>
      `TypeMismatch ${at(of)}: ${received} of ${source}.${slot} for ${expected}`,
    TooFewCopies: ({ min, missing, ...of }) => `TooFewCopies ${at(of)}: ${or(missing)} of ${min}`,
    TooFewRows: ({ min, rows, ...of }) => `TooFewRows ${at(of)}: ${rows} < ${min}`,
    TooManyRows: ({ max, row, ...of }) => `TooManyRows ${at(of)}: row ${row} of ${max}`,
    UnknownRowInput: ({ fields, group, ...of }) => `UnknownRowInput ${at(of)}: ${group} has ${or(fields)}`,
    Loop: ({ nodes }) => `Loop ${or(nodes)}`,
    UnknownName: ({ closest, name }) => `UnknownName ${name}, near ${or(closest)}`,
    AmbiguousName: ({ candidates, name }) => `AmbiguousName ${name}: ${or(candidates)}`,
    NotSettable: ({ reason, ...of }) => `NotSettable ${at(of)}: ${reason}`,
    BadValue: ({ message, ...of }) => `BadValue ${at(of)}: ${message}`,
    WrongKind: ({ type, value, ...of }) => `WrongKind ${at(of)}: ${Formatter.format(value)} for ${type}`,
    NotInteger: ({ value, ...of }) => `NotInteger ${at(of)}: ${value}`,
    BelowMin: ({ min, value, ...of }) => `BelowMin ${at(of)}: ${value} < ${min}`,
    AboveMax: ({ max, value, ...of }) => `AboveMax ${at(of)}: ${value} > ${max}`,
    UnknownChoice: ({ choices, value, ...of }) => `UnknownChoice ${at(of)}: ${value}, ${offered(choices)}`,
    UnknownOption: ({ choices, value, ...of }) => `UnknownOption ${at(of)}: ${value}, ${offered(choices)}`,
    Conflict: ({ names, ...of }) => `Conflict ${at(of)}: ${or(names)}`,
    UnknownOutput: ({ closest, name }) => `UnknownOutput ${name}, near ${or(closest)}`
  },
  ({ _tag: tag, ...of }) => `${tag}${"input" in of ? ` ${at(of)}` : ""}`
)

const isInvalid = Schema.is(Template.TemplateInvalid)

/** What is wrong with a template or its values, in a few words each: nothing when it is made. */
export const problemsOf = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<ReadonlyArray<string>, E, R> =>
  Effect.matchEffect(effect, {
    onFailure: (error) =>
      isInvalid(error) ? Effect.succeed(Array.map(error.problems, (problem) => brief(problem))) : Effect.fail(error),
    onSuccess: () => Effect.succeed([])
  })
