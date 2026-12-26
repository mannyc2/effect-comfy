/** What the tests of templates share: small workflows, and problems in a few words. */
import { Array, Effect, Schema } from "effect"
import { type ApiWorkflow, Template } from "../src/workflow/index.ts"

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

/** A problem in a few words: its kind, where it is, and what it says of it. */
export const brief: (problem: Template.Problem) => string = Template.Problem.match({
  EditorFormat: () => "EditorFormat",
  BadSettings: ({ message }) => `BadSettings: ${message}`,
  MalformedNode: ({ nodeId }) => `MalformedNode ${nodeId}`,
  UnknownNodeClass: ({ classType, nodeId }) => `UnknownNodeClass ${nodeId}: ${classType}`,
  UnknownInput: ({ closest, input, nodeId }) => `UnknownInput ${nodeId}.${input}, near ${or(closest ?? [])}`,
  NoOutputNode: () => "NoOutputNode",
  MalformedLink: ({ input, nodeId }) => `MalformedLink ${nodeId}.${input}`,
  MissingSource: ({ input, nodeId, source }) => `MissingSource ${nodeId}.${input}: ${source}`,
  MissingOutput: ({ input, nodeId, outputs, slot, source, sourceClass }) =>
    `MissingOutput ${nodeId}.${input}: ${slot} of the ${outputs} of ${source} (${sourceClass})`,
  MissingInput: ({ input, nodeId }) => `MissingInput ${nodeId}.${input}`,
  Loop: ({ nodes }) => `Loop ${or(nodes)}`,
  UnknownName: ({ closest, name }) => `UnknownName ${name}, near ${or(closest)}`,
  AmbiguousName: ({ candidates, name }) => `AmbiguousName ${name}: ${or(candidates)}`,
  NotSettable: ({ address, name, reason }) => `NotSettable ${name} (${address}): ${reason}`,
  BadValue: ({ address, message, name }) => `BadValue ${name} (${address}): ${message}`,
  UnknownChoice: ({ address, choices, name, value }) =>
    `UnknownChoice ${name} (${address}): ${value}, ${Template.Choices.match(choices, {
      Closest: (near) => `near ${or(Array.map(near.choices, (choice) => `${choice}`))}`,
      All: (all) => `of ${or(Array.map(all.choices, (choice) => `${choice}`))}`,
      Many: ({ count }) => `of ${count}`
    })}`,
  Conflict: ({ address, names }) => `Conflict ${address}: ${or(names)}`,
  MissingValue: ({ address }) => `MissingValue ${address}`,
  NotUploadable: ({ address, name }) => `NotUploadable ${name} (${address})`,
  UnknownOutput: ({ closest, name }) => `UnknownOutput ${name}, near ${or(closest)}`
})

const isInvalid = Schema.is(Template.TemplateInvalid)

/** What is wrong with a template or its values, in a few words each: nothing when it is made. */
export const problemsOf = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<ReadonlyArray<string>, E, R> =>
  Effect.matchEffect(effect, {
    onFailure: (error) =>
      isInvalid(error) ? Effect.succeed(Array.map(error.problems, (problem) => brief(problem))) : Effect.fail(error),
    onSuccess: () => Effect.succeed([])
  })
