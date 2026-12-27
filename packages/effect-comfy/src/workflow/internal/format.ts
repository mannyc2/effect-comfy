/**
 * Telling ComfyUI's two workflow formats apart, and the descriptions of the
 * problems that both a template and a conversion between the formats report.
 */
import { Array, Effect, Formatter, Predicate, Record, Schema, SchemaIssue, String } from "effect"
import * as ApiGraph from "../../internal/apiGraph.ts"
import { JsonRecord } from "../../internal/jsonValue.ts"
import { listed } from "../../internal/listed.ts"
import type { Choice } from "../NodeSpec.ts"

type Json = Readonly<Record<string, unknown>>

/** Whether a workflow is as the editor saves it: it has a list of nodes, which no API-format workflow has. */
export const isEditor = (workflow: unknown): boolean =>
  Predicate.hasProperty(workflow, "nodes") && Array.isArray(workflow.nodes)

const holdsNode = (value: unknown): boolean =>
  Predicate.isObject(value) &&
  Array.some(
    Record.values(value),
    (entry) => Predicate.hasProperty(entry, "class_type") || Predicate.hasProperty(entry, "inputs")
  )

const noWorkflow =
  "This is not a ComfyUI workflow. Save one from ComfyUI with File > Save, or export it with File > Export (API)."

// Why `value` is not a workflow in the format `wanted`, when it is not even
// meant as one. None of these repeats what `value` holds.
const mistaken = (value: Json, wanted: "api" | "editor"): string | undefined => {
  if (isEditor(value)) {
    return wanted === "editor"
      ? undefined
      : "This workflow is as ComfyUI's editor saves it (File > Save), and this takes ComfyUI's API format. Run it with RunTemplate, which takes both, convert it with EditorWorkflow.toApi, or export it from ComfyUI with File > Export (API)."
  }
  // Before the body of a request: a node's id can be `prompt`.
  if (holdsNode(value)) {
    return wanted === "api"
      ? undefined
      : "This workflow is in ComfyUI's API format (File > Export (API)), and this takes the format its editor saves. Save it from ComfyUI with File > Save, or lay it out with EditorWorkflow.fromApi."
  }
  if (holdsNode(value["prompt"])) {
    return "This is what is sent to ComfyUI to queue a workflow, not the workflow. Give what its prompt field holds."
  }
  // ComfyUI itself answers for a workflow without nodes.
  return wanted === "api" && Record.isEmptyReadonlyRecord(value) ? undefined : noWorkflow
}

const textOf = SchemaIssue.makeFormatterDefault()

// Says what to do about a part that is wrong, of which an issue says only where it
// is. Any other issue is one of the above, which say so themselves.
const explained = (issue: SchemaIssue.Issue): SchemaIssue.Issue => {
  const message = textOf(issue)
  return String.includes(message, "\n  at ")
    ? new SchemaIssue.InvalidValue({
        message: `This workflow cannot be read: ${message}\nCorrect it there, or save the workflow from ComfyUI again.`
      })
    : issue
}

/**
 * A workflow in the format `wanted`, read with `nodes`. One in another format
 * is refused by what it is, before `nodes` finds a node of it wrong.
 */
export const workflowOf = <S extends Schema.Codec<unknown, Json>>(wanted: "api" | "editor", nodes: S) =>
  JsonRecord.annotate({ message: noWorkflow })
    .check(
      Schema.makeFilter((value) => mistaken(value, wanted), {
        toJsonSchema: () => [Schema.toJsonSchemaDocument(nodes).schema, true]
      })
    )
    .pipe(Schema.decodeTo(nodes.pipe(Schema.catchDecoding((issue) => Effect.fail(explained(issue))))))

/**
 * The one description both converters give a node whose class the server does
 * not have. That can be one of an installed custom node, which ComfyUI could not
 * load, or whose definition fails.
 */
export const unknownNodeClass = (node: string, classType: string): string =>
  `Node ${node} is a ${classType}, which this server does not have. Install the custom node that provides it, or remove node ${node}. If it is installed, ComfyUI's log says why it does not work.`

/** An API-format input that holds a list that is no link, or a list value that ComfyUI reads as one. */
export const malformedLink = (node: string, input: string): string =>
  `Node ${node}'s ${input} ${ApiGraph.malformedLink}`

/** An API-format input linked to a node the workflow does not have. */
export const missingSource = (node: string, input: string, source: string): string =>
  `Node ${node}'s ${input} is linked to node ${source}, which this workflow does not have. Link it to a node that is there.`

/** An API-format input linked to output `slot` of a class that has `outputs` outputs. */
export const missingOutput = (link: {
  readonly nodeId: string
  readonly input: string
  readonly source: string
  readonly sourceClass: string
  readonly slot: number
  readonly outputs: number
}): string =>
  `Node ${link.nodeId}'s ${link.input} is linked to output ${link.slot} of node ${link.source} (${link.sourceClass}), which ${
    link.outputs === 0
      ? "has no outputs"
      : link.outputs === 1
        ? "has only output 0"
        : `has outputs 0 to ${link.outputs - 1}`
  }. Link it to an output that is there.`

/** API-format nodes that feed each other in a loop. */
export const loop = (nodes: Array.NonEmptyReadonlyArray<string>): string =>
  `${nodes.length === 1 ? `Node ${nodes[0]} feeds itself` : `Nodes ${Array.join(nodes, ", ")} feed each other`} in a loop, which ComfyUI cannot run. Remove one of the links.`

// Text longer than this is cut where a problem's text repeats it, so that a
// long prompt sent to the wrong input does not come back whole.
const MAX_QUOTED = 200

/** A value as a workflow would hold it: text in quotes, and cut when it is long. */
export const quote = (value: Choice): string =>
  Predicate.isString(value) && value.length > MAX_QUOTED
    ? `${Formatter.format(`${String.slice(value, 0, MAX_QUOTED)}...`)} (${value.length} characters)`
    : Formatter.format(value)

/** The choices in quotes, as one of them: `"a", "b" or "c"`. */
export const eitherOf = (values: ReadonlyArray<Choice>): string =>
  listed(
    Array.map(values, (value) => quote(value)),
    "or"
  )

/** "Did you mean ...?" with the nearest matches, or `otherwise` when none is near. */
export const suggest = (closest: ReadonlyArray<Choice>, otherwise: string): string =>
  Array.isReadonlyArrayNonEmpty(closest) ? `Did you mean ${eitherOf(closest)}?` : otherwise
