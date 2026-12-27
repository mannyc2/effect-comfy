/** Asks a ComfyUI, before a run, for what the run would need. */
import { Array, Effect, Match, Option, Predicate, Record } from "effect"
import { ComfyClient, type ComfyError, ComfyPreflight } from "effect-comfy"
import { type ApiWorkflow, NodeSpec } from "effect-comfy/workflow"
import type { Finding } from "../describe/findings.ts"
import type { Lacking } from "./Lacking.ts"

type Lacks = Omit<Lacking, "has">
const nothing: Lacks = { files: [], inputs: [], classes: [], findings: [] }

type Problem = ComfyPreflight.Problem
type Choices = Extract<Problem, { readonly _tag: "MissingModel" }>["choices"]

/** The nearest that it does have, to take in its place. */
const instead = (choices: Choices, node: string, key: string): Pick<Finding, "fix"> =>
  Option.match(
    Option.filter(Predicate.isTagged(choices, "Closest") ? Array.head(choices.choices) : Option.none(), (each) =>
      Predicate.isString(each)
    ),
    {
      onNone: () => ({}),
      onSome: (value) => ({ fix: { label: `Use ${value}`, values: [{ of: { node, key }, value }] } })
    }
  )

/** What a problem adds to what is missing. */
type Lack = Partial<Lacks> & { readonly findings: ReadonlyArray<Finding> }

const lackOf = (problem: Problem): Option.Option<Lack> =>
  Match.value(problem).pipe(
    Match.withReturnType<Option.Option<Lack>>(),
    Match.tag("UnknownNodeClass", ({ classType, nodeId }) =>
      Option.some({
        classes: [classType],
        findings: [
          {
            id: `class ${classType}`,
            weight: "refused",
            title: `Your ComfyUI has no ${classType}`,
            text: "It is from a pack of custom nodes that you can install, or from a newer ComfyUI.",
            at: { node: nodeId }
          }
        ]
      })
    ),
    Match.tag("MissingModel", ({ choices, file, folder, input, nodeId }) =>
      Option.some({
        files: [file],
        findings: [
          {
            id: `file ${nodeId} ${input}`,
            weight: "refused",
            title: `${file} is missing`,
            text: `It goes in ${folder === undefined ? "a folder of ComfyUI’s models" : `ComfyUI’s models/${folder}`}.`,
            at: { node: nodeId, input },
            file,
            ...instead(choices, nodeId, input)
          }
        ]
      })
    ),
    Match.tag("MissingInputFile", ({ choices, file, input, nodeId }) =>
      Option.some({
        inputs: [file],
        findings: [
          {
            id: `input ${nodeId} ${input}`,
            weight: "refused",
            title: `${file} is missing`,
            text: "It is read from ComfyUI’s input folder.",
            at: { node: nodeId, input },
            ...instead(choices, nodeId, input)
          }
        ]
      })
    ),
    // The site says the rest itself, whether a ComfyUI is there or not.
    Match.orElse(() => Option.none())
  )

/**
 * The values that are in the lists of the inputs that they are set for. An
 * input that takes any text has no list, and neither has a node that this
 * ComfyUI doesn't know, so a file there can be missing without a problem.
 */
const listed = Effect.fnUntraced(function* (nodes: ApiWorkflow.ApiWorkflow) {
  const comfy = yield* ComfyClient.ComfyClient
  const naming = Array.filter(Record.values(nodes), ({ inputs }) => !Record.isEmptyRecord(inputs))
  const answers = yield* Effect.forEach(
    Array.dedupe(Array.map(naming, ({ class_type }) => class_type)),
    (nodeClass) => comfy("GetObjectInfo", { nodeClass }),
    { concurrency: 4 }
  )
  const specs = NodeSpec.fromObjectInfo(Record.fromEntries(Array.flatMap(answers, (each) => Record.toEntries(each))))
  return Array.dedupe(
    Array.flatMap(naming, ({ class_type, inputs }) =>
      Array.flatMap(
        Option.match(Record.get(specs, class_type), { onNone: () => [], onSome: (spec) => spec.inputs }),
        ({ name, spec }) =>
          NodeSpec.InputSpec.guards.Combo(spec)
            ? Option.toArray(
                Option.filter(
                  Record.get(inputs, name),
                  (value): value is string => Predicate.isString(value) && Array.contains(spec.options, value)
                )
              )
            : []
      )
    )
  )
})

export const check = Effect.fnUntraced(function* (
  nodes: ApiWorkflow.ApiWorkflow
): Effect.fn.Return<Lacking, ComfyError.ComfyRequestError | ComfyError.PromptValidationError, ComfyClient.ComfyClient> {
  const [{ problems }, has] = yield* Effect.all([ComfyPreflight.check(nodes), listed(nodes)], { concurrency: 2 })
  const lacks = Array.reduce(
    Array.getSomes(Array.map(problems, (problem) => lackOf(problem))),
    nothing,
    (all, { classes = [], files = [], findings, inputs = [] }): Lacks => ({
      files: Array.dedupe([...all.files, ...files]),
      inputs: Array.dedupe([...all.inputs, ...inputs]),
      classes: Array.dedupe([...all.classes, ...classes]),
      findings: Array.some(findings, ({ id }) => Array.some(all.findings, (each) => each.id === id))
        ? all.findings
        : [...all.findings, ...findings]
    })
  )
  return { ...lacks, has }
})
