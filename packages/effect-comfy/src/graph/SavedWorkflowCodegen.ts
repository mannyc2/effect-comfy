/**
 * Writes the workflows saved in a ComfyUI as a declaration file that adds them
 * to `SavedWorkflowInputs`, with the inputs of each, for `SavedWorkflow.make`
 * to check and an editor to suggest.
 *
 * An input is written under the names it goes by in the workflow: its node's
 * title with its own name (`KSampler.steps`), when no other node has that title,
 * and those the workflow's settings give it. One with no name of its own is
 * written under its address (`6.text`). Its type takes the values `RunTemplate`
 * takes, but for a range, which TypeScript cannot say, and the server's files,
 * which come and go: any string stands for one, with the models it has suggested.
 *
 * @since 0.0.7
 */
import { Array, Codegen, Predicate, Result } from "effect"
import { InputSpec } from "../workflow/NodeSpec.ts"
import type { Description, Parameter } from "../workflow/Template.ts"
import { block, declarationFile, member } from "./internal/declarationFile.ts"
import { type ComboSpec, commentText, isFileList, valueLiteral } from "./internal/nodeModule.ts"

/**
 * A saved workflow, and what `DescribeTemplate` says of it: its description, or
 * why there is none.
 *
 * @since 0.0.7
 * @category models
 */
export interface Described {
  readonly path: string
  readonly description: Result.Result<Description, string>
}

const { code, docComment } = Codegen

type Fragment = Codegen.Fragment

const choiceType = (combo: ComboSpec): string => {
  const choices = Array.map(combo.options, (choice) => valueLiteral(choice))
  if (!isFileList(combo)) {
    return Array.join(choices, " | ")
  }
  // The names of a user's own pictures are no help here.
  return combo.upload === undefined ? Array.join([...choices, "(string & {})"], " | ") : "string"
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

const documented = (lines: ReadonlyArray<string | undefined>, declared: Fragment): Fragment =>
  code`${docComment(
    Array.map(
      Array.filter(lines, (line) => line !== undefined),
      (line) => commentText(line)
    )
  )}${declared}`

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

const inputMembers = (parameters: ReadonlyArray<Parameter>): ReadonlyArray<Fragment> =>
  Array.flatMap(parameters, (parameter) =>
    Array.map(namesOf(parameter, parameters), (name) =>
      documented([parameter.description, savedValue(parameter)], member(name, code` ${valueType(parameter.spec)}`))
    )
  )

const workflowMember = ({ description, path }: Described): Fragment =>
  Result.match(description, {
    onFailure: (message) =>
      documented(
        ["ComfyUI cannot run it as it is, so its inputs are not known:", message],
        member(path, code` Record<string, unknown>`)
      ),
    onSuccess: ({ parameters }) => member(path, block(inputMembers(parameters)))
  })

/**
 * Writes `workflows` as a declaration file. A workflow that ComfyUI cannot run
 * is written too, with the reason, and takes any inputs.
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
 * @since 0.0.7
 * @category writing
 */
export const generate = (workflows: ReadonlyArray<Described>): string =>
  declarationFile({
    header: ["The workflows saved in a ComfyUI server, with the inputs of each."],
    module: "effect-comfy",
    name: "SavedWorkflowInputs",
    members: Array.map(workflows, (workflow) => workflowMember(workflow))
  })
