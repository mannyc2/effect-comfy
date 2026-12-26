/**
 * What the generators write, for the tests that read it: a class as the node
 * module holds it, and a workflow as code, with the workflow that code builds.
 */
import { Array, Effect, Predicate, Record, Result, Schema, String } from "effect"
import { type Graph, GraphCodegen, NodeCodegen } from "../../src/graph/index.ts"
import { ApiWorkflow, type NodeSpec } from "../../src/workflow/index.ts"

type Specs = Readonly<Record<string, NodeSpec.NodeSpec>>

/** Each input of a class, by its name, as the node module writes it. */
export const inputsWritten = (spec: NodeSpec.NodeSpec): Record<string, string> =>
  Record.fromEntries(
    Array.map(
      Array.fromIterable(
        String.matchAll(NodeCodegen.generate({ [spec.classType]: spec }).source, /^ {4}(\S+): (Graph\..+?),?$/gmu)
      ),
      ([, name = "", code = ""]) => [name, code] as const
    )
  )

const graphModule = new URL("../../src/graph/index.ts", import.meta.url).href

const dataUrl = (source: string) => `data:text/javascript,${encodeURIComponent(source)}`

const decodeExports = Schema.decodeUnknownEffect(Schema.Record(Schema.String, Schema.Unknown))

/** What a generated module exports when Node runs it: one that declares a name twice fails here as it would there. */
const run = (source: string) =>
  Effect.promise((): Promise<unknown> => import(/* @vite-ignore */ dataUrl(source))).pipe(
    Effect.flatMap((module) => decodeExports(module)),
    Effect.orDie
  )

const nodeModule = (specs: Specs) => NodeCodegen.generate(specs, { importFrom: graphModule }).source

const isNodeClass = Schema.is(
  Schema.declare(
    (value: unknown): value is Graph.Node =>
      Predicate.hasProperty(value, "classType") &&
      Predicate.hasProperty(value, "inputs") &&
      Predicate.hasProperty(value, "outputs")
  )
)

/** The classes of the node module, by the names that it exports them under. */
export const generatedClasses = (specs: Specs) =>
  Effect.map(run(nodeModule(specs)), (exports) =>
    Record.filterMap(exports, (value) => (isNodeClass(value) ? Result.succeed(value) : Result.failVoid))
  )

const decodeWorkflow = Schema.decodeUnknownEffect(Schema.Record(Schema.String, ApiWorkflow.ApiNode))

/** A workflow as code over the node module of `specs`, with the workflow and all else that it exports when Node runs it. */
export const asCode = Effect.fnUntraced(function* (
  workflow: Readonly<Record<string, ApiWorkflow.ApiNode>>,
  specs: Specs,
  options: GraphCodegen.Options = {}
) {
  const generated = yield* GraphCodegen.generate(workflow, specs, {
    ...options,
    importFrom: graphModule,
    nodesFrom: dataUrl(nodeModule(specs))
  })
  const exports = yield* run(generated.source)
  const built = yield* Effect.orDie(decodeWorkflow(exports[options.name ?? "workflow"]))
  return { ...generated, exports, workflow: built }
})
