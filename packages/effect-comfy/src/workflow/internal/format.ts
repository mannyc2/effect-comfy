/** Telling ComfyUI's two workflow formats apart, and saying what something else is. */
import { Array, Effect, Predicate, Record, Schema, SchemaIssue, String } from "effect"
import { JsonRecord } from "../../internal/jsonValue.ts"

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
