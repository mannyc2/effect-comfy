/**
 * What of a run may be written down, and what is hidden first.
 *
 * A text is shown only when its form or its place says that nobody wrote it:
 * one of ComfyUI's own choices, a model file's name, an identifier from code.
 * Every other text is hidden, since a prompt can be in any input of a custom
 * node, and from there in a title, a file name or an error.
 */
import { Array, Effect, Option, Predicate, Record, Result, Schema, String, Struct } from "effect"
import { Url } from "effect/http"
import type { NodeErrors } from "../../ComfySchema.ts"
import { type PromptValidationError, validationIssues } from "../../ComfyError.ts"
import { isLink } from "../../internal/apiGraph.ts"
import { isModelFile, modelFile } from "../../internal/modelFiles.ts"
import { ApiNode, type ApiWorkflow } from "../../workflow/ApiWorkflow.ts"
import type { Problem, RecordedNode, Source } from "../RunRecord.ts"
import { isSetting } from "./settings.ts"

/**
 * Gives a text's mark, which is written in its place. The same text has the
 * same mark, and the mark does not tell the text.
 */
export type Mark = (text: string) => Effect.Effect<string>

/** What a mark starts with. A text that starts with it is never shown, so a mark can be told from a text. */
export const markPrefix = "~"

/** A text with all marks in it made the same, since those of two keys can't be compared. */
export const withoutMarks = (text: string): string => String.replace(text, /~[0-9a-f]{12}/g, markPrefix)

const shownIf =
  (isShown: (text: string) => boolean) =>
  (mark: Mark, text: string): Effect.Effect<string> =>
    isShown(text) ? Effect.succeed(text) : mark(text)

/**
 * A node's id. ComfyUI's editor numbers nodes (`12:5` in a subgraph, `7.0.0.3`
 * for one made at run time), and `Graph` numbers them or hashes what they do
 * (`3f2a9c01_2`). Any other id may be a title: `Graph` can make ids of those.
 */
export const nodeId = shownIf((id) => /^(?:\d+(?:[.:]\d+)*|[0-9a-f]{8}(?:_\d+)?)$/.test(id))

/** A prompt's id: a UUID, unless a server other than ComfyUI took another. */
export const promptId = shownIf((id) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id))

/**
 * A node's class: the name its code is registered under, except of a group
 * node or a saved subgraph, which the person who made it named.
 */
export const classType = shownIf((name) => /^(?!~|workflow[>/]|SubgraphBlueprint\.)[^\p{Cc}]{1,100}$/u.test(name))

/** An input's name, when it is an identifier, as those in a class's code are. */
const inputName = shownIf((name) => /^[A-Za-z_][\w.]{0,63}$/.test(name))

/** The name of a kind of error, in code: ComfyUI's `value_not_in_list`, a tag of this library's. */
export const errorCode = shownIf((code) => /^[A-Za-z_]\w{0,63}$/.test(code))

/** A Python exception's class, such as `torch.OutOfMemoryError`. */
export const exceptionType = shownIf((name) => /^[A-Za-z_]\w{0,63}(?:\.[A-Za-z_]\w{0,63}){0,7}$/.test(name))

// How PyTorch, safetensors and ComfyUI word the errors that say something
// about a workflow's settings. Beside its own words, each matches numbers and
// what is listed here, so that no text of the run fits into one.
const dtype = "(?:Half|Float|Double|BFloat16|Long|Int|Short|Char|Byte|Bool)"
const device = "(?:cuda|mps|xpu|cpu)(?::\\d+)?"
const tensor = `(?:torch\\.(?:cuda\\.)?${dtype}Tensor|struct c10::${dtype}|float|double|half|int|long|bool)`

const knownErrors: ReadonlyArray<RegExp> = [
  /mat1 and mat2 shapes cannot be multiplied \(\d+x\d+ and \d+x\d+\)/,
  new RegExp(`mat1 and mat2 must have the same dtype, but got ${dtype} and ${dtype}`),
  /The size of tensor a \(\d+\) must match the size of tensor b \(\d+\) at non-singleton dimension \d+/,
  /Sizes of tensors must match except in dimension \d+\. Expected size \d+ but got size \d+ for tensor number \d+ in the list/,
  /Given groups=\d+, weight of size \[[\d, ]{1,40}\], expected input\[[\d, ]{1,40}\] to have \d+ channels, but got \d+ channels instead/,
  new RegExp(`Expected all tensors to be on the same device, but found at least two devices, ${device} and ${device}`),
  new RegExp(`expected scalar type ${dtype} but found ${dtype}`),
  new RegExp(`Input type \\(${tensor}\\) and (?:bias|weight) type \\(${tensor}\\) should be the same`),
  /(?:CUDA|MPS backend|XPU|HIP) out of memory\.(?: Tried to allocate [\d.]+ [KMG]iB)?/,
  /Allocation on device/,
  /CUDA error: device-side assert triggered/,
  /Error while deserializing header: (?:HeaderTooLarge|HeaderTooSmall|InvalidHeaderDeserialization|MetadataIncompleteBuffer)/,
  /ERROR: Could not detect model type of/,
  /ERROR: clip input is invalid: None/,
  /No space left on device/
]

/** What an error said: the part that is a known wording, or else hidden whole. */
export const errorMessage = (mark: Mark, message: string): Effect.Effect<string> =>
  Option.match(
    Array.findFirst(knownErrors, (known) => Option.map(String.match(message, known), ([part]) => part)),
    { onNone: () => mark(message), onSome: (part) => Effect.succeed(part) }
  )

// How ComfyUI's loaders and well-known custom ones name the inputs that take a
// model file: `ckpt_name`, `clip_name2`, `loras.0.lora_name`, `lora_01`. A text
// input is not one, such as the prompts `clip_l` and `clip_g`, even when what
// someone wrote in it ends as a file's name does.
const loaderInput =
  /(?:ckpt|checkpoint|lora|vae|unet|clip|model|encoder|control_?net|gligen|hypernetwork|upscaler|gguf|bg_removal)(?:_(?:name|file|path))?_?\d*$/i

const isShownText = (input: string, value: string): boolean =>
  String.isEmpty(value) || isSetting(input, value) || (loaderInput.test(input) && isModelFile(value))

const isPlain = Schema.is(Schema.Union([Schema.Finite, Schema.Boolean, Schema.Null]))

// A row of rgthree's Power Lora Loader, which many use to load LoRAs: its
// inputs hold objects. One with any other key may hold a text there.
const LoraRow = Schema.Struct({
  on: Schema.Boolean,
  lora: Schema.NullOr(Schema.String.check(Schema.isPattern(modelFile))),
  strength: Schema.Finite,
  strengthTwo: Schema.optionalKey(Schema.NullOr(Schema.Finite))
})
const hasRowShape = Schema.is(LoraRow)
/** Whether a value is a row of a LoRA list, which shows its file. */
export const isLoraRow = (value: unknown): value is typeof LoraRow.Type =>
  hasRowShape(value) && Array.every(Struct.keys(value), (key) => Record.has(LoraRow.fields, key))

const toJson = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

const inputValue = (mark: Mark, input: string, value: unknown): Effect.Effect<Schema.Json> => {
  if (isPlain(value)) {
    return Effect.succeed(value)
  }
  if (Predicate.isString(value)) {
    return isShownText(input, value) ? Effect.succeed(value) : mark(value)
  }
  if (isLink(value)) {
    return Effect.map(nodeId(mark, value[0]), (source) => [source, value[1]])
  }
  if (isLoraRow(value)) {
    return Effect.succeed(value)
  }
  if (Array.isArray(value) && value.length <= 32 && Array.every(value, (item) => isPlain(item))) {
    return Effect.succeed(value)
  }
  return mark(Option.getOrElse(toJson(value), () => ""))
}

const node = Effect.fnUntraced(function* (mark: Mark, { class_type, inputs }: ApiNode) {
  const recorded: RecordedNode = {
    class_type: yield* classType(mark, class_type),
    inputs: Record.fromEntries(
      yield* Effect.forEach(Record.toEntries(inputs), ([name, value]) =>
        Effect.all([inputName(mark, name), inputValue(mark, name, value)])
      )
    )
  }
  return recorded
})

const isNode = Schema.is(ApiNode)

/** A workflow as a record keeps it, with no title. An entry that is no node is left out. */
export const workflow = (mark: Mark, nodes: ApiWorkflow): Effect.Effect<Record.ReadonlyRecord<string, RecordedNode>> =>
  Effect.map(
    Effect.forEach(Record.toEntries(Record.filter(nodes, (value) => isNode(value))), ([id, value]) =>
      Effect.all([nodeId(mark, id), node(mark, value)])
    ),
    (entries) => Record.fromEntries(entries)
  )

/** Hides a text that may be missing. A field left undefined is not in the file. */
export const maybe = (
  hide: (mark: Mark, text: string) => Effect.Effect<string>,
  mark: Mark,
  text: string | undefined
): Effect.Effect<string | undefined> => (text === undefined ? Effect.undefined : hide(mark, text))

const problem = Effect.fnUntraced(function* (
  mark: Mark,
  found: {
    readonly code: string
    readonly nodeId?: string | undefined
    readonly classType?: string | undefined
    readonly input?: string | undefined
  }
) {
  const recorded: Problem = {
    code: yield* errorCode(mark, found.code),
    node: yield* maybe(nodeId, mark, found.nodeId),
    classType: yield* maybe(classType, mark, found.classType),
    input: yield* maybe(inputName, mark, found.input)
  }
  return recorded
})

/** What ComfyUI found wrong with a workflow, without its words, which quote the values. */
export const reported = (mark: Mark, nodeErrors: NodeErrors | undefined): Effect.Effect<ReadonlyArray<Problem>> =>
  Effect.forEach(validationIssues({ nodeErrors }), (issue) =>
    problem(mark, {
      code: issue.type,
      nodeId: issue.nodeId,
      classType: issue.classType,
      input: issue.extraInfo?.inputName
    })
  )

/**
 * Why ComfyUI refused a workflow as a whole, as it does one without an output node.
 * Which class it does not have, and of which node, it says only here.
 */
export const refused = (
  mark: Mark,
  { errorType, extraInfo = {} }: Pick<PromptValidationError, "errorType" | "extraInfo">
): Effect.Effect<Problem> =>
  problem(mark, { code: errorType, nodeId: extraInfo.nodeId, classType: extraInfo.classType })

// What the problems of `Template` and `EditorWorkflow` have in common: some
// name the input by an address, `<node>.<input>`, and an input's name can hold
// a dot where an id has none.
const Checked = Schema.Struct({
  _tag: Schema.String,
  nodeId: Schema.optional(Schema.String),
  classType: Schema.optional(Schema.String),
  input: Schema.optional(Schema.String),
  address: Schema.optional(Schema.String)
})
const decodeChecked = Schema.decodeUnknownOption(Checked)

/** The problems this library's own checks of a workflow found, without their words. */
export const checked = (mark: Mark, problems: ReadonlyArray<unknown>): Effect.Effect<ReadonlyArray<Problem>> =>
  Effect.forEach(
    Array.getSomes(Array.map(problems, (found) => decodeChecked(found))),
    ({ _tag: code, address = "", classType: name, input, nodeId: id }) => {
      const dot = String.indexOf(address, ".")
      return problem(mark, {
        code,
        nodeId: id ?? Option.getOrUndefined(Option.map(dot, (at) => String.slice(address, 0, at))),
        classType: name,
        input: input ?? Option.getOrUndefined(Option.map(dot, (at) => String.slice(address, at + 1)))
      })
    }
  )

/** The name of a workflow: that of a template ComfyUI ships is no one's own. */
export const sourceName = (mark: Mark, { kind, name }: Source): Effect.Effect<string> =>
  kind === "gallery" && /^[\w.-]{1,100}$/.test(name) ? Effect.succeed(name) : mark(name)

/** An address without what may be secret in it or tell something else: a login, a path, a query. */
export const address = (url: string): string | undefined =>
  Option.getOrUndefined(
    Option.map(Result.getSuccess(Url.fromString(url)), ({ host, protocol }) => `${protocol}//${host}`)
  )
