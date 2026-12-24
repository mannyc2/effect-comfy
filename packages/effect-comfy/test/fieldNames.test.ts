import { assert, describe, it } from "@effect/vitest"
import { Array, Predicate, Record, Schema } from "effect"
import { ComfyLifecycle, ComfyPreflight, ComfyRpcs, PromptState, QueueState } from "../src/index.ts"
import { Graph, GraphCodegen } from "../src/graph/index.ts"
import { ClusterRpcs } from "../src/host/index.ts"
import { procedures } from "../src/internal/erasedRpc.ts"
import { PoolLifecycle } from "../src/pool/index.ts"
import { EditorWorkflow, Template } from "../src/workflow/index.ts"

// What a field with one of these names holds goes by another name everywhere.
const otherNames: Readonly<Record<string, string>> = {
  node: "nodeId",
  currentNode: "currentNodeId",
  inputNode: "inputNodeId",
  generatorNode: "generatorNodeId",
  interruptedAt: "interruptedNodeId",
  number: "queueNumber",
  priority: "queueNumber",
  jobId: "promptId",
  nodeType: "classType",
  lastAccessTime: "lastAccessedAt",
  missingNodes: "missingNodeClasses"
}

// The names of all fields in a JSON Schema, however deep.
const fieldsIn = (value: unknown): ReadonlyArray<string> =>
  Array.isArray(value)
    ? Array.flatMap(value, (item) => fieldsIn(item))
    : Predicate.isObject(value)
      ? Array.flatMap(Record.toEntries<string, unknown>({ ...value }), ([key, inner]) => [
          ...(key === "properties" && Predicate.isObject(inner) ? Record.keys({ ...inner }) : []),
          ...fieldsIn(inner)
        ])
      : []

const fieldsOf = (schema: Schema.Top): ReadonlyArray<string> =>
  Array.dedupe(fieldsIn(Schema.toJsonSchemaDocument(Schema.toCodecJson(schema))))

const misnamed = (schema: Schema.Top): ReadonlyArray<string> =>
  Array.filter(fieldsOf(schema), (field) => Record.has(otherNames, field))

describe("Field names", () => {
  it("are one for each thing in every procedure", () => {
    const all = [...procedures(ComfyRpcs.ComfyRpcs), ...procedures(ClusterRpcs.AllClusterRpcs)]
    const fields = Record.fromEntries(
      Array.map(all, ({ error, payload, success, tag }) => [
        tag,
        Array.flatMap([payload, success, error], (schema) => fieldsOf(schema))
      ])
    )
    // Reads what a stream gives too.
    assert.includeMembers([...(fields["Run"] ?? [])], ["nodeId", "queueNumber"])
    assert.deepStrictEqual(
      Record.filter(
        Record.map(fields, (names) => Array.filter(names, (name) => Record.has(otherNames, name))),
        (names) => names.length > 0
      ),
      {}
    )
  })

  it("are one for each thing in snapshots, problems and lifecycle errors", () => {
    const schemas = {
      PromptState: PromptState.PromptState,
      QueueState: QueueState.QueueState,
      Template: Template.Problem,
      Parameter: Template.Parameter,
      OutputNode: Template.OutputNode,
      EditorWorkflow: EditorWorkflow.Problem,
      Graph: Graph.Problem,
      GraphCodegen: GraphCodegen.Problem,
      ComfyPreflight: ComfyPreflight.Problem,
      NotReady: ComfyLifecycle.NotReady,
      BackendNotReady: PoolLifecycle.BackendNotReady
    }
    assert.deepStrictEqual(
      Record.filter(
        Record.map(schemas, (schema) => misnamed(schema)),
        (names) => names.length > 0
      ),
      {}
    )
  })
})
