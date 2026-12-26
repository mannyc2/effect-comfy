/**
 * Writes the workflows saved in a ComfyUI as a declaration file that adds them
 * to `SavedWorkflowInputs`, with the inputs of each, for `SavedWorkflow.make`
 * to check and an editor to suggest.
 *
 * An input is written under the names it goes by in the workflow: its node's
 * title with its own name (`KSampler.steps`), when no other node has that title,
 * and those the workflow's settings give it. One with no name of its own is
 * written under its address (`6.text`). Its type takes the values `RunTemplate`
 * takes, but for a range, which TypeScript cannot say, the server's files, which
 * come and go: any string stands for one, with the models it has suggested, and
 * the `__value__` around several choices in a prompt, for which a list will do.
 *
 * @since 0.0.8
 */
import { Array, Predicate, Result } from "effect"
import { InputSpec } from "../workflow/NodeSpec.ts"
import type { Description, Parameter } from "../workflow/Template.ts"
import { declarationFile, type Member } from "./internal/declarationFile.ts"
import { type ComboSpec, isFileList, valueLiteral } from "./internal/nodeModule.ts"

/**
 * A saved workflow, and its description, as `DescribeTemplate` gives it, or why
 * there is none.
 *
 * @since 0.0.8
 * @category models
 */
export interface Described {
  readonly path: string
  readonly description: Result.Result<Description, string>
}

const choiceType = (combo: ComboSpec): string => {
  // The names of a user's own pictures are no help here.
  if (combo.upload !== undefined) {
    return "string"
  }
  const choices = Array.map(combo.options, (choice) => valueLiteral(choice))
  return Array.join(isFileList(combo) || combo.unlisted === "any" ? [...choices, "(string & {})"] : choices, " | ")
}

// The type of the values an input takes, as `NodeSpec.valueSchema` checks them.
const valueType = (spec: InputSpec): string =>
  InputSpec.match(spec, {
    Int: () => "number",
    Float: () => "number",
    String: () => "string",
    Boolean: () => "boolean",
    Combo: (combo) => {
      const one = choiceType(combo)
      return combo.multiselect === true ? `${one} | ReadonlyArray<${one}>` : one
    },
    // A workflow's parameters are the inputs that take a value, so none is one of these.
    Link: () => "never",
    DynamicCombo: () => "never",
    DynamicGroup: () => "never",
    Autogrow: () => "never",
    Dynamic: () => "never",
    Opaque: () => "never"
  })

// What an input holds now, for an editor to show beside the code. A prompt is
// left out, since it is the user's own and a text can hold a key, and so is a
// picture's name.
const savedValue = ({ spec, value }: Parameter): string | undefined => {
  const isChoice = InputSpec.guards.Combo(spec) && spec.upload === undefined && Predicate.isString(value)
  return isChoice || Predicate.isNumber(value) || Predicate.isBoolean(value)
    ? `Saved as ${valueLiteral(value)}`
    : undefined
}

// Whether `SavedWorkflow.Addresses` takes an address: the node has a number for its id, as the
// editor gives it, or several with colons between them, inside a subgraph.
const isNumbered = (address: string): boolean => /^\d+[.:]/u.test(address)

// What an input goes by, for one of a workflow's `parameters`. `RunTemplate`
// refuses a name that could mean two of them, so that is left out.
const namesOf = ({ address, names }: Parameter, parameters: ReadonlyArray<Parameter>): ReadonlyArray<string> => {
  const own = Array.filter(
    names,
    (name) => Array.filter(parameters, (other) => Array.contains(other.names, name)).length === 1
  )
  return Array.dedupe(Array.isReadonlyArrayNonEmpty(own) && isNumbered(address) ? own : [...own, address])
}

const inputMembers = (parameters: ReadonlyArray<Parameter>): ReadonlyArray<Member> =>
  Array.flatMap(parameters, (parameter) =>
    Array.map(namesOf(parameter, parameters), (name) => ({
      name,
      about: Array.filter([parameter.description, savedValue(parameter)], (line) => line !== undefined),
      type: ` ${valueType(parameter.spec)}`
    }))
  )

const workflowMember = ({ description, path }: Described): Member =>
  Result.match(description, {
    onFailure: (reason) => ({
      name: path,
      about: ["Its inputs are not known, so it takes any:", reason],
      type: " Record<string, unknown>"
    }),
    onSuccess: ({ parameters }) => ({ name: path, type: inputMembers(parameters) })
  })

/**
 * Writes `workflows` as a declaration file. A workflow without a description is
 * written too, with the reason, and takes any inputs.
 *
 * **Example** (Writing the inputs of a saved workflow)
 *
 * ```ts import.meta.vitest
 * import { Effect, Result, Schema, String } from "effect"
 * import { SavedWorkflowCodegen } from "effect-comfy/graph"
 * import { Samples } from "effect-comfy/testing"
 * import { NodeSpec, Template } from "effect-comfy/workflow"
 *
 * const specs = NodeSpec.fromObjectInfo(Schema.decodeUnknownSync(NodeSpec.ObjectInfo)(Samples.objectInfo))
 * const description = Template.describe(Effect.runSync(Template.make(Samples.txt2img, specs)))
 * const source = SavedWorkflowCodegen.generate([{ path: "fox.json", description: Result.succeed(description) }])
 *
 * String.includes(source, '"KSampler.steps": number') // => true
 * ```
 *
 * @since 0.0.8
 * @category writing
 */
export const generate = (workflows: ReadonlyArray<Described>): string =>
  declarationFile({
    header: ["The workflows saved in a ComfyUI server, with the inputs of each."],
    module: "effect-comfy",
    name: "SavedWorkflowInputs",
    members: Array.map(workflows, (workflow) => workflowMember(workflow))
  })
